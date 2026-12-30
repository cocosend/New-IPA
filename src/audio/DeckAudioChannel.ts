/**
 * ARTSS DJ CREATOR — Layer 1 Independent Deck Audio Channel (Zero DOM/UI)
 *
 * Exact Pro Club Signal Topology:
 *   Source (AudioBufferSourceNode + de-click envelope + sample-anchored DAC clock)
 *     -> AutoGain Trim (LUFS normalized GainNode)
 *     -> 3-Band Phase-Coherent LR24 Isolator EQ:
 *          * Low  (< 250 Hz):      2x Butterworth LP @ 250 Hz -> AP2 phase-align @ 2500 Hz -> lowGain (0 = -∞ dB)
 *          * Mid  (250–2500 Hz):   2x Butterworth HP @ 250 Hz -> 2x Butterworth LP @ 2500 Hz -> midGain (0 = -∞ dB)
 *          * High (> 2500 Hz):     2x Butterworth HP @ 250 Hz -> 2x Butterworth HP @ 2500 Hz -> highGain (0 = -∞ dB)
 *          Sums to 0.000 dB flat magnitude with ZERO phase-cancellation artifacts across 20Hz–20kHz!
 *     -> Optional Lazy-Connected 4-Stem Matrix (zero CPU overhead when stems are flat)
 *     -> Smooth Dual-Filter Bipolar Color Filter:
 *          * Series LPF (20kHz flat) + HPF (20Hz flat) with controlled resonant Q — ZERO filter-type switching clicks
 *     -> Send FX (Pre-fader Tempo-Synced Dub Delay & Reverb Wash sends)
 *     -> Channel Fader (GainNode)
 *     -> Equal-Power Crossfader GainNode
 *     -> Per-Deck AnalyserNode -> Master Bus
 */

import type { DeckId, KeyLockMode, StemName, DeckStemsState } from '../types';
import { AUDIO_HEADROOM } from './audioQualityDsp';
import { normalizedToLogHz } from './beatwaveSynth';
import {
  cancelAndHoldParam,
  cancelAndRampTo,
  declickStopAndDisconnectVoice,
  DEFAULT_ABORT_RAMP_SEC,
  disconnectNodesSafe,
  initParamSafe,
  rampParamTarget,
  scheduleLinearSegment,
} from './dsp/audioParamRamp';

import {
  ISOLATOR_CROSSOVER_LOW_MID_HZ,
  ISOLATOR_CROSSOVER_MID_HIGH_HZ,
  WEBAUDIO_ALLPASS_BUTTERWORTH_Q,
  WEBAUDIO_BUTTERWORTH_Q_DB,
} from './dsp/lr4IsolatorDsp';
import { loadAudioWorkletModuleSafely } from './dsp/workletLoader';
import {
  WSOLA_AUTO_ENABLE_THRESHOLD,
  WSOLA_DRY_DEADBAND,
  WSOLA_MAX_TEMPO_RATIO,
  WSOLA_MIN_TEMPO_RATIO,
  WSOLA_RING_LENGTH,
} from './dsp/wsolaPitchCore';
import wsolaWorkletUrl from './worklets/wsolaKeyLock.worklet.ts?worker&url';
import { buildCrossfadedLoopBuffer } from '../automix/SafetyPhraseLoop';
import { wasmDspKernel } from './wasm/WasmDspKernel';

const CROSSOVER_LOW_MID_HZ = ISOLATOR_CROSSOVER_LOW_MID_HZ;
const CROSSOVER_MID_HIGH_HZ = ISOLATOR_CROSSOVER_MID_HIGH_HZ;
const STEM_NAMES: readonly StemName[] = ['drums', 'bass', 'vocals', 'music'];

export type DeckAutomatableParam = 'low' | 'mid' | 'high' | 'filter' | 'volume' | 'rate';

const DECK_PARAM_BIT: Readonly<Record<DeckAutomatableParam, number>> = {
  low: 1 << 0,
  mid: 1 << 1,
  high: 1 << 2,
  filter: 1 << 3,
  volume: 1 << 4,
  rate: 1 << 5,
};

export interface DeckMeterSnapshot {
  vu: number;
  low: number;
  mid: number;
  high: number;
  full: number;
  stemBass: number;
  stemDrums: number;
  stemVocals: number;
  stemMusic: number;
}

export interface DeckChannelRecoverySnapshot {
  readonly isPlaying: boolean;
  readonly playheadSec: number;
  readonly playbackRate: number;
  readonly loopEnabled: boolean;
  readonly loopStartSec: number;
  readonly loopEndSec: number;
  readonly trimLinear: number;
  readonly isoLowLinear: number;
  readonly isoMidLinear: number;
  readonly isoHighLinear: number;
  readonly lpfHz: number;
  readonly lpfQ: number;
  readonly hpfHz: number;
  readonly hpfQ: number;
  readonly channelFader: number;
  readonly crossfaderGain: number;
  readonly delaySend: number;
  readonly reverbSend: number;
  readonly automationEpoch: number;
  readonly userTakeoverMask: number;
  readonly keyLockMode: KeyLockMode;
  readonly keyLockEcoBypass: boolean;
}

export class DeckAudioChannel {
  public readonly id: DeckId;
  public readonly input: GainNode;
  public readonly trimGain: GainNode;
  public readonly channelFader: GainNode;
  public readonly crossfadeGain: GainNode;
  public readonly delaySend: GainNode;
  public readonly reverbSend: GainNode;
  public readonly analyser: AnalyserNode;

  private readonly ctx: AudioContext;
  private readonly ownedNodes: AudioNode[] = [];

  // Step 11 True Key-Lock WSOLA Pitch-Compensator node (between trimGain and LR4 Isolator)
  private readonly isoInput: GainNode;
  private wsolaNode: AudioWorkletNode | null = null;
  private keyLockMode: KeyLockMode = 'AUTO';
  private keyLockEcoBypass = false;
  private wsolaScratchBypass = false;
  private wsolaWetOverride: boolean | null = null;
  private lastWsolaTempoRatio = 1.0;
  private lastWsolaWetMix = 0.0;
  private lastWsolaLatencyMix = 1.0;
  private readonly wsolaLatencySamples: number;
  private readonly wsolaMemoryBytes: number;

  // Phase-coherent LR24 3-Band Isolator EQ nodes
  private readonly isoLowGain: GainNode;
  private readonly isoMidGain: GainNode;
  private readonly isoHighGain: GainNode;
  private readonly isoSum: GainNode;

  // Lazy 4-stem matrix nodes
  private readonly stemBypassGain: GainNode;
  private readonly stemSumGain: GainNode;
  private readonly stemPostMerge: GainNode;
  private readonly stemBandGains: Record<StemName, GainNode>;
  private stemMatrixConnected = false;

  // Dual-filter bipolar color filter (zero type-switching clicks)
  private readonly colorLpf: BiquadFilterNode;
  private readonly colorHpf: BiquadFilterNode;

  // Active playback source + sample-anchored DAC clock state
  private activeSource: AudioBufferSourceNode | null = null;
  private activeSourceGain: GainNode | null = null;
  private buffer: AudioBuffer | null = null;

  private isPlaying = false;
  private anchorCtxTime = 0;
  private anchorTrackSec = 0;
  private currentPlaybackRate = 1.0;
  private rampStartCtxTime = 0;
  private rampEndCtxTime = 0;
  private rampStartRate = 1.0;
  private rampEndRate = 1.0;
  private loopEnabled = false;
  private loopStartSec = 0;
  private loopEndSec = 0;
  private safetyLoopBuf: AudioBuffer | null = null;
  private safetyLoopActive = false;

  // Real-time Vinyl Jog & Waveform Scratch Engine (low-RAM 2.0s reverse window, 0-click de-click crossfades)
  private readonly scratchAuditionGain: GainNode;
  private currentChannelFader = 0.92;
  private currentCrossfaderGain: number = AUDIO_HEADROOM.crossfaderHeadroom;
  private scratchSource: AudioBufferSourceNode | null = null;
  private scratchGain: GainNode | null = null;
  private scratchDir: 1 | -1 | 0 = 0;
  private scratchAnchorCtxTime = 0;
  private scratchAnchorBufOffset = 0;
  private scratchRate = 1.0;
  private scratchVelSmooth = 0;
  private scratchLastMotionAudioTime = 0;
  private scratchActive = false;
  private scratchAudible = false;
  private revScratchBuf: AudioBuffer | null = null;
  private revScratchChunk: Float32Array<ArrayBuffer> | null = null;
  private revWindowStartSec = 0;
  private revWindowLenSec = 0;

  // Zero-allocation FFT buffer + cached parameter & Soft Takeover ownership state
  private readonly freqData: Uint8Array<ArrayBuffer>;
  private lastTrimLinear = 1.0;
  private lastDelaySend = 0;
  private lastReverbSend = 0;
  private readonly lastIsoLinear: Record<'low' | 'mid' | 'high', number> = {
    low: 1,
    mid: 1,
    high: 1,
  };
  private lastLpfHz = 20000;
  private lastLpfQ = WEBAUDIO_BUTTERWORTH_Q_DB;
  private lastHpfHz = 20;
  private lastHpfQ = WEBAUDIO_BUTTERWORTH_Q_DB;
  private automationEpoch = 0;
  private userTakeoverMask = 0;
  private readonly meterOut: DeckMeterSnapshot = {
    vu: 0,
    low: 0,
    mid: 0,
    high: 0,
    full: 0,
    stemBass: 0,
    stemDrums: 0,
    stemVocals: 0,
    stemMusic: 0,
  };

  constructor(
    ctx: AudioContext,
    id: DeckId,
    masterInput: AudioNode,
    dubDelayInput: AudioNode,
    reverbWashInput: AudioNode
  ) {
    this.ctx = ctx;
    this.id = id;
    const now = ctx.currentTime;

    const trackNode = <T extends AudioNode>(node: T): T => {
      this.ownedNodes.push(node);
      return node;
    };

    const makeGain = (initialGain: number): GainNode => {
      const g = trackNode(ctx.createGain());
      initParamSafe(g.gain, initialGain, now);
      return g;
    };

    const makeBiquad = (
      type: BiquadFilterType,
      freq: number,
      q = WEBAUDIO_BUTTERWORTH_Q_DB,
      gainDb = 0
    ): BiquadFilterNode => {
      const f = trackNode(ctx.createBiquadFilter());
      f.type = type;
      initParamSafe(f.frequency, freq, now);
      initParamSafe(f.Q, q, now);
      if (gainDb !== 0) initParamSafe(f.gain, gainDb, now);
      return f;
    };

    this.input = makeGain(1.0);

    // Compute exact deterministic WSOLA latency & memory budget for active AudioContext rate
    const sr = Math.max(16000, ctx.sampleRate || 48000);
    const winSize = sr >= 46000 ? 2048 : 1920;
    const seekRadius = Math.round(0.008 * sr);
    this.wsolaLatencySamples =
      Math.ceil((1 / WSOLA_MIN_TEMPO_RATIO - 1) * winSize) + seekRadius + 128 + 16;
    this.wsolaMemoryBytes = WSOLA_RING_LENGTH * 3 * 4 + winSize * 4; // 56 KB @ 48 kHz

    // 1. AutoGain Trim (LUFS normalization) -> isoInput (WSOLA hot-swap anchor)
    this.trimGain = makeGain(1.0);
    this.isoInput = makeGain(1.0);
    this.input.connect(this.trimGain).connect(this.isoInput);

    // 2. Phase-Coherent 4th-Order Linkwitz-Riley (LR4, 24 dB/oct) 3-Band Isolator EQ
    // Web Audio LP/HP interpret Q in dB -> WEBAUDIO_BUTTERWORTH_Q_DB (-3.0103 dB = linear 1/sqrt(2));
    // Web Audio Allpass interprets Q linearly -> WEBAUDIO_ALLPASS_BUTTERWORTH_Q (0.7071).
    const lowLp1 = makeBiquad('lowpass', CROSSOVER_LOW_MID_HZ, WEBAUDIO_BUTTERWORTH_Q_DB);
    const lowLp2 = makeBiquad('lowpass', CROSSOVER_LOW_MID_HZ, WEBAUDIO_BUTTERWORTH_Q_DB);
    const lowPhaseAlign = makeBiquad('allpass', CROSSOVER_MID_HIGH_HZ, WEBAUDIO_ALLPASS_BUTTERWORTH_Q);
    this.isoLowGain = makeGain(1.0);

    const midHighHp1 = makeBiquad('highpass', CROSSOVER_LOW_MID_HZ, WEBAUDIO_BUTTERWORTH_Q_DB);
    const midHighHp2 = makeBiquad('highpass', CROSSOVER_LOW_MID_HZ, WEBAUDIO_BUTTERWORTH_Q_DB);

    const midLp1 = makeBiquad('lowpass', CROSSOVER_MID_HIGH_HZ, WEBAUDIO_BUTTERWORTH_Q_DB);
    const midLp2 = makeBiquad('lowpass', CROSSOVER_MID_HIGH_HZ, WEBAUDIO_BUTTERWORTH_Q_DB);
    this.isoMidGain = makeGain(1.0);

    const highHp1 = makeBiquad('highpass', CROSSOVER_MID_HIGH_HZ, WEBAUDIO_BUTTERWORTH_Q_DB);
    const highHp2 = makeBiquad('highpass', CROSSOVER_MID_HIGH_HZ, WEBAUDIO_BUTTERWORTH_Q_DB);
    this.isoHighGain = makeGain(1.0);

    this.isoSum = makeGain(1.0);

    this.isoInput
      .connect(lowLp1)
      .connect(lowLp2)
      .connect(lowPhaseAlign)
      .connect(this.isoLowGain)
      .connect(this.isoSum);

    this.isoInput.connect(midHighHp1).connect(midHighHp2);
    midHighHp2.connect(midLp1).connect(midLp2).connect(this.isoMidGain).connect(this.isoSum);
    midHighHp2.connect(highHp1).connect(highHp2).connect(this.isoHighGain).connect(this.isoSum);

    // 3. Lazy 4-Stem Matrix (default transparent bypass with ZERO filter load until used)
    this.stemBypassGain = makeGain(1.0);
    this.stemSumGain = makeGain(0.0);
    this.stemPostMerge = makeGain(1.0);

    this.stemBandGains = {
      drums: makeGain(1.0),
      bass: makeGain(1.0),
      vocals: makeGain(1.0),
      music: makeGain(1.0),
    };

    this.isoSum.connect(this.stemBypassGain).connect(this.stemPostMerge);

    // 4. Smooth Dual-Filter Bipolar Color Filter (series LPF + HPF — never switches filter type!)
    this.colorLpf = makeBiquad('lowpass', 20000, WEBAUDIO_BUTTERWORTH_Q_DB);
    this.colorHpf = makeBiquad('highpass', 20, WEBAUDIO_BUTTERWORTH_Q_DB);

    // 5. Send FX (Pre-fader Dub Delay & Reverb Wash)
    this.delaySend = makeGain(0);
    this.reverbSend = makeGain(0);

    // 6. Channel Fader -> Equal-Power Crossfader -> Deck Analyser -> Master Bus
    this.channelFader = makeGain(0.92);
    this.crossfadeGain = makeGain(AUDIO_HEADROOM.crossfaderHeadroom);

    this.analyser = trackNode(ctx.createAnalyser());
    this.analyser.fftSize = 128;
    this.analyser.smoothingTimeConstant = 0.72;
    this.freqData = new Uint8Array(new ArrayBuffer(this.analyser.frequencyBinCount));

    this.stemPostMerge
      .connect(this.colorLpf)
      .connect(this.colorHpf)
      .connect(this.channelFader)
      .connect(this.crossfadeGain)
      .connect(this.analyser)
      .connect(masterInput);

    // Dedicated Scratch / Cue Audition bridge (strictly 0.0 during normal playback;
    // opens ONLY while scratching a deck whose channel fader or crossfader is attenuated)
    this.scratchAuditionGain = makeGain(0.0);
    this.colorHpf.connect(this.scratchAuditionGain).connect(this.analyser);

    // Pre-fader / post-color-filter sends into FxSendRack
    this.colorHpf.connect(this.delaySend).connect(dubDelayInput);
    this.colorHpf.connect(this.reverbSend).connect(reverbWashInput);
  }

  private ensureStemMatrixConnected(): void {
    if (this.stemMatrixConnected) return;
    const ctx = this.ctx;
    const now = ctx.currentTime;

    const addF = (type: BiquadFilterType, freq: number, q: number, gainDb = 0): BiquadFilterNode => {
      const f = ctx.createBiquadFilter();
      f.type = type;
      initParamSafe(f.frequency, freq, now);
      initParamSafe(f.Q, q, now);
      if (gainDb !== 0) initParamSafe(f.gain, gainDb, now);
      this.ownedNodes.push(f);
      return f;
    };

    const addG = (gain: number): GainNode => {
      const g = ctx.createGain();
      initParamSafe(g.gain, gain, now);
      this.ownedNodes.push(g);
      return g;
    };

    // Bass stem (LR4 <= 195 Hz, exact Butterworth Q_dB)
    const bassLp1 = addF('lowpass', 195, WEBAUDIO_BUTTERWORTH_Q_DB);
    const bassLp2 = addF('lowpass', 195, WEBAUDIO_BUTTERWORTH_Q_DB);
    this.isoSum.connect(bassLp1).connect(bassLp2).connect(this.stemBandGains.bass).connect(this.stemSumGain);

    // Drums stem (kick punch + snare snap + hi-hat air)
    const drumsLowBp = addF('bandpass', 95, 1.15);
    const drumsKickTrim = addG(0.92);
    const drumsSnapBp = addF('bandpass', 2350, 1.35);
    const drumsSnapTrim = addG(0.45);
    const drumsHiHp = addF('highpass', 6200, WEBAUDIO_BUTTERWORTH_Q_DB);
    this.isoSum.connect(drumsLowBp).connect(drumsKickTrim).connect(this.stemBandGains.drums);
    this.isoSum.connect(drumsSnapBp).connect(drumsSnapTrim).connect(this.stemBandGains.drums);
    this.isoSum.connect(drumsHiHp).connect(this.stemBandGains.drums);
    this.stemBandGains.drums.connect(this.stemSumGain);

    // Vocals stem
    const vocHp = addF('highpass', 250, WEBAUDIO_BUTTERWORTH_Q_DB);
    const vocBp = addF('bandpass', 1520, 0.68);
    const vocFocus = addF('peaking', 2750, 1.1, 2.0);
    this.isoSum.connect(vocHp).connect(vocBp).connect(vocFocus).connect(this.stemBandGains.vocals).connect(this.stemSumGain);

    // Music stem
    const musHp = addF('highpass', 210, WEBAUDIO_BUTTERWORTH_Q_DB);
    const musDip = addF('peaking', 1420, 0.78, -5.0);
    const musLp = addF('lowpass', 8200, WEBAUDIO_BUTTERWORTH_Q_DB);
    this.isoSum.connect(musHp).connect(musDip).connect(musLp).connect(this.stemBandGains.music).connect(this.stemSumGain);

    this.stemSumGain.connect(this.stemPostMerge);
    this.stemMatrixConnected = true;
  }

  public setBuffer(buffer: AudioBuffer | null): void {
    this.stopSourceWithDeclick();
    this.stopScratch();
    this.buffer = buffer;
    this.revScratchBuf = null;
    if (!buffer) {
      this.revScratchChunk = null;
    }
    this.revWindowStartSec = 0;
    this.revWindowLenSec = 0;
    this.isPlaying = false;
    this.anchorTrackSec = 0;
    this.anchorCtxTime = this.ctx.currentTime;
    this.rampStartCtxTime = 0;
    this.rampEndCtxTime = 0;
    this.loopEnabled = false;
    this.loopStartSec = 0;
    this.loopEndSec = buffer ? buffer.duration : 0;
    this.safetyLoopBuf = null;
    this.safetyLoopActive = false;
  }

  /**
   * Centralized clean buffer unload: de-click stops playback & scratch, releases reverse window,
   * and smoothly zeroes FX sends.
   */
  public unloadBuffer(): void {
    this.setBuffer(null);
    const now = this.ctx.currentTime;
    this.setDelaySend(0, now);
    this.setReverbSend(0, now);
  }

  public getBuffer(): AudioBuffer | null {
    return this.buffer;
  }

  /**
   * Computes exact instantaneous playbackRate at audioNow (including scheduled linear ramps).
   */
  public getInstantPlaybackRate(audioNow = this.ctx.currentTime): number {
    if (this.rampEndCtxTime > this.rampStartCtxTime) {
      if (audioNow <= this.rampStartCtxTime) return this.rampStartRate;
      if (audioNow >= this.rampEndCtxTime) return this.rampEndRate;
      const u = (audioNow - this.rampStartCtxTime) / (this.rampEndCtxTime - this.rampStartCtxTime);
      return this.rampStartRate + (this.rampEndRate - this.rampStartRate) * u;
    }
    return this.currentPlaybackRate;
  }

  /**
   * Exact AudioContext.currentTime anchored playback head position
   * with analytical integration across Web Audio linear playbackRate ramps (zero drift!).
   */
  public getPlayheadTime(audioNow = this.ctx.currentTime): number {
    const dur = this.buffer?.duration ?? 0;
    if (dur <= 0) return 0;
    if (!this.isPlaying) {
      return Math.max(0, Math.min(dur, this.anchorTrackSec));
    }

    let deltaTrack = 0;
    if (audioNow > this.anchorCtxTime) {
      if (this.rampEndCtxTime > this.rampStartCtxTime && this.rampStartCtxTime >= this.anchorCtxTime) {
        const t0 = this.anchorCtxTime;
        const rs = this.rampStartCtxTime;
        const re = this.rampEndCtxTime;
        if (audioNow <= rs) {
          deltaTrack = (audioNow - t0) * this.rampStartRate;
        } else if (audioNow <= re) {
          const pre = (rs - t0) * this.rampStartRate;
          const rAtNow = this.getInstantPlaybackRate(audioNow);
          const mid = 0.5 * (this.rampStartRate + rAtNow) * (audioNow - rs);
          deltaTrack = pre + mid;
        } else {
          const pre = (rs - t0) * this.rampStartRate;
          const mid = 0.5 * (this.rampStartRate + this.rampEndRate) * (re - rs);
          const post = (audioNow - re) * this.rampEndRate;
          deltaTrack = pre + mid + post;
        }
      } else {
        deltaTrack = (audioNow - this.anchorCtxTime) * this.currentPlaybackRate;
      }
    }

    let pos = this.anchorTrackSec + deltaTrack;

    if (this.loopEnabled && this.loopEndSec > this.loopStartSec + 0.02) {
      const len = this.loopEndSec - this.loopStartSec;
      if (pos >= this.loopEndSec) {
        pos = this.loopStartSec + ((pos - this.loopStartSec) % len);
      } else if (pos < this.loopStartSec) {
        pos = this.loopStartSec;
      }
    } else {
      pos = ((pos % dur) + dur) % dur;
    }
    return pos;
  }

  /**
   * Re-anchors the sample-accurate clock before any rate change so piecewise speed ramps never drift.
   */
  public setPlaybackRate(rate: number, atTime?: number, rampSec = 0.015): void {
    const clamped = Math.max(0.05, Math.min(2.5, rate));
    const now = this.ctx.currentTime;
    const t = Math.max(now, atTime ?? now);
    if (this.isPlaying) {
      this.anchorTrackSec = this.getPlayheadTime(t);
      this.anchorCtxTime = t;
    }
    this.rampStartCtxTime = 0;
    this.rampEndCtxTime = 0;
    this.currentPlaybackRate = clamped;

    if (this.activeSource) {
      rampParamTarget(this.activeSource.playbackRate, clamped, now, t, rampSec);
    }
    this.syncWsolaParams(clamped, now, t, Math.max(0.012, rampSec));
  }

  /**
   * Starts a channel-level automation epoch for AutoMixDirector.
   * Resets any previous Soft Takeover mask so fresh transitions own all parameters cleanly.
   */
  public beginAutomationEpoch(epoch: number): void {
    this.automationEpoch = epoch;
    this.userTakeoverMask = 0;
  }

  /**
   * Clears channel-level automation epoch & Soft Takeover ownership (on transition complete/abort).
   */
  public clearAutomationTakeover(): void {
    this.automationEpoch = 0;
    this.userTakeoverMask = 0;
  }

  /**
   * Cross-browser safe cancellation of all future scheduled automation segments on this channel
   * (uses `cancelAndHoldParam` with tracked finite values so Safari/WebKit never steps or throws).
   */
  public cancelScheduledAutomation(atTime?: number): void {
    const now = this.ctx.currentTime;
    const t = Number.isFinite(atTime) ? Math.max(now, atTime as number) : now;
    cancelAndHoldParam(this.isoLowGain.gain, now, t, this.lastIsoLinear.low);
    cancelAndHoldParam(this.isoMidGain.gain, now, t, this.lastIsoLinear.mid);
    cancelAndHoldParam(this.isoHighGain.gain, now, t, this.lastIsoLinear.high);
    cancelAndHoldParam(this.colorLpf.frequency, now, t, this.lastLpfHz);
    cancelAndHoldParam(this.colorLpf.Q, now, t, this.lastLpfQ);
    cancelAndHoldParam(this.colorHpf.frequency, now, t, this.lastHpfHz);
    cancelAndHoldParam(this.colorHpf.Q, now, t, this.lastHpfQ);
    cancelAndHoldParam(this.channelFader.gain, now, t, this.currentChannelFader);
    cancelAndHoldParam(this.crossfadeGain.gain, now, t, this.currentCrossfaderGain);
    cancelAndHoldParam(this.delaySend.gain, now, t, this.lastDelaySend);
    cancelAndHoldParam(this.reverbSend.gain, now, t, this.lastReverbSend);
    if (this.activeSource) {
      const heldRate = this.getInstantPlaybackRate(t);
      if (this.isPlaying) {
        this.anchorTrackSec = this.getPlayheadTime(t);
        this.anchorCtxTime = t;
      }
      this.rampStartCtxTime = 0;
      this.rampEndCtxTime = 0;
      this.currentPlaybackRate = heldRate;
      cancelAndHoldParam(this.activeSource.playbackRate, now, t, heldRate);
    }
  }

  /**
   * Smooth 15ms anti-click reset of EQ, bipolar filter, and FX sends back to neutral unity.
   */
  public resetTransitionControlsWithAntiClick(
    atTime?: number,
    rampSec = DEFAULT_ABORT_RAMP_SEC
  ): void {
    const now = this.ctx.currentTime;
    const t = Number.isFinite(atTime) ? Math.max(now, atTime as number) : now;
    const dur = Math.max(0.01, Math.min(0.025, rampSec));
    cancelAndRampTo(this.isoLowGain.gain, 1.0, now, dur, t, this.lastIsoLinear.low);
    cancelAndRampTo(this.isoMidGain.gain, 1.0, now, dur, t, this.lastIsoLinear.mid);
    cancelAndRampTo(this.isoHighGain.gain, 1.0, now, dur, t, this.lastIsoLinear.high);
    this.lastIsoLinear.low = 1.0;
    this.lastIsoLinear.mid = 1.0;
    this.lastIsoLinear.high = 1.0;

    cancelAndRampTo(this.colorLpf.frequency, 20000, now, dur, t, this.lastLpfHz);
    cancelAndRampTo(this.colorLpf.Q, WEBAUDIO_BUTTERWORTH_Q_DB, now, dur, t, this.lastLpfQ);
    cancelAndRampTo(this.colorHpf.frequency, 20, now, dur, t, this.lastHpfHz);
    cancelAndRampTo(this.colorHpf.Q, WEBAUDIO_BUTTERWORTH_Q_DB, now, dur, t, this.lastHpfQ);
    this.lastLpfHz = 20000;
    this.lastLpfQ = WEBAUDIO_BUTTERWORTH_Q_DB;
    this.lastHpfHz = 20;
    this.lastHpfQ = WEBAUDIO_BUTTERWORTH_Q_DB;

    cancelAndRampTo(this.delaySend.gain, 0, now, dur, t, this.lastDelaySend);
    cancelAndRampTo(this.reverbSend.gain, 0, now, dur, t, this.lastReverbSend);
    this.lastDelaySend = 0;
    this.lastReverbSend = 0;
  }

  /**
   * Claims immediate Soft Takeover ownership for a single parameter without interrupting
   * `automationEpoch` or any other active transition curves on this channel.
   */
  public claimUserTakeover(param: DeckAutomatableParam): boolean {
    if (this.automationEpoch <= 0) return false;
    const bit = DECK_PARAM_BIT[param];
    if ((this.userTakeoverMask & bit) !== 0) return true;
    this.userTakeoverMask |= bit;
    return true;
  }

  public hasUserTakeover(param: DeckAutomatableParam): boolean {
    return (this.userTakeoverMask & DECK_PARAM_BIT[param]) !== 0;
  }

  public getAutomationEpoch(): number {
    return this.automationEpoch;
  }

  /**
   * Schedules an exact hardware-timed Web Audio linearRampToValueAtTime on playbackRate
   * over [startAudioTime, endAudioTime], preserving analytical playhead tracking for Tempo Glide.
   */
  public schedulePlaybackRateRamp(
    targetRate: number,
    startAudioTime: number,
    endAudioTime: number
  ): void {
    const clampedTarget = Math.max(0.05, Math.min(2.5, targetRate));
    const now = this.ctx.currentTime;
    const t0 = Math.max(now, startAudioTime);
    const t1 = Math.max(t0 + 0.008, endAudioTime);

    const startRate = this.getInstantPlaybackRate(t0);
    if (this.isPlaying) {
      this.anchorTrackSec = this.getPlayheadTime(t0);
      this.anchorCtxTime = t0;
    }

    this.rampStartCtxTime = t0;
    this.rampEndCtxTime = t1;
    this.rampStartRate = startRate;
    this.rampEndRate = clampedTarget;
    this.currentPlaybackRate = clampedTarget;

    if (this.activeSource) {
      scheduleLinearSegment(this.activeSource.playbackRate, startRate, clampedTarget, now, t0, t1);
    }
    this.scheduleWsolaTempoRamp(startRate, clampedTarget, now, t0, t1);
  }

  /**
   * Epoch- and Soft-Takeover-guarded Tempo Glide ramp for AutoMixDirector.
   */
  public schedulePlaybackRateRampAutomated(
    targetRate: number,
    startAudioTime: number,
    endAudioTime: number,
    epoch: number
  ): boolean {
    if (epoch !== this.automationEpoch || this.hasUserTakeover('rate')) {
      return false;
    }
    this.schedulePlaybackRateRamp(targetRate, startAudioTime, endAudioTime);
    return true;
  }

  public startPlayback(
    offsetSec: number,
    playbackRate: number,
    loopEnabled: boolean,
    loopStartSec: number,
    loopEndSec: number,
    exactStartAudioTime?: number
  ): boolean {
    if (!this.buffer) return false;
    const dur = this.buffer.duration;
    const safeOffset = Math.max(0, Math.min(Math.max(0, dur - 0.02), offsetSec));
    const safeRate = Math.max(0.05, Math.min(2.5, playbackRate));
    const startAt = Math.max(this.ctx.currentTime, exactStartAudioTime ?? this.ctx.currentTime);

    this.stopScratch(startAt);
    this.stopSourceWithDeclick(startAt);

    const src = this.ctx.createBufferSource();
    src.buffer = this.buffer;
    src.loop = true;
    if (loopEnabled && loopEndSec > loopStartSec + 0.02) {
      src.loopStart = loopStartSec;
      src.loopEnd = Math.min(dur, loopEndSec);
    } else {
      src.loopStart = 0;
      src.loopEnd = dur;
    }
    initParamSafe(src.playbackRate, safeRate, startAt);

    const envGain = this.ctx.createGain();
    scheduleLinearSegment(envGain.gain, 0.0001, 1.0, this.ctx.currentTime, startAt, startAt + 0.007);

    src.connect(envGain).connect(this.input);
    src.start(startAt, safeOffset);

    this.activeSource = src;
    this.activeSourceGain = envGain;
    this.isPlaying = true;
    this.anchorTrackSec = safeOffset;
    this.anchorCtxTime = startAt;
    this.rampStartCtxTime = 0;
    this.rampEndCtxTime = 0;
    this.currentPlaybackRate = safeRate;
    this.loopEnabled = loopEnabled;
    this.loopStartSec = loopStartSec;
    this.loopEndSec = loopEndSec;
    this.wsolaScratchBypass = false;
    this.syncWsolaParams(safeRate, this.ctx.currentTime, startAt, 0.012);
    return true;
  }

  public pausePlayback(): number {
    const pos = this.getPlayheadTime(this.ctx.currentTime);
    this.stopSourceWithDeclick();
    this.isPlaying = false;
    this.anchorTrackSec = pos;
    this.anchorCtxTime = this.ctx.currentTime;
    this.rampStartCtxTime = 0;
    this.rampEndCtxTime = 0;
    return pos;
  }

  public seekPaused(offsetSec: number): void {
    const dur = this.buffer?.duration ?? 0;
    this.anchorTrackSec = Math.max(0, Math.min(dur, offsetSec));
    this.anchorCtxTime = this.ctx.currentTime;
  }

  public isScratchAudible(): boolean {
    return this.scratchAudible;
  }

  /**
   * Pre-warms the compact reversed scratch window on jog touch-down so immediate backward
   * scratch strokes never pay a main-thread buffer fill stall mid-gesture.
   */
  public prewarmReverseScratchWindow(targetSec: number): void {
    const buf = this.buffer;
    if (!buf || buf.length < 64) return;
    const inside =
      this.revScratchBuf !== null &&
      targetSec > this.revWindowStartSec + 0.65 &&
      targetSec < this.revWindowStartSec + this.revWindowLenSec - 0.25;
    if (!inside) {
      this.fillReverseScratchWindow(targetSec);
    }
  }

  /**
   * Lazily allocates and fills a compact 4.0s reversed AudioBuffer window (~1.5 MB max)
   * centered with 80% (~3.2s) backward runway around targetSec so reverse scratching
   * stays continuous and stutter-free without duplicating 60 MB WAVs.
   */
  private fillReverseScratchWindow(targetSec: number): boolean {
    const buf = this.buffer;
    if (!buf || buf.length < 64) return false;
    const sr = buf.sampleRate;
    const chCount = Math.min(2, buf.numberOfChannels);
    const maxWinSamples = Math.min(buf.length, Math.floor(sr * 4.0));
    if (maxWinSamples < 64) return false;

    if (
      !this.revScratchBuf ||
      this.revScratchBuf.length !== maxWinSamples ||
      this.revScratchBuf.numberOfChannels !== chCount ||
      this.revScratchBuf.sampleRate !== sr
    ) {
      this.revScratchBuf = this.ctx.createBuffer(chCount, maxWinSamples, sr);
    }

    const dur = buf.duration;
    const winDur = maxWinSamples / sr;
    // Give ~80% (~3.2s) of backward runway and ~20% (~0.8s) of forward margin around targetSec
    const desiredStart = targetSec - winDur * 0.8;
    const winStartSec = Math.max(0, Math.min(Math.max(0, dur - winDur), desiredStart));
    const startSample = Math.max(0, Math.min(buf.length - maxWinSamples, Math.floor(winStartSec * sr)));

    const canUseBoundedCopy =
      typeof buf.copyFromChannel === 'function' &&
      typeof this.revScratchBuf.copyToChannel === 'function';

    if (canUseBoundedCopy) {
      if (!this.revScratchChunk || this.revScratchChunk.length < maxWinSamples) {
        this.revScratchChunk = new Float32Array(new ArrayBuffer(maxWinSamples * 4));
      }
      const chunk =
        this.revScratchChunk.length === maxWinSamples
          ? this.revScratchChunk
          : this.revScratchChunk.subarray(0, maxWinSamples);
      for (let c = 0; c < chCount; c++) {
        buf.copyFromChannel(chunk, c, startSample);
        wasmDspKernel.reverseFloat32InPlace(chunk, maxWinSamples);
        this.revScratchBuf.copyToChannel(chunk, c, 0);
      }
    } else {
      for (let c = 0; c < chCount; c++) {
        const srcData = buf.getChannelData(c);
        const dstData = this.revScratchBuf.getChannelData(c);
        const endSample = startSample + maxWinSamples - 1;
        for (let i = 0; i < maxWinSamples; i++) {
          dstData[i] = srcData[endSample - i];
        }
      }
    }

    this.revWindowStartSec = startSample / sr;
    this.revWindowLenSec = maxWinSamples / sr;
    return true;
  }

  private getCurrentScratchTrackSec(now: number): number {
    const elapsedBuf = Math.max(0, now - this.scratchAnchorCtxTime) * this.scratchRate;
    if (this.scratchDir === 1) {
      const dur = this.buffer?.duration ?? 1;
      return (this.scratchAnchorBufOffset + elapsedBuf) % Math.max(0.01, dur);
    }
    if (this.scratchDir === -1) {
      const revPos = this.scratchAnchorBufOffset + elapsedBuf;
      return this.revWindowStartSec + this.revWindowLenSec - revPos;
    }
    return this.anchorTrackSec;
  }

  private fadeOutScratchNode(
    src: AudioBufferSourceNode | null,
    g: GainNode | null,
    atTime: number
  ): void {
    declickStopAndDisconnectVoice(src, g, this.ctx.currentTime, atTime, 0.006);
  }

  /**
   * Drives continuous, glitch-free forward & reverse vinyl scratch/scrub audio through the full deck channel
   * (AutoGain -> LR24 Isolator EQ -> Bipolar Filter -> Fader/Crossfader + Cue Audition Bridge -> Master Limiter -> VU).
   * velocityRatio is signed track-seconds per real-second (1.0 = normal forward, -1.0 = normal reverse).
   */
  public updateScratch(targetSec: number, velocityRatio: number, audioNow = this.ctx.currentTime): void {
    const buf = this.buffer;
    if (!buf || buf.duration <= 0.05) return;
    if (this.ctx.state !== 'running') {
      void this.ctx.resume?.().catch(() => {
        // user gesture required
      });
    }

    const dur = buf.duration;
    const clampedTarget = Math.max(0.005, Math.min(dur - 0.01, targetSec));
    const now = this.ctx.currentTime;
    this.anchorTrackSec = clampedTarget;
    this.anchorCtxTime = audioNow;

    // Instant directional sign-flip reset for sharp baby scratches; smooth EMA within same direction
    const sameSign =
      (velocityRatio >= 0 && this.scratchVelSmooth >= 0) ||
      (velocityRatio < 0 && this.scratchVelSmooth < 0);
    this.scratchVelSmooth = sameSign
      ? this.scratchVelSmooth * 0.25 + velocityRatio * 0.75
      : velocityRatio;

    const effVel = this.scratchVelSmooth;
    const absVel = Math.abs(effVel);
    if (absVel < 0.014) {
      if (this.scratchGain) {
        rampParamTarget(this.scratchGain.gain, 0.0001, now, audioNow, 0.016);
      }
      return;
    }

    const dir: 1 | -1 = effVel >= 0 ? 1 : -1;
    // Guard reverse scratching right against 0.00s track start to prevent window thrashing
    if (dir === -1 && clampedTarget <= 0.016) {
      if (this.scratchGain) {
        rampParamTarget(this.scratchGain.gain, 0.0001, now, audioNow, 0.012);
      }
      rampParamTarget(this.scratchAuditionGain.gain, 0.0, now, audioNow, 0.012);
      return;
    }

    const speed = Math.max(0.18, Math.min(4.8, absVel));
    const targetGain = Math.min(1.05, 0.78 + Math.min(1, absVel * 0.45) * 0.27);
    this.scratchLastMotionAudioTime = audioNow;
    this.scratchActive = true;
    this.scratchAudible = true;
    if (!this.wsolaScratchBypass) {
      this.wsolaScratchBypass = true;
      this.syncWsolaParams(this.currentPlaybackRate, now, audioNow, 0.012);
    }

    // Audition compensation: if this deck is attenuated by Crossfader (e.g., Deck B while XF is at A)
    // or Channel Fader, bridge the scratch voice cleanly to Master so jog spinning is ALWAYS audible.
    const livePathGain = this.currentChannelFader * this.currentCrossfaderGain;
    const auditionComp = this.isPlaying ? 0 : Math.max(0, 0.65 - livePathGain);
    rampParamTarget(this.scratchAuditionGain.gain, auditionComp, now, audioNow, 0.008);

    // Check if existing scratch voice can smoothly track velocity & phase without re-spawning
    if (this.scratchSource && this.scratchGain && this.scratchDir === dir) {
      const curTrackPos = this.getCurrentScratchTrackSec(audioNow);
      const signedDrift = (clampedTarget - curTrackPos) * dir;
      const driftSec = Math.abs(signedDrift);
      const revSafe =
        dir === 1 ||
        (clampedTarget > this.revWindowStartSec + 0.12 &&
          clampedTarget < this.revWindowStartSec + this.revWindowLenSec - 0.08);

      if (driftSec < 0.18 && revSafe) {
        const elapsedBuf = Math.max(0, audioNow - this.scratchAnchorCtxTime) * this.scratchRate;
        this.scratchAnchorBufOffset += elapsedBuf;
        this.scratchAnchorCtxTime = audioNow;
        // Proportional phase-lock rate nudge keeps voice locked to finger with zero voice respawn clicks
        const driftScale = Math.max(0.72, Math.min(1.36, 1.0 + signedDrift * 1.45));
        const trackedSpeed = Math.max(0.16, Math.min(5.0, speed * driftScale));
        this.scratchRate = trackedSpeed;
        rampParamTarget(this.scratchSource.playbackRate, trackedSpeed, now, audioNow, 0.008);
        rampParamTarget(this.scratchGain.gain, targetGain, now, audioNow, 0.007);
        return;
      }
    }

    // Spawn a smoothly crossfaded scratch voice (forward = direct buffer, reverse = 4.0s reusable reverse window)
    let playBuf: AudioBuffer = buf;
    let startOffset = clampedTarget;

    if (dir === -1) {
      const insideWindow =
        this.revScratchBuf !== null &&
        clampedTarget > this.revWindowStartSec + 0.18 &&
        clampedTarget < this.revWindowStartSec + this.revWindowLenSec - 0.08;
      if (!insideWindow) {
        if (!this.fillReverseScratchWindow(clampedTarget)) return;
      }
      if (!this.revScratchBuf) return;
      playBuf = this.revScratchBuf;
      startOffset = Math.max(
        0.002,
        Math.min(
          this.revWindowLenSec - 0.015,
          this.revWindowStartSec + this.revWindowLenSec - clampedTarget
        )
      );
    }

    // Crossfade previous scratch node out cleanly (6 ms)
    this.fadeOutScratchNode(this.scratchSource, this.scratchGain, audioNow);

    const src = this.ctx.createBufferSource();
    src.buffer = playBuf;
    src.loop = dir === 1;
    if (dir === 1) {
      src.loopStart = 0;
      src.loopEnd = dur;
    }
    initParamSafe(src.playbackRate, speed, audioNow);

    const g = this.ctx.createGain();
    scheduleLinearSegment(g.gain, 0.0001, targetGain, audioNow, audioNow, audioNow + 0.006);

    src.connect(g).connect(this.input);
    src.start(audioNow, startOffset);

    this.scratchSource = src;
    this.scratchGain = g;
    this.scratchDir = dir;
    this.scratchAnchorCtxTime = audioNow;
    this.scratchAnchorBufOffset = startOffset;
    this.scratchRate = speed;
  }

  /**
   * Called on the 22 ms LookaheadScheduler tick: smoothly silences scratch audio when the DJ's hand stops moving.
   */
  public tickScratchDecay(audioNow = this.ctx.currentTime): void {
    if (!this.scratchActive) return;
    const now = this.ctx.currentTime;
    const idleSec = audioNow - this.scratchLastMotionAudioTime;
    if (idleSec > 0.24) {
      this.stopScratch(audioNow);
    } else if (idleSec > 0.11 && this.scratchGain) {
      rampParamTarget(this.scratchGain.gain, 0.0001, now, audioNow, 0.018);
      rampParamTarget(this.scratchAuditionGain.gain, 0.0, now, audioNow, 0.018);
    }
  }

  public setWsolaScratchBypass(bypass: boolean, rampSec = 0.012): void {
    if (this.wsolaScratchBypass === bypass) return;
    this.wsolaScratchBypass = bypass;
    const now = this.ctx.currentTime;
    this.syncWsolaParams(this.currentPlaybackRate, now, now, Math.max(0.008, rampSec));
  }

  public stopScratch(atAudioTime = this.ctx.currentTime): void {
    const src = this.scratchSource;
    const g = this.scratchGain;
    this.scratchSource = null;
    this.scratchGain = null;
    this.scratchDir = 0;
    this.scratchVelSmooth = 0;
    this.scratchActive = false;
    this.scratchAudible = false;
    if (this.wsolaScratchBypass) {
      this.wsolaScratchBypass = false;
      this.syncWsolaParams(this.currentPlaybackRate, this.ctx.currentTime, atAudioTime, 0.012);
    }
    const now = this.ctx.currentTime;
    rampParamTarget(this.scratchAuditionGain.gain, 0.0, now, atAudioTime, 0.008);
    this.fadeOutScratchNode(src, g, atAudioTime);
  }

  public updateLoopBounds(loopEnabled: boolean, loopStartSec: number, loopEndSec: number): void {
    const dur = this.buffer?.duration ?? 0;
    const now = this.ctx.currentTime;
    const wasLooping = this.loopEnabled;
    const livePos = this.isPlaying ? this.getPlayheadTime(now) : this.anchorTrackSec;
    const liveRate = this.getInstantPlaybackRate(now);

    const nextEnabled = loopEnabled && loopEndSec > loopStartSec + 0.02;
    const nextStart = nextEnabled ? Math.max(0, loopStartSec) : 0;
    const nextEnd = nextEnabled ? Math.min(dur, loopEndSec) : dur;

    if (!nextEnabled && this.safetyLoopActive) {
      this.releaseSeamlessSafetyLoop();
      return;
    }

    this.loopEnabled = nextEnabled;
    this.loopStartSec = nextStart;
    this.loopEndSec = nextEnd;

    if (!this.isPlaying || !this.buffer || this.safetyLoopActive) {
      return;
    }

    if (nextEnabled) {
      const loopLen = Math.max(0.02, nextEnd - nextStart);
      const outsideBounds = livePos < nextStart - 0.002 || livePos >= nextEnd - 0.012;
      if (outsideBounds || !this.activeSource) {
        const rel = livePos >= nextStart ? (livePos - nextStart) % loopLen : 0;
        const clampedPos = Math.max(nextStart, Math.min(nextEnd - 0.005, nextStart + rel));
        this.startPlayback(clampedPos, liveRate, true, nextStart, nextEnd, now);
      } else {
        this.anchorTrackSec = livePos;
        this.anchorCtxTime = now;
        this.rampStartCtxTime = 0;
        this.rampEndCtxTime = 0;
        this.currentPlaybackRate = liveRate;
        this.activeSource.loop = true;
        this.activeSource.loopStart = nextStart;
        this.activeSource.loopEnd = nextEnd;
      }
      return;
    }

    if (wasLooping) {
      // Crossfade-continue from exact live loop position so WebKit/Safari never jumps or rolls back on loop exit
      const resumePos = Math.max(0, Math.min(Math.max(0, dur - 0.02), livePos));
      this.startPlayback(resumePos, liveRate, false, 0, dur, now);
    } else if (this.activeSource) {
      this.activeSource.loop = true;
      this.activeSource.loopStart = 0;
      this.activeSource.loopEnd = dur;
    }
  }

  /**
   * Engages a click-free crossfaded Safety Phrase Loop over [loopStartSec, loopEndSec).
   * Pre-bakes a compact equal-power seam-crossfaded AudioBuffer slice so every loop wrap
   * is completely free of clicks/pops while keeping sample-anchored playhead phase locked.
   */
  public engageSeamlessSafetyLoop(
    loopStartSec: number,
    loopEndSec: number,
    crossfadeMs = 18,
    exactSwitchAudioTime?: number,
    forceStartFromZero = false
  ): boolean {
    const buf = this.buffer;
    if (!buf || buf.duration <= 0.5) return false;

    const dur = buf.duration;
    const safeStart = Math.max(0, Math.min(dur - 0.5, loopStartSec));
    const safeEnd = Math.max(safeStart + 0.4, Math.min(dur, loopEndSec));
    const loopLen = safeEnd - safeStart;
    if (loopLen < 0.4) return false;

    const chCount = Math.min(2, buf.numberOfChannels);
    const sr = buf.sampleRate;
    const srcChannels: Float32Array[] = [];
    let sliceStartSec = 0;

    if (typeof buf.copyFromChannel === 'function') {
      const marginSamples = Math.ceil((Math.min(35, Math.max(8, crossfadeMs)) / 1000) * sr) + 16;
      const sliceStart = Math.max(0, Math.round(safeStart * sr) - marginSamples);
      const sliceEnd = Math.min(buf.length, Math.round(safeEnd * sr) + marginSamples);
      const sliceLen = Math.max(64, sliceEnd - sliceStart);
      sliceStartSec = sliceStart / sr;
      for (let c = 0; c < chCount; c++) {
        const slice = new Float32Array(sliceLen);
        buf.copyFromChannel(slice, c, sliceStart);
        srcChannels.push(slice);
      }
    } else {
      for (let c = 0; c < chCount; c++) {
        srcChannels.push(buf.getChannelData(c));
      }
    }

    const baked = buildCrossfadedLoopBuffer(
      srcChannels,
      sr,
      Math.max(0, safeStart - sliceStartSec),
      Math.max(0.4, safeEnd - sliceStartSec),
      crossfadeMs
    );
    const frameCount = baked.channels[0]?.length ?? 0;
    if (frameCount < 64) return false;

    const loopBuf = this.ctx.createBuffer(chCount, frameCount, buf.sampleRate);
    for (let c = 0; c < chCount; c++) {
      loopBuf.copyToChannel(
        new Float32Array(
          baked.channels[c].buffer as ArrayBuffer,
          baked.channels[c].byteOffset,
          baked.channels[c].length
        ),
        c
      );
    }

    const now = this.ctx.currentTime;
    const switchAt = Math.max(now, exactSwitchAudioTime ?? now);
    const liveTrackPos = this.isPlaying ? this.getPlayheadTime(switchAt) : this.anchorTrackSec;
    const liveRate = this.getInstantPlaybackRate(switchAt);

    this.safetyLoopBuf = loopBuf;
    this.safetyLoopActive = true;
    this.loopEnabled = true;
    this.loopStartSec = safeStart;
    this.loopEndSec = safeEnd;

    if (!this.isPlaying) {
      return true;
    }

    // Phase-match entry offset inside the baked crossfaded loop slice (or jump directly to Bar 1 when requested)
    const rawRel = forceStartFromZero ? 0 : liveTrackPos - safeStart;
    const wrappedRel = forceStartFromZero ? 0 : ((rawRel % loopLen) + loopLen) % loopLen;
    const safeOffset = Math.max(0, Math.min(Math.max(0, loopBuf.duration - 0.01), wrappedRel));

    const prevSrc = this.activeSource;
    const prevGain = this.activeSourceGain;

    const nextSrc = this.ctx.createBufferSource();
    nextSrc.buffer = loopBuf;
    nextSrc.loop = true;
    nextSrc.loopStart = 0;
    nextSrc.loopEnd = loopBuf.duration;
    initParamSafe(nextSrc.playbackRate, liveRate, switchAt);

    const nextGain = this.ctx.createGain();
    const xfadeSec = 0.012;
    scheduleLinearSegment(nextGain.gain, 0.0001, 1.0, now, switchAt, switchAt + xfadeSec);

    nextSrc.connect(nextGain).connect(this.input);
    nextSrc.start(switchAt, safeOffset);

    // De-click crossfade out the previous voice seamlessly across the same 12ms window
    declickStopAndDisconnectVoice(prevSrc, prevGain, now, switchAt, xfadeSec);

    this.activeSource = nextSrc;
    this.activeSourceGain = nextGain;
    this.anchorTrackSec = safeStart + safeOffset;
    this.anchorCtxTime = switchAt;
    this.rampStartCtxTime = 0;
    this.rampEndCtxTime = 0;
    this.currentPlaybackRate = liveRate;
    return true;
  }

  /**
   * Releases the temporary click-free Safety Phrase Loop buffer and restores normal loop bounds.
   */
  public releaseSeamlessSafetyLoop(): void {
    const wasActive = this.safetyLoopActive;
    const now = this.ctx.currentTime;
    // Capture wrapped loop playhead BEFORE clearing loopEnabled/loopStartSec/loopEndSec
    const resumePos = wasActive && this.isPlaying && this.buffer ? this.getPlayheadTime(now) : this.anchorTrackSec;
    const rate = this.getInstantPlaybackRate(now);

    this.safetyLoopActive = false;
    this.safetyLoopBuf = null;
    this.loopEnabled = false;
    this.loopStartSec = 0;
    this.loopEndSec = this.buffer ? this.buffer.duration : 0;

    if (wasActive && this.isPlaying && this.buffer) {
      this.startPlayback(resumePos, rate, false, 0, this.buffer.duration, now);
    }
  }

  private stopSourceWithDeclick(atAudioTime = this.ctx.currentTime): void {
    const src = this.activeSource;
    const g = this.activeSourceGain;
    this.activeSource = null;
    this.activeSourceGain = null;
    declickStopAndDisconnectVoice(src, g, this.ctx.currentTime, atAudioTime, 0.008);
  }

  /**
   * AutoGain Trim in dB (LUFS normalization, clamped to [-12, +6] dB for zero-clipping dual-track headroom).
   */
  public setAutoGainDb(gainDb: number, atTime?: number): void {
    const safeDb = Number.isFinite(gainDb) ? gainDb : 0;
    const clamped = Math.max(-12, Math.min(6, safeDb));
    const lin = Math.pow(10, clamped / 20);
    this.lastTrimLinear = lin;
    const now = this.ctx.currentTime;
    rampParamTarget(this.trimGain.gain, lin, now, atTime, 0.02);
  }

  private computeIsolatorLinearGain(valueDb: number, killed: boolean): number {
    if (killed || valueDb <= -23.5) {
      return 0.0; // True -∞ dB isolator kill
    }
    if (valueDb < 0) {
      const norm = Math.max(0, 1 + valueDb / 24);
      return norm * norm;
    }
    const cappedBoostDb = Math.min(6, valueDb * 0.5);
    return Math.pow(10, cappedBoostDb / 20);
  }

  /**
   * 3-Band Isolator EQ (manual/direct path):
   * - valueDb <= -24 or killed === true -> exact linear 0.0 (-∞ dB true isolator kill!)
   * - valueDb === 0 -> exact linear 1.0 (0.000 dB unity flat sum)
   * - valueDb > 0 -> smooth +6 dB boost ceiling (capped at +6 dB to preserve club headroom)
   */
  public setIsolatorBand(
    band: 'low' | 'mid' | 'high',
    valueDb: number,
    killed: boolean,
    atTime?: number,
    tau = 0.016,
    fromUser = false
  ): void {
    if (fromUser) {
      this.claimUserTakeover(band);
    }
    const node =
      band === 'low' ? this.isoLowGain : band === 'mid' ? this.isoMidGain : this.isoHighGain;
    const linearGain = this.computeIsolatorLinearGain(valueDb, killed);
    this.lastIsoLinear[band] = linearGain;
    rampParamTarget(node.gain, linearGain, this.ctx.currentTime, atTime, tau);
  }

  /**
   * Epoch- and Soft-Takeover-guarded linear-segment Isolator EQ ramp (`scheduleLinearSegment`)
   * for phase-coherent Bar-1 Bass Swaps and smooth Mid/High sculpting during AutoMix.
   */
  public scheduleIsolatorBandRamp(
    band: 'low' | 'mid' | 'high',
    valueDb: number,
    killed: boolean,
    startTime: number,
    endTime: number,
    epoch: number
  ): boolean {
    if (epoch !== this.automationEpoch || this.hasUserTakeover(band)) {
      return false;
    }
    const node =
      band === 'low' ? this.isoLowGain : band === 'mid' ? this.isoMidGain : this.isoHighGain;
    const targetLinear = this.computeIsolatorLinearGain(valueDb, killed);
    const prevLinear = this.lastIsoLinear[band];
    if (Math.abs(targetLinear - prevLinear) < 1e-4) {
      return true;
    }
    const now = this.ctx.currentTime;
    scheduleLinearSegment(node.gain, prevLinear, targetLinear, now, startTime, endTime);
    this.lastIsoLinear[band] = targetLinear;
    return true;
  }

  private computeBipolarFilterTargets(sliderPos01: number): {
    lpHz: number;
    lpQ: number;
    hpHz: number;
    hpQ: number;
  } {
    const pos = Math.max(0, Math.min(1, sliderPos01));
    const deadband = 0.025;
    if (Math.abs(pos - 0.5) <= deadband) {
      return {
        lpHz: 20000,
        lpQ: WEBAUDIO_BUTTERWORTH_Q_DB,
        hpHz: 20,
        hpQ: WEBAUDIO_BUTTERWORTH_Q_DB,
      };
    }
    if (pos < 0.5) {
      const norm = Math.max(0, Math.min(1, pos / (0.5 - deadband)));
      const qCurve = Math.pow(Math.sin(norm * Math.PI), 0.85);
      // Smooth Web Audio LP resonance in dB: flat Butterworth (-3.01 dB) -> musical club sweep (+5.4 dB)
      const qDb = WEBAUDIO_BUTTERWORTH_Q_DB + 8.4 * qCurve;
      const lpHz = normalizedToLogHz(norm, 38, 19000);
      return { lpHz, lpQ: qDb, hpHz: 20, hpQ: WEBAUDIO_BUTTERWORTH_Q_DB };
    }
    const norm = Math.max(0, Math.min(1, (pos - (0.5 + deadband)) / (0.5 - deadband)));
    const qCurve = Math.pow(Math.sin(norm * Math.PI), 0.85);
    const qDb = WEBAUDIO_BUTTERWORTH_Q_DB + 8.4 * qCurve;
    const hpHz = normalizedToLogHz(norm, 24, 13500);
    return { lpHz: 20000, lpQ: WEBAUDIO_BUTTERWORTH_Q_DB, hpHz, hpQ: qDb };
  }

  /**
   * Smooth Dual-Filter Bipolar Color Filter (manual/direct path):
   * - 0.5 ± 0.025: transparent (LPF @ 20kHz Q=0.707, HPF @ 20Hz Q=0.707)
   * - < 0.5: LPF sweeps 19kHz -> 38Hz with controlled resonant Q (0.78..2.33)
   * - > 0.5: HPF sweeps 24Hz -> 13.5kHz with controlled resonant Q (0.78..2.33)
   */
  public setBipolarFilter(
    sliderPos01: number,
    atTime?: number,
    tau = 0.018,
    fromUser = false
  ): void {
    if (fromUser) {
      this.claimUserTakeover('filter');
    }
    const now = this.ctx.currentTime;
    const { lpHz, lpQ, hpHz, hpQ } = this.computeBipolarFilterTargets(sliderPos01);
    this.lastLpfHz = lpHz;
    this.lastLpfQ = lpQ;
    this.lastHpfHz = hpHz;
    this.lastHpfQ = hpQ;
    rampParamTarget(this.colorLpf.frequency, lpHz, now, atTime, tau);
    rampParamTarget(this.colorLpf.Q, lpQ, now, atTime, tau);
    rampParamTarget(this.colorHpf.frequency, hpHz, now, atTime, tau);
    rampParamTarget(this.colorHpf.Q, hpQ, now, atTime, tau);
  }

  /**
   * Epoch- and Soft-Takeover-guarded linear-segment Bipolar Filter sweep (`scheduleLinearSegment`).
   */
  public scheduleBipolarFilterRamp(
    sliderPos01: number,
    startTime: number,
    endTime: number,
    epoch: number
  ): boolean {
    if (epoch !== this.automationEpoch || this.hasUserTakeover('filter')) {
      return false;
    }
    const { lpHz, lpQ, hpHz, hpQ } = this.computeBipolarFilterTargets(sliderPos01);
    const now = this.ctx.currentTime;
    if (Math.abs(lpHz - this.lastLpfHz) > 0.5) {
      scheduleLinearSegment(this.colorLpf.frequency, this.lastLpfHz, lpHz, now, startTime, endTime);
      this.lastLpfHz = lpHz;
    }
    if (Math.abs(lpQ - this.lastLpfQ) > 0.005) {
      scheduleLinearSegment(this.colorLpf.Q, this.lastLpfQ, lpQ, now, startTime, endTime);
      this.lastLpfQ = lpQ;
    }
    if (Math.abs(hpHz - this.lastHpfHz) > 0.5) {
      scheduleLinearSegment(this.colorHpf.frequency, this.lastHpfHz, hpHz, now, startTime, endTime);
      this.lastHpfHz = hpHz;
    }
    if (Math.abs(hpQ - this.lastHpfQ) > 0.005) {
      scheduleLinearSegment(this.colorHpf.Q, this.lastHpfQ, hpQ, now, startTime, endTime);
      this.lastHpfQ = hpQ;
    }
    return true;
  }

  public setStems(stems: DeckStemsState, atTime?: number): void {
    const now = this.ctx.currentTime;
    const anySolo = STEM_NAMES.some((s) => stems[s].solo);
    const isFlat =
      !anySolo &&
      STEM_NAMES.every((s) => !stems[s].muted && Math.abs(stems[s].gain - 1.0) < 0.02);

    if (isFlat) {
      rampParamTarget(this.stemBypassGain.gain, 1.0, now, atTime, 0.016);
      rampParamTarget(this.stemSumGain.gain, 0.0, now, atTime, 0.016);
      return;
    }

    this.ensureStemMatrixConnected();
    rampParamTarget(this.stemBypassGain.gain, 0.0, now, atTime, 0.016);
    rampParamTarget(this.stemSumGain.gain, 0.98, now, atTime, 0.016);
    for (const s of STEM_NAMES) {
      const st = stems[s];
      const audible = anySolo ? st.solo : !st.muted;
      rampParamTarget(this.stemBandGains[s].gain, audible ? st.gain : 0, now, atTime, 0.016);
    }
  }

  public setChannelFader(volume01: number, atTime?: number, fromUser = false): void {
    if (fromUser) {
      this.claimUserTakeover('volume');
    }
    const clamped = Math.max(0, Math.min(1, volume01));
    this.currentChannelFader = clamped;
    rampParamTarget(this.channelFader.gain, clamped, this.ctx.currentTime, atTime, 0.012);
  }

  /**
   * Epoch- and Soft-Takeover-guarded linear-segment Channel Fader ramp (`scheduleLinearSegment`).
   */
  public scheduleChannelFaderRamp(
    volume01: number,
    startTime: number,
    endTime: number,
    epoch: number
  ): boolean {
    if (epoch !== this.automationEpoch || this.hasUserTakeover('volume')) {
      return false;
    }
    const clamped = Math.max(0, Math.min(1, volume01));
    if (Math.abs(clamped - this.currentChannelFader) < 1e-4) {
      return true;
    }
    const now = this.ctx.currentTime;
    scheduleLinearSegment(
      this.channelFader.gain,
      this.currentChannelFader,
      clamped,
      now,
      startTime,
      endTime
    );
    this.currentChannelFader = clamped;
    return true;
  }

  public setCrossfaderGain(gainLinear: number, atTime?: number): void {
    const clamped = Math.max(0, Math.min(1, gainLinear));
    this.currentCrossfaderGain = clamped;
    rampParamTarget(this.crossfadeGain.gain, clamped, this.ctx.currentTime, atTime, 0.01);
  }

  /**
   * Anti-click linear-segment Crossfader gain ramp (`scheduleLinearSegment`) for automated blends.
   */
  public scheduleCrossfaderGainRamp(
    gainLinear: number,
    startTime: number,
    endTime: number
  ): void {
    const clamped = Math.max(0, Math.min(1, gainLinear));
    if (Math.abs(clamped - this.currentCrossfaderGain) < 1e-4) {
      return;
    }
    const now = this.ctx.currentTime;
    scheduleLinearSegment(
      this.crossfadeGain.gain,
      this.currentCrossfaderGain,
      clamped,
      now,
      startTime,
      endTime
    );
    this.currentCrossfaderGain = clamped;
  }

  public setDelaySend(amount01: number, atTime?: number): void {
    const clamped = Math.max(0, Math.min(0.68, amount01));
    if (Math.abs(this.lastDelaySend - clamped) < 0.001) return;
    this.lastDelaySend = clamped;
    rampParamTarget(this.delaySend.gain, clamped, this.ctx.currentTime, atTime, 0.025);
  }

  public setReverbSend(amount01: number, atTime?: number): void {
    const clamped = Math.max(0, Math.min(0.68, amount01));
    if (Math.abs(this.lastReverbSend - clamped) < 0.001) return;
    this.lastReverbSend = clamped;
    rampParamTarget(this.reverbSend.gain, clamped, this.ctx.currentTime, atTime, 0.03);
  }

  /**
   * Zero-allocation per-deck FFT band & VU metering pass.
   */
  public sampleMetering(stems: DeckStemsState): DeckMeterSnapshot {
    const m = this.meterOut;
    if (!this.isPlaying && !this.scratchAudible) {
      m.vu = m.vu > 0.005 ? m.vu * 0.84 : 0;
      m.low = m.low > 0.005 ? m.low * 0.84 : 0;
      m.mid = m.mid > 0.005 ? m.mid * 0.84 : 0;
      m.high = m.high > 0.005 ? m.high * 0.84 : 0;
      m.full = m.full > 0.005 ? m.full * 0.84 : 0;
      m.stemBass = m.stemBass > 0.005 ? m.stemBass * 0.82 : 0;
      m.stemDrums = m.stemDrums > 0.005 ? m.stemDrums * 0.82 : 0;
      m.stemVocals = m.stemVocals > 0.005 ? m.stemVocals * 0.82 : 0;
      m.stemMusic = m.stemMusic > 0.005 ? m.stemMusic * 0.82 : 0;
      return m;
    }

    this.analyser.getByteFrequencyData(this.freqData);
    const fd = this.freqData;
    let peak = 0;
    let bassSum = 0;
    let drumSum = 0;
    let vocSum = 0;
    let musSum = 0;

    for (let i = 0; i < fd.length; i++) {
      const v = fd[i];
      if (v > peak) peak = v;
      if (i < 5) bassSum += v;
      else if (i < 16) drumSum += v;
      else if (i < 36) vocSum += v;
      else musSum += v;
    }

    const vu = peak / 255;
    m.vu = vu;
    const rawLow = Math.min(1, (bassSum / (5 * 255)) * 1.15);
    const rawMid = Math.min(1, ((drumSum + vocSum) / (31 * 255)) * 1.25);
    const rawHigh = Math.min(1, (musSum / (Math.max(1, fd.length - 36) * 255)) * 1.65);
    const rawFull = Math.min(1, vu * 1.05);

    m.low = m.low * 0.65 + rawLow * 0.35;
    m.mid = m.mid * 0.65 + rawMid * 0.35;
    m.high = m.high * 0.65 + rawHigh * 0.35;
    m.full = m.full * 0.65 + rawFull * 0.35;

    const anySolo = STEM_NAMES.some((s) => stems[s].solo);
    const eff = (s: StemName, raw: number): number => {
      const st = stems[s];
      const audible = anySolo ? st.solo : !st.muted;
      return audible ? Math.min(1, raw * st.gain) : 0;
    };

    m.stemBass = eff('bass', bassSum / (5 * 255));
    m.stemDrums = eff('drums', (bassSum * 0.45 + drumSum * 0.65) / (12 * 255));
    m.stemVocals = eff('vocals', vocSum / (20 * 255));
    m.stemMusic = eff('music', musSum / (Math.max(1, fd.length - 36) * 255));
    return m;
  }

  public getContext(): AudioContext {
    return this.ctx;
  }

  public getIsPlaying(): boolean {
    return this.isPlaying;
  }

  // ---- Step 11 True Key-Lock WSOLA AudioWorklet Integration ----

  public async attachWsolaWorklet(): Promise<boolean> {
    if (this.wsolaNode) return true;
    if (typeof AudioWorkletNode === 'undefined' || !this.ctx.audioWorklet) {
      return false;
    }

    try {
      const loaded = await loadAudioWorkletModuleSafely(this.ctx, wsolaWorkletUrl);
      if (!loaded) return false;

      const node = new AudioWorkletNode(this.ctx, 'artss-wsola-keylock-processor', {
        numberOfInputs: 1,
        numberOfOutputs: 1,
        outputChannelCount: [2],
      });

      const now = this.ctx.currentTime;
      const pTempo = node.parameters.get('tempoRatio');
      const pWet = node.parameters.get('wetMix');
      const pLat = node.parameters.get('latencyMix');
      const safeRatio = this.clampWsolaRatio(this.currentPlaybackRate);
      const targetLat = this.computeTargetWsolaLatencyMix();
      const targetWet = this.computeTargetWsolaWetMix(safeRatio);

      if (pTempo) initParamSafe(pTempo, safeRatio, now);
      if (pWet) initParamSafe(pWet, targetWet, now);
      if (pLat) initParamSafe(pLat, targetLat, now);

      this.lastWsolaTempoRatio = safeRatio;
      this.lastWsolaWetMix = targetWet;
      this.lastWsolaLatencyMix = targetLat;

      // Insert cleanly between trimGain -> isoInput without touching the LR4 topology
      this.trimGain.disconnect();
      this.trimGain.connect(node);
      node.connect(this.isoInput);
      this.wsolaNode = node;
      return true;
    } catch {
      return false;
    }
  }

  public isWsolaAttached(): boolean {
    return this.wsolaNode !== null;
  }

  public getWsolaNode(): AudioWorkletNode | null {
    return this.wsolaNode;
  }

  public isWsolaWetActive(): boolean {
    return (
      this.wsolaNode !== null &&
      this.lastWsolaLatencyMix > 0.5 &&
      this.lastWsolaWetMix >= 0.5
    );
  }

  public getWsolaMemoryBytes(): number {
    return this.wsolaNode ? this.wsolaMemoryBytes : 0;
  }

  /**
   * Returns exact current group delay of the WSOLA Key-Lock stage in seconds.
   * When KEY LOCK is AUTO (latencyMix === 1), returns fixedLatency / sampleRate on BOTH
   * dry and wet decks so Deck A and Deck B stay locked at 0.0 ms relative phase offset!
   */
  public getProcessingLatencySec(): number {
    if (!this.wsolaNode || this.lastWsolaLatencyMix <= 0.01) {
      return 0;
    }
    return this.wsolaLatencySamples / Math.max(16000, this.ctx.sampleRate || 48000);
  }

  public setKeyLockMode(mode: KeyLockMode, ecoBypass: boolean, atTime?: number): void {
    this.keyLockMode = mode;
    this.keyLockEcoBypass = ecoBypass;
    const now = this.ctx.currentTime;
    const t = Math.max(now, atTime ?? now);
    this.syncWsolaParams(this.currentPlaybackRate, now, t, 0.015);
  }

  public setWsolaAutoWetOverride(active: boolean | null, atTime?: number): void {
    this.wsolaWetOverride = active;
    const now = this.ctx.currentTime;
    const t = Math.max(now, atTime ?? now);
    this.syncWsolaParams(this.currentPlaybackRate, now, t, 0.012);
  }

  private clampWsolaRatio(rate: number): number {
    if (!Number.isFinite(rate)) return 1.0;
    return Math.max(WSOLA_MIN_TEMPO_RATIO, Math.min(WSOLA_MAX_TEMPO_RATIO, rate));
  }

  private computeTargetWsolaLatencyMix(): number {
    return this.keyLockMode === 'AUTO' && !this.keyLockEcoBypass ? 1.0 : 0.0;
  }

  private computeTargetWsolaWetMix(rate: number): number {
    if (this.keyLockMode !== 'AUTO' || this.keyLockEcoBypass || this.wsolaScratchBypass) {
      return 0.0;
    }
    const diff = Math.abs(rate - 1.0);
    if (diff < WSOLA_DRY_DEADBAND) {
      return 0.0;
    }
    if (this.wsolaWetOverride !== null) {
      return this.wsolaWetOverride ? 1.0 : 0.0;
    }
    return diff >= WSOLA_AUTO_ENABLE_THRESHOLD ? 1.0 : 0.0;
  }

  private syncWsolaParams(rate: number, now: number, atTime: number, rampSec: number): void {
    const node = this.wsolaNode;
    const clampedRatio = this.clampWsolaRatio(rate);
    const targetLat = this.computeTargetWsolaLatencyMix();
    const targetWet = this.computeTargetWsolaWetMix(clampedRatio);

    if (node) {
      const pTempo = node.parameters.get('tempoRatio');
      const pWet = node.parameters.get('wetMix');
      const pLat = node.parameters.get('latencyMix');
      const dur = Math.max(0.012, rampSec);

      if (pTempo && Math.abs(clampedRatio - this.lastWsolaTempoRatio) > 1e-4) {
        cancelAndRampTo(pTempo, clampedRatio, now, dur, atTime, this.lastWsolaTempoRatio);
      }
      if (pWet && Math.abs(targetWet - this.lastWsolaWetMix) > 1e-4) {
        cancelAndRampTo(pWet, targetWet, now, dur, atTime, this.lastWsolaWetMix);
      }
      if (pLat && Math.abs(targetLat - this.lastWsolaLatencyMix) > 1e-4) {
        cancelAndRampTo(pLat, targetLat, now, dur, atTime, this.lastWsolaLatencyMix);
      }
    }

    this.lastWsolaTempoRatio = clampedRatio;
    this.lastWsolaWetMix = targetWet;
    this.lastWsolaLatencyMix = targetLat;
  }

  private scheduleWsolaTempoRamp(
    startRate: number,
    endRate: number,
    now: number,
    startTime: number,
    endTime: number
  ): void {
    const node = this.wsolaNode;
    const r0 = this.clampWsolaRatio(startRate);
    const r1 = this.clampWsolaRatio(endRate);
    const targetLat = this.computeTargetWsolaLatencyMix();
    const targetWet = this.computeTargetWsolaWetMix(r1);

    if (node) {
      const pTempo = node.parameters.get('tempoRatio');
      const pWet = node.parameters.get('wetMix');
      const pLat = node.parameters.get('latencyMix');
      if (pTempo) {
        scheduleLinearSegment(pTempo, r0, r1, now, startTime, endTime);
      }
      if (pWet && Math.abs(targetWet - this.lastWsolaWetMix) > 1e-4) {
        scheduleLinearSegment(
          pWet,
          this.lastWsolaWetMix,
          targetWet,
          now,
          startTime,
          Math.max(startTime + 0.012, Math.min(endTime, startTime + 0.018))
        );
      }
      if (pLat && Math.abs(targetLat - this.lastWsolaLatencyMix) > 1e-4) {
        scheduleLinearSegment(
          pLat,
          this.lastWsolaLatencyMix,
          targetLat,
          now,
          startTime,
          startTime + 0.015
        );
      }
    }

    this.lastWsolaTempoRatio = r1;
    this.lastWsolaWetMix = targetWet;
    this.lastWsolaLatencyMix = targetLat;
  }

  /**
   * Captures complete transport + DSP + automation ownership state prior to an iOS
   * Screen-Lock Watchdog AudioContext rebuild so zero position/EQ/epoch/keyLock state is lost.
   */
  public captureRecoverySnapshot(atAudioTime = this.ctx.currentTime): DeckChannelRecoverySnapshot {
    return {
      isPlaying: this.isPlaying,
      playheadSec: this.getPlayheadTime(atAudioTime),
      playbackRate: this.getInstantPlaybackRate(atAudioTime),
      loopEnabled: this.loopEnabled,
      loopStartSec: this.loopStartSec,
      loopEndSec: this.loopEndSec,
      trimLinear: this.lastTrimLinear,
      isoLowLinear: this.lastIsoLinear.low,
      isoMidLinear: this.lastIsoLinear.mid,
      isoHighLinear: this.lastIsoLinear.high,
      lpfHz: this.lastLpfHz,
      lpfQ: this.lastLpfQ,
      hpfHz: this.lastHpfHz,
      hpfQ: this.lastHpfQ,
      channelFader: this.currentChannelFader,
      crossfaderGain: this.currentCrossfaderGain,
      delaySend: this.lastDelaySend,
      reverbSend: this.lastReverbSend,
      automationEpoch: this.automationEpoch,
      userTakeoverMask: this.userTakeoverMask,
      keyLockMode: this.keyLockMode,
      keyLockEcoBypass: this.keyLockEcoBypass,
    };
  }

  /**
   * Restores DSP parameters, Key-Lock mode, automation epoch, takeover mask, and paused playhead anchor
   * onto a freshly rebuilt DeckAudioChannel bound to a new AudioContext.
   */
  public restoreRecoverySnapshot(snap: DeckChannelRecoverySnapshot): void {
    const now = this.ctx.currentTime;
    this.lastTrimLinear = snap.trimLinear;
    this.lastIsoLinear.low = snap.isoLowLinear;
    this.lastIsoLinear.mid = snap.isoMidLinear;
    this.lastIsoLinear.high = snap.isoHighLinear;
    this.lastLpfHz = snap.lpfHz;
    this.lastLpfQ = snap.lpfQ;
    this.lastHpfHz = snap.hpfHz;
    this.lastHpfQ = snap.hpfQ;
    this.currentChannelFader = snap.channelFader;
    this.currentCrossfaderGain = snap.crossfaderGain;
    this.lastDelaySend = snap.delaySend;
    this.lastReverbSend = snap.reverbSend;
    this.automationEpoch = snap.automationEpoch;
    this.userTakeoverMask = snap.userTakeoverMask;
    this.keyLockMode = snap.keyLockMode;
    this.keyLockEcoBypass = snap.keyLockEcoBypass;

    initParamSafe(this.trimGain.gain, snap.trimLinear, now);
    initParamSafe(this.isoLowGain.gain, snap.isoLowLinear, now);
    initParamSafe(this.isoMidGain.gain, snap.isoMidLinear, now);
    initParamSafe(this.isoHighGain.gain, snap.isoHighLinear, now);
    initParamSafe(this.colorLpf.frequency, snap.lpfHz, now);
    initParamSafe(this.colorLpf.Q, snap.lpfQ, now);
    initParamSafe(this.colorHpf.frequency, snap.hpfHz, now);
    initParamSafe(this.colorHpf.Q, snap.hpfQ, now);
    initParamSafe(this.channelFader.gain, snap.channelFader, now);
    initParamSafe(this.crossfadeGain.gain, snap.crossfaderGain, now);
    initParamSafe(this.delaySend.gain, snap.delaySend, now);
    initParamSafe(this.reverbSend.gain, snap.reverbSend, now);

    this.currentPlaybackRate = Math.max(0.05, Math.min(2.5, snap.playbackRate));
    this.anchorTrackSec = snap.playheadSec;
    this.anchorCtxTime = now;
    this.updateLoopBounds(snap.loopEnabled, snap.loopStartSec, snap.loopEndSec);
    this.syncWsolaParams(this.currentPlaybackRate, now, now, 0.012);
  }

  public dispose(): void {
    this.stopSourceWithDeclick();
    this.stopScratch();
    if (this.wsolaNode) {
      try {
        this.wsolaNode.disconnect();
      } catch {
        // ignore
      }
      this.wsolaNode = null;
    }
    this.buffer = null;
    this.revScratchBuf = null;
    this.revScratchChunk = null;
    this.safetyLoopBuf = null;
    this.safetyLoopActive = false;
    this.isPlaying = false;
    disconnectNodesSafe(this.ownedNodes);
    this.ownedNodes.length = 0;
  }
}
