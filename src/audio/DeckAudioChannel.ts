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

import type { DeckId, StemName, DeckStemsState } from '../types';
import { AUDIO_HEADROOM } from './audioQualityDsp';
import { normalizedToLogHz } from './beatwaveSynth';

const CROSSOVER_LOW_MID_HZ = 250;
const CROSSOVER_MID_HIGH_HZ = 2500;
const STEM_NAMES: readonly StemName[] = ['drums', 'bass', 'vocals', 'music'];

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
  private readonly stemFilterNodes: BiquadFilterNode[] = [];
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
  private revWindowStartSec = 0;
  private revWindowLenSec = 0;

  // Zero-allocation FFT buffer + cached send state
  private readonly freqData: Uint8Array<ArrayBuffer>;
  private lastDelaySend = 0;
  private lastReverbSend = 0;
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

    this.input = ctx.createGain();
    this.input.gain.value = 1.0;

    // 1. AutoGain Trim (LUFS normalization)
    this.trimGain = ctx.createGain();
    this.trimGain.gain.value = 1.0;
    this.input.connect(this.trimGain);

    // 2. Phase-Coherent 4th-Order Linkwitz-Riley (LR24) 3-Band Isolator EQ
    //    Low (< 250 Hz): LP2(250) -> LP2(250) -> AP2(2500, Q=√½) -> isoLowGain
    //    MidHigh (> 250 Hz): HP2(250) -> HP2(250)
    //      -> Mid (250–2500 Hz): LP2(2500) -> LP2(2500) -> isoMidGain
    //      -> High (> 2500 Hz):  HP2(2500) -> HP2(2500) -> isoHighGain
    const makeBiquad = (type: BiquadFilterType, freq: number, q = Math.SQRT1_2): BiquadFilterNode => {
      const f = ctx.createBiquadFilter();
      f.type = type;
      f.frequency.value = freq;
      f.Q.value = q;
      return f;
    };

    const lowLp1 = makeBiquad('lowpass', CROSSOVER_LOW_MID_HZ);
    const lowLp2 = makeBiquad('lowpass', CROSSOVER_LOW_MID_HZ);
    const lowPhaseAlign = makeBiquad('allpass', CROSSOVER_MID_HIGH_HZ);
    this.isoLowGain = ctx.createGain();
    this.isoLowGain.gain.value = 1.0;

    const midHighHp1 = makeBiquad('highpass', CROSSOVER_LOW_MID_HZ);
    const midHighHp2 = makeBiquad('highpass', CROSSOVER_LOW_MID_HZ);

    const midLp1 = makeBiquad('lowpass', CROSSOVER_MID_HIGH_HZ);
    const midLp2 = makeBiquad('lowpass', CROSSOVER_MID_HIGH_HZ);
    this.isoMidGain = ctx.createGain();
    this.isoMidGain.gain.value = 1.0;

    const highHp1 = makeBiquad('highpass', CROSSOVER_MID_HIGH_HZ);
    const highHp2 = makeBiquad('highpass', CROSSOVER_MID_HIGH_HZ);
    this.isoHighGain = ctx.createGain();
    this.isoHighGain.gain.value = 1.0;

    this.isoSum = ctx.createGain();
    this.isoSum.gain.value = 1.0;

    this.trimGain
      .connect(lowLp1)
      .connect(lowLp2)
      .connect(lowPhaseAlign)
      .connect(this.isoLowGain)
      .connect(this.isoSum);

    this.trimGain.connect(midHighHp1).connect(midHighHp2);
    midHighHp2.connect(midLp1).connect(midLp2).connect(this.isoMidGain).connect(this.isoSum);
    midHighHp2.connect(highHp1).connect(highHp2).connect(this.isoHighGain).connect(this.isoSum);

    // 3. Lazy 4-Stem Matrix (default transparent bypass with ZERO filter load until used)
    this.stemBypassGain = ctx.createGain();
    this.stemBypassGain.gain.value = 1.0;
    this.stemSumGain = ctx.createGain();
    this.stemSumGain.gain.value = 0.0;
    this.stemPostMerge = ctx.createGain();
    this.stemPostMerge.gain.value = 1.0;

    this.stemBandGains = {
      drums: ctx.createGain(),
      bass: ctx.createGain(),
      vocals: ctx.createGain(),
      music: ctx.createGain(),
    };
    for (const s of STEM_NAMES) this.stemBandGains[s].gain.value = 1.0;

    this.isoSum.connect(this.stemBypassGain).connect(this.stemPostMerge);

    // 4. Smooth Dual-Filter Bipolar Color Filter (series LPF + HPF — never switches filter type!)
    this.colorLpf = makeBiquad('lowpass', 20000, Math.SQRT1_2);
    this.colorHpf = makeBiquad('highpass', 20, Math.SQRT1_2);

    // 5. Send FX (Pre-fader Dub Delay & Reverb Wash)
    this.delaySend = ctx.createGain();
    this.delaySend.gain.value = 0;
    this.reverbSend = ctx.createGain();
    this.reverbSend.gain.value = 0;

    // 6. Channel Fader -> Equal-Power Crossfader -> Deck Analyser -> Master Bus
    this.channelFader = ctx.createGain();
    this.channelFader.gain.value = 0.92;

    this.crossfadeGain = ctx.createGain();
    this.crossfadeGain.gain.value = AUDIO_HEADROOM.crossfaderHeadroom;

    this.analyser = ctx.createAnalyser();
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
    this.scratchAuditionGain = ctx.createGain();
    this.scratchAuditionGain.gain.value = 0.0;
    this.colorHpf.connect(this.scratchAuditionGain).connect(this.analyser);

    // Pre-fader / post-color-filter sends into FxSendRack
    this.colorHpf.connect(this.delaySend).connect(dubDelayInput);
    this.colorHpf.connect(this.reverbSend).connect(reverbWashInput);
  }

  private ensureStemMatrixConnected(): void {
    if (this.stemMatrixConnected) return;
    const ctx = this.ctx;

    const addF = (type: BiquadFilterType, freq: number, q: number, gainDb = 0): BiquadFilterNode => {
      const f = ctx.createBiquadFilter();
      f.type = type;
      f.frequency.value = freq;
      f.Q.value = q;
      if (gainDb !== 0) f.gain.value = gainDb;
      this.stemFilterNodes.push(f);
      return f;
    };

    // Bass stem (LR24 <= 195 Hz)
    const bassLp1 = addF('lowpass', 195, Math.SQRT1_2);
    const bassLp2 = addF('lowpass', 195, Math.SQRT1_2);
    this.isoSum.connect(bassLp1).connect(bassLp2).connect(this.stemBandGains.bass).connect(this.stemSumGain);

    // Drums stem (kick punch + snare snap + hi-hat air)
    const drumsLowBp = addF('bandpass', 95, 1.15);
    const drumsKickTrim = ctx.createGain();
    drumsKickTrim.gain.value = 0.92;
    const drumsSnapBp = addF('bandpass', 2350, 1.35);
    const drumsSnapTrim = ctx.createGain();
    drumsSnapTrim.gain.value = 0.45;
    const drumsHiHp = addF('highpass', 6200, Math.SQRT1_2);
    this.isoSum.connect(drumsLowBp).connect(drumsKickTrim).connect(this.stemBandGains.drums);
    this.isoSum.connect(drumsSnapBp).connect(drumsSnapTrim).connect(this.stemBandGains.drums);
    this.isoSum.connect(drumsHiHp).connect(this.stemBandGains.drums);
    this.stemBandGains.drums.connect(this.stemSumGain);

    // Vocals stem
    const vocHp = addF('highpass', 250, Math.SQRT1_2);
    const vocBp = addF('bandpass', 1520, 0.68);
    const vocFocus = addF('peaking', 2750, 1.1, 2.0);
    this.isoSum.connect(vocHp).connect(vocBp).connect(vocFocus).connect(this.stemBandGains.vocals).connect(this.stemSumGain);

    // Music stem
    const musHp = addF('highpass', 210, Math.SQRT1_2);
    const musDip = addF('peaking', 1420, 0.78, -5.0);
    const musLp = addF('lowpass', 8200, Math.SQRT1_2);
    this.isoSum.connect(musHp).connect(musDip).connect(musLp).connect(this.stemBandGains.music).connect(this.stemSumGain);

    this.stemSumGain.connect(this.stemPostMerge);
    this.stemMatrixConnected = true;
  }

  public setBuffer(buffer: AudioBuffer | null): void {
    this.stopSourceWithDeclick();
    this.stopScratch();
    this.buffer = buffer;
    this.revScratchBuf = null;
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
      this.activeSource.playbackRate.cancelScheduledValues(t);
      if (rampSec <= 0.002) {
        this.activeSource.playbackRate.setValueAtTime(clamped, t);
      } else {
        this.activeSource.playbackRate.setTargetAtTime(clamped, t, rampSec);
      }
    }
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
      const p = this.activeSource.playbackRate;
      p.cancelScheduledValues(t0);
      p.setValueAtTime(startRate, t0);
      p.linearRampToValueAtTime(clampedTarget, t1);
    }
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
    src.playbackRate.setValueAtTime(safeRate, startAt);

    const envGain = this.ctx.createGain();
    envGain.gain.setValueAtTime(0.0001, startAt);
    envGain.gain.linearRampToValueAtTime(1.0, startAt + 0.007);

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
   * Lazily allocates and fills a compact 2.0s reversed AudioBuffer window (~768 KB max)
   * centered with backward runway around targetSec so reverse scratching never duplicates 60 MB WAVs.
   */
  private fillReverseScratchWindow(targetSec: number): boolean {
    const buf = this.buffer;
    if (!buf || buf.length < 64) return false;
    const sr = buf.sampleRate;
    const chCount = Math.min(2, buf.numberOfChannels);
    const maxWinSamples = Math.min(buf.length, Math.floor(sr * 2.0));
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
    // Give ~1.55s of backward runway and ~0.45s of forward margin around targetSec
    const desiredStart = targetSec - winDur * 0.78;
    const winStartSec = Math.max(0, Math.min(Math.max(0, dur - winDur), desiredStart));
    const startSample = Math.max(0, Math.min(buf.length - maxWinSamples, Math.floor(winStartSec * sr)));

    for (let c = 0; c < chCount; c++) {
      const srcData = buf.getChannelData(c);
      const dstData = this.revScratchBuf.getChannelData(c);
      const endSample = startSample + maxWinSamples - 1;
      for (let i = 0; i < maxWinSamples; i++) {
        dstData[i] = srcData[endSample - i];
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
    if (!src) return;
    const t = Math.max(this.ctx.currentTime, atTime);
    if (g) {
      try {
        g.gain.cancelScheduledValues(t);
        g.gain.setValueAtTime(Math.max(0.0001, g.gain.value), t);
        g.gain.linearRampToValueAtTime(0.0001, t + 0.006);
        src.stop(t + 0.009);
      } catch {
        try {
          src.stop();
        } catch {
          // ignore
        }
      }
      src.onended = () => {
        try {
          src.disconnect();
          g.disconnect();
        } catch {
          // ignore
        }
      };
    } else {
      try {
        src.stop();
        src.disconnect();
      } catch {
        // ignore
      }
    }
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
    this.anchorTrackSec = clampedTarget;
    this.anchorCtxTime = audioNow;

    // Instant directional sign-flip reset for sharp baby scratches; smooth EMA within same direction
    const sameSign =
      (velocityRatio >= 0 && this.scratchVelSmooth >= 0) ||
      (velocityRatio < 0 && this.scratchVelSmooth < 0);
    this.scratchVelSmooth = sameSign
      ? this.scratchVelSmooth * 0.32 + velocityRatio * 0.68
      : velocityRatio;

    const effVel = this.scratchVelSmooth;
    const absVel = Math.abs(effVel);
    if (absVel < 0.014) {
      if (this.scratchGain) {
        this.scratchGain.gain.setTargetAtTime(0.0001, audioNow, 0.016);
      }
      return;
    }

    const dir: 1 | -1 = effVel >= 0 ? 1 : -1;
    // Guard reverse scratching right against 0.00s track start to prevent window thrashing
    if (dir === -1 && clampedTarget <= 0.016) {
      if (this.scratchGain) {
        this.scratchGain.gain.setTargetAtTime(0.0001, audioNow, 0.012);
      }
      this.scratchAuditionGain.gain.setTargetAtTime(0.0, audioNow, 0.012);
      return;
    }

    const speed = Math.max(0.22, Math.min(3.8, absVel));
    const targetGain = Math.min(1.05, 0.78 + Math.min(1, absVel * 0.45) * 0.27);
    this.scratchLastMotionAudioTime = audioNow;
    this.scratchActive = true;
    this.scratchAudible = true;

    // Audition compensation: if this deck is attenuated by Crossfader (e.g., Deck B while XF is at A)
    // or Channel Fader, bridge the scratch voice cleanly to Master so jog spinning is ALWAYS audible.
    const livePathGain = this.currentChannelFader * this.currentCrossfaderGain;
    const auditionComp = this.isPlaying ? 0 : Math.max(0, 0.65 - livePathGain);
    this.scratchAuditionGain.gain.setTargetAtTime(auditionComp, audioNow, 0.008);

    // Check if existing scratch voice can smoothly track velocity without re-spawning
    if (this.scratchSource && this.scratchGain && this.scratchDir === dir) {
      const curTrackPos = this.getCurrentScratchTrackSec(audioNow);
      const driftSec = Math.abs(curTrackPos - clampedTarget);
      const revSafe =
        dir === 1 ||
        (clampedTarget > this.revWindowStartSec + 0.09 &&
          clampedTarget < this.revWindowStartSec + this.revWindowLenSec - 0.06);

      if (driftSec < 0.11 && revSafe) {
        const elapsedBuf = Math.max(0, audioNow - this.scratchAnchorCtxTime) * this.scratchRate;
        this.scratchAnchorBufOffset += elapsedBuf;
        this.scratchAnchorCtxTime = audioNow;
        this.scratchRate = speed;
        this.scratchSource.playbackRate.setTargetAtTime(speed, audioNow, 0.011);
        this.scratchGain.gain.setTargetAtTime(targetGain, audioNow, 0.008);
        return;
      }
    }

    // Spawn a smoothly crossfaded scratch voice (forward = direct buffer, reverse = 2.0s reusable reverse window)
    let playBuf: AudioBuffer = buf;
    let startOffset = clampedTarget;

    if (dir === -1) {
      const insideWindow =
        this.revScratchBuf !== null &&
        clampedTarget > this.revWindowStartSec + 0.14 &&
        clampedTarget < this.revWindowStartSec + this.revWindowLenSec - 0.05;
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
    src.playbackRate.setValueAtTime(speed, audioNow);

    const g = this.ctx.createGain();
    g.gain.setValueAtTime(0.0001, audioNow);
    g.gain.linearRampToValueAtTime(targetGain, audioNow + 0.006);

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
    const idleSec = audioNow - this.scratchLastMotionAudioTime;
    if (idleSec > 0.24) {
      this.stopScratch(audioNow);
    } else if (idleSec > 0.11 && this.scratchGain) {
      this.scratchGain.gain.setTargetAtTime(0.0001, audioNow, 0.018);
      this.scratchAuditionGain.gain.setTargetAtTime(0.0, audioNow, 0.018);
    }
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
    this.scratchAuditionGain.gain.setTargetAtTime(0.0, Math.max(this.ctx.currentTime, atAudioTime), 0.008);
    this.fadeOutScratchNode(src, g, atAudioTime);
  }

  public updateLoopBounds(loopEnabled: boolean, loopStartSec: number, loopEndSec: number): void {
    const dur = this.buffer?.duration ?? 0;
    this.loopEnabled = loopEnabled && loopEndSec > loopStartSec + 0.02;
    this.loopStartSec = this.loopEnabled ? Math.max(0, loopStartSec) : 0;
    this.loopEndSec = this.loopEnabled ? Math.min(dur, loopEndSec) : dur;

    if (this.activeSource && this.buffer) {
      this.activeSource.loop = true;
      this.activeSource.loopStart = this.loopStartSec;
      this.activeSource.loopEnd = this.loopEndSec;
    }
  }

  private stopSourceWithDeclick(atAudioTime = this.ctx.currentTime): void {
    const src = this.activeSource;
    const g = this.activeSourceGain;
    this.activeSource = null;
    this.activeSourceGain = null;
    if (!src) return;

    const t = Math.max(this.ctx.currentTime, atAudioTime);
    if (g) {
      try {
        g.gain.cancelScheduledValues(t);
        g.gain.setValueAtTime(g.gain.value, t);
        g.gain.linearRampToValueAtTime(0.0001, t + 0.008);
        src.stop(t + 0.011);
      } catch {
        try {
          src.stop();
        } catch {
          // ignore
        }
      }
      src.onended = () => {
        try {
          src.disconnect();
          g.disconnect();
        } catch {
          // ignore
        }
      };
    } else {
      try {
        src.stop();
        src.disconnect();
      } catch {
        // ignore
      }
    }
  }

  /**
   * AutoGain Trim in dB (LUFS normalization).
   */
  public setAutoGainDb(gainDb: number, atTime?: number): void {
    const clamped = Math.max(-12, Math.min(12, gainDb));
    const lin = Math.pow(10, clamped / 20);
    const t = atTime ?? this.ctx.currentTime;
    this.trimGain.gain.setTargetAtTime(lin, t, 0.02);
  }

  /**
   * 3-Band Isolator EQ:
   * - valueDb <= -24 or killed === true -> exact linear 0.0 (-∞ dB true isolator kill!)
   * - valueDb === 0 -> exact linear 1.0 (0.000 dB unity flat sum)
   * - valueDb > 0 -> smooth +6 dB boost ceiling (capped at +6 dB to preserve club headroom)
   */
  public setIsolatorBand(
    band: 'low' | 'mid' | 'high',
    valueDb: number,
    killed: boolean,
    atTime?: number,
    tau = 0.016
  ): void {
    const node =
      band === 'low' ? this.isoLowGain : band === 'mid' ? this.isoMidGain : this.isoHighGain;
    let linearGain = 1.0;
    if (killed || valueDb <= -23.5) {
      linearGain = 0.0; // True -∞ dB isolator kill
    } else if (valueDb < 0) {
      // Smooth DJ isolator taper from 0 dB down to full kill at -24 dB
      const norm = Math.max(0, 1 + valueDb / 24);
      linearGain = norm * norm;
    } else {
      const cappedBoostDb = Math.min(6, valueDb * 0.5);
      linearGain = Math.pow(10, cappedBoostDb / 20);
    }
    const t = atTime ?? this.ctx.currentTime;
    node.gain.setTargetAtTime(linearGain, t, tau);
  }

  /**
   * Smooth Dual-Filter Bipolar Color Filter:
   * - 0.5 ± 0.025: transparent (LPF @ 20kHz Q=0.707, HPF @ 20Hz Q=0.707)
   * - < 0.5: LPF sweeps 19kHz -> 38Hz with controlled resonant Q (0.71..2.35)
   * - > 0.5: HPF sweeps 24Hz -> 13.5kHz with controlled resonant Q (0.71..2.35)
   */
  public setBipolarFilter(sliderPos01: number, atTime?: number, tau = 0.018): void {
    const pos = Math.max(0, Math.min(1, sliderPos01));
    const t = atTime ?? this.ctx.currentTime;
    const deadband = 0.025;

    if (Math.abs(pos - 0.5) <= deadband) {
      this.colorLpf.frequency.setTargetAtTime(20000, t, tau);
      this.colorLpf.Q.setTargetAtTime(Math.SQRT1_2, t, tau);
      this.colorHpf.frequency.setTargetAtTime(20, t, tau);
      this.colorHpf.Q.setTargetAtTime(Math.SQRT1_2, t, tau);
      return;
    }

    if (pos < 0.5) {
      const norm = Math.max(0, Math.min(1, pos / (0.5 - deadband)));
      const qCurve = Math.pow(Math.sin(norm * Math.PI), 0.85);
      const q = 0.78 + 1.55 * qCurve;
      const lpHz = normalizedToLogHz(norm, 38, 19000);
      this.colorLpf.frequency.setTargetAtTime(lpHz, t, tau);
      this.colorLpf.Q.setTargetAtTime(q, t, tau);
      this.colorHpf.frequency.setTargetAtTime(20, t, tau);
      this.colorHpf.Q.setTargetAtTime(Math.SQRT1_2, t, tau);
    } else {
      const norm = Math.max(0, Math.min(1, (pos - (0.5 + deadband)) / (0.5 - deadband)));
      const qCurve = Math.pow(Math.sin(norm * Math.PI), 0.85);
      const q = 0.78 + 1.55 * qCurve;
      const hpHz = normalizedToLogHz(norm, 24, 13500);
      this.colorHpf.frequency.setTargetAtTime(hpHz, t, tau);
      this.colorHpf.Q.setTargetAtTime(q, t, tau);
      this.colorLpf.frequency.setTargetAtTime(20000, t, tau);
      this.colorLpf.Q.setTargetAtTime(Math.SQRT1_2, t, tau);
    }
  }

  public setStems(stems: DeckStemsState, atTime?: number): void {
    const t = atTime ?? this.ctx.currentTime;
    const anySolo = STEM_NAMES.some((s) => stems[s].solo);
    const isFlat =
      !anySolo &&
      STEM_NAMES.every((s) => !stems[s].muted && Math.abs(stems[s].gain - 1.0) < 0.02);

    if (isFlat) {
      this.stemBypassGain.gain.setTargetAtTime(1.0, t, 0.016);
      this.stemSumGain.gain.setTargetAtTime(0.0, t, 0.016);
      return;
    }

    this.ensureStemMatrixConnected();
    this.stemBypassGain.gain.setTargetAtTime(0.0, t, 0.016);
    this.stemSumGain.gain.setTargetAtTime(0.98, t, 0.016);
    for (const s of STEM_NAMES) {
      const st = stems[s];
      const audible = anySolo ? st.solo : !st.muted;
      this.stemBandGains[s].gain.setTargetAtTime(audible ? st.gain : 0, t, 0.016);
    }
  }

  public setChannelFader(volume01: number, atTime?: number): void {
    const clamped = Math.max(0, Math.min(1, volume01));
    this.currentChannelFader = clamped;
    this.channelFader.gain.setTargetAtTime(clamped, atTime ?? this.ctx.currentTime, 0.012);
  }

  public setCrossfaderGain(gainLinear: number, atTime?: number): void {
    const clamped = Math.max(0, Math.min(1, gainLinear));
    this.currentCrossfaderGain = clamped;
    this.crossfadeGain.gain.setTargetAtTime(clamped, atTime ?? this.ctx.currentTime, 0.01);
  }

  public setDelaySend(amount01: number, atTime?: number): void {
    const clamped = Math.max(0, Math.min(0.68, amount01));
    if (Math.abs(this.lastDelaySend - clamped) < 0.001) return;
    this.lastDelaySend = clamped;
    this.delaySend.gain.setTargetAtTime(clamped, atTime ?? this.ctx.currentTime, 0.025);
  }

  public setReverbSend(amount01: number, atTime?: number): void {
    const clamped = Math.max(0, Math.min(0.68, amount01));
    if (Math.abs(this.lastReverbSend - clamped) < 0.001) return;
    this.lastReverbSend = clamped;
    this.reverbSend.gain.setTargetAtTime(clamped, atTime ?? this.ctx.currentTime, 0.03);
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

  public dispose(): void {
    this.stopSourceWithDeclick();
    this.stopScratch();
    this.buffer = null;
    this.revScratchBuf = null;
    this.isPlaying = false;
    try {
      this.input.disconnect();
      this.trimGain.disconnect();
      this.isoLowGain.disconnect();
      this.isoMidGain.disconnect();
      this.isoHighGain.disconnect();
      this.isoSum.disconnect();
      this.stemBypassGain.disconnect();
      this.stemSumGain.disconnect();
      this.stemPostMerge.disconnect();
      for (const f of this.stemFilterNodes) f.disconnect();
      this.colorLpf.disconnect();
      this.colorHpf.disconnect();
      this.delaySend.disconnect();
      this.reverbSend.disconnect();
      this.channelFader.disconnect();
      this.crossfadeGain.disconnect();
      this.scratchAuditionGain.disconnect();
      this.analyser.disconnect();
    } catch {
      // ignore
    }
  }
}
