/**
 * ARTSS DJ CREATOR — Layer 1 Master Send FX Rack V2 (Zero DOM/UI)
 *
 * Pro Club Send/Return Architecture:
 * - Tempo-Synced Stereo Ping-Pong Tape Dub Delay:
 *     * Input 250 Hz Butterworth HPF + subtle warm tape saturation WaveShaper
 *     * Cross-coupled L <-> R stereo ping-pong delay loop with dedicated
 *       250 Hz HPF + 4.5 kHz LPF INSIDE the feedback loop so echoes dissolve smoothly
 *       in stereo space and NEVER muddy the incoming track's sub-bass.
 * - HPF-Cleaned & Sidechain-Ducked Reverb Wash:
 *     * Pre/Post 280 Hz / 240 Hz Butterworth HPF cleanup + 6.8 kHz air damping
 *     * Smooth anti-click sidechain ducking (`reverbDuckGain`) driven by incoming kick transients
 *       so outgoing wash tails breathe cleanly around the new kick attack.
 * - Master Insert Gate (scheduled via AudioContext.currentTime lookahead — never rAF!)
 * - Lazy-connected Performance FX sends (Flanger, Phaser, Bitcrusher).
 */

import type { ActiveFxName } from '../types';
import { calculateDelaySeconds, createSyntheticReverbImpulse } from './beatwaveSynth';
import { disconnectNodesSafe, initParamSafe, rampParamTarget } from './dsp/audioParamRamp';
import { WEBAUDIO_BUTTERWORTH_Q_DB } from './dsp/lr4IsolatorDsp';

const TAPE_DELAY_HPF_HZ = 250;
const TAPE_DELAY_LPF_DEFAULT_HZ = 4500;
const REVERB_PRE_HPF_HZ = 280;
const REVERB_POST_HPF_HZ = 240;

function buildTapeWarmthCurve(samples = 1024): Float32Array<ArrayBuffer> {
  const curve = new Float32Array(new ArrayBuffer(samples * 4));
  for (let i = 0; i < samples; i++) {
    const x = (i * 2) / (samples - 1) - 1;
    // Gentle analog tape head saturation (linear at low level, warm soft rounding at peaks)
    curve[i] = Math.tanh(x * 1.35) / Math.tanh(1.35);
  }
  return curve;
}

export class FxSendRack {
  public readonly masterInput: GainNode;
  public readonly gateOutput: GainNode;
  public readonly dubDelayInput: GainNode;
  public readonly reverbWashInput: GainNode;

  private readonly ctx: AudioContext;
  private readonly masterBusTarget: AudioNode;
  private readonly ownedNodes: AudioNode[] = [];

  // Tempo-Synced Stereo Ping-Pong Tape Dub Delay
  private readonly echoInputHpf: BiquadFilterNode;
  private readonly echoTapeSat: WaveShaperNode;
  private readonly echoDelayL: DelayNode;
  private readonly echoDelayR: DelayNode;
  private readonly echoFbHpfL: BiquadFilterNode;
  private readonly echoFbLpfL: BiquadFilterNode;
  private readonly echoFbGainL: GainNode;
  private readonly echoFbHpfR: BiquadFilterNode;
  private readonly echoFbLpfR: BiquadFilterNode;
  private readonly echoFbGainR: GainNode;
  private readonly echoMasterSend: GainNode;
  private readonly echoReturn: GainNode;

  // HPF-Cleaned & Sidechain-Ducked Reverb Wash
  private readonly reverbPreHpf: BiquadFilterNode;
  private readonly reverbConvolver: ConvolverNode;
  private readonly reverbDamp: BiquadFilterNode;
  private readonly reverbPostHpf: BiquadFilterNode;
  private readonly reverbDuckGain: GainNode;
  private readonly reverbMasterSend: GainNode;
  private readonly reverbReturn: GainNode;
  private reverbConnected = false;
  private lastReverbDuckGain = 1.0;

  // Flanger (lazy connected)
  private readonly flangerDelay: DelayNode;
  private readonly flangerFeedback: GainNode;
  private readonly flangerLfo: OscillatorNode;
  private readonly flangerDepth: GainNode;
  private readonly flangerWet: GainNode;
  private flangerStarted = false;
  private flangerConnected = false;

  // Phaser (lazy connected)
  private readonly phaserFilters: BiquadFilterNode[] = [];
  private readonly phaserLfo: OscillatorNode;
  private readonly phaserDepth: GainNode;
  private readonly phaserWet: GainNode;
  private phaserStarted = false;
  private phaserConnected = false;

  // Bitcrusher (lazy connected)
  private readonly crushShaper: WaveShaperNode;
  private readonly crushTone: BiquadFilterNode;
  private readonly crushWet: GainNode;
  private crushConnected = false;

  // Lookahead Trance Gate clock state
  private nextGateEdgeTime = -1;
  private gateStepHigh = true;

  public getContext(): AudioContext {
    return this.ctx;
  }

  constructor(ctx: AudioContext, masterBusTarget: AudioNode) {
    this.ctx = ctx;
    this.masterBusTarget = masterBusTarget;
    const now = ctx.currentTime;

    const track = <T extends AudioNode>(n: T): T => {
      this.ownedNodes.push(n);
      return n;
    };

    const makeGain = (initialGain: number): GainNode => {
      const g = track(ctx.createGain());
      initParamSafe(g.gain, initialGain, now);
      return g;
    };

    const makeBiquad = (
      type: BiquadFilterType,
      freq: number,
      q = WEBAUDIO_BUTTERWORTH_Q_DB
    ): BiquadFilterNode => {
      const f = track(ctx.createBiquadFilter());
      f.type = type;
      initParamSafe(f.frequency, freq, now);
      initParamSafe(f.Q, q, now);
      return f;
    };

    // Master dry path through lookahead-scheduled gate node
    this.masterInput = makeGain(1.0);
    this.gateOutput = makeGain(1.0);
    this.masterInput.connect(this.gateOutput);
    this.gateOutput.connect(masterBusTarget);

    // 1. Tempo-Synced Stereo Ping-Pong Tape Dub Delay (250 Hz HPF + 4.5 kHz LPF inside feedback loop)
    this.dubDelayInput = makeGain(1.0);
    this.echoMasterSend = makeGain(0);

    this.echoInputHpf = makeBiquad('highpass', TAPE_DELAY_HPF_HZ, WEBAUDIO_BUTTERWORTH_Q_DB);
    this.echoTapeSat = track(ctx.createWaveShaper());
    this.echoTapeSat.curve = buildTapeWarmthCurve(1024);
    this.echoTapeSat.oversample = '2x';

    const initDelaySec = calculateDelaySeconds(124, '3/16');
    this.echoDelayL = track(ctx.createDelay(2.0));
    initParamSafe(this.echoDelayL.delayTime, initDelaySec, now);

    this.echoDelayR = track(ctx.createDelay(2.0));
    // Subtle 0.8% stereo offset creates lush analog ping-pong width
    initParamSafe(this.echoDelayR.delayTime, Math.min(1.95, initDelaySec * 1.008), now);

    // Left feedback branch: 250 Hz HPF -> 4.5 kHz LPF -> Feedback Gain -> Right Delay
    this.echoFbHpfL = makeBiquad('highpass', TAPE_DELAY_HPF_HZ, WEBAUDIO_BUTTERWORTH_Q_DB);
    this.echoFbLpfL = makeBiquad('lowpass', TAPE_DELAY_LPF_DEFAULT_HZ, WEBAUDIO_BUTTERWORTH_Q_DB);
    this.echoFbGainL = makeGain(0.46);

    // Right feedback branch: 250 Hz HPF -> 4.5 kHz LPF -> Feedback Gain -> Left Delay
    this.echoFbHpfR = makeBiquad('highpass', TAPE_DELAY_HPF_HZ, WEBAUDIO_BUTTERWORTH_Q_DB);
    this.echoFbLpfR = makeBiquad('lowpass', TAPE_DELAY_LPF_DEFAULT_HZ, WEBAUDIO_BUTTERWORTH_Q_DB);
    this.echoFbGainR = makeGain(0.46);

    this.echoReturn = makeGain(0.9);

    // Wire Ping-Pong Tape Dub Delay graph
    this.gateOutput.connect(this.echoMasterSend).connect(this.dubDelayInput);
    this.dubDelayInput.connect(this.echoInputHpf).connect(this.echoTapeSat).connect(this.echoDelayL);

    // Cross-coupled filtered feedback loop (L -> R -> L)
    this.echoDelayL.connect(this.echoFbHpfL).connect(this.echoFbLpfL);
    this.echoFbLpfL.connect(this.echoFbGainL).connect(this.echoDelayR);

    this.echoDelayR.connect(this.echoFbHpfR).connect(this.echoFbLpfR);
    this.echoFbLpfR.connect(this.echoFbGainR).connect(this.echoDelayL);

    // Stereo ping-pong pan to wet return (with graceful ChannelMerger fallback)
    if (typeof ctx.createStereoPanner === 'function') {
      const panL = track(ctx.createStereoPanner());
      const panR = track(ctx.createStereoPanner());
      initParamSafe(panL.pan, -0.74, now);
      initParamSafe(panR.pan, 0.74, now);
      this.echoFbLpfL.connect(panL).connect(this.echoReturn);
      this.echoFbLpfR.connect(panR).connect(this.echoReturn);
    } else {
      const merger = track(ctx.createChannelMerger(2));
      this.echoFbLpfL.connect(merger, 0, 0);
      this.echoFbLpfR.connect(merger, 0, 1);
      merger.connect(this.echoReturn);
    }
    this.echoReturn.connect(masterBusTarget);

    // 2. HPF-Cleaned & Sidechain-Ducked Reverb Wash Send/Return Bus (convolver connected lazily)
    this.reverbWashInput = makeGain(1.0);
    this.reverbMasterSend = makeGain(0);

    this.reverbPreHpf = makeBiquad('highpass', REVERB_PRE_HPF_HZ, WEBAUDIO_BUTTERWORTH_Q_DB);
    this.reverbConvolver = track(ctx.createConvolver());
    this.reverbConvolver.buffer = createSyntheticReverbImpulse(ctx, 1.85, 2.55);

    this.reverbDamp = makeBiquad('lowpass', 6800, WEBAUDIO_BUTTERWORTH_Q_DB);
    this.reverbPostHpf = makeBiquad('highpass', REVERB_POST_HPF_HZ, WEBAUDIO_BUTTERWORTH_Q_DB);
    this.reverbDuckGain = makeGain(1.0);
    this.reverbReturn = makeGain(0.84);

    this.gateOutput.connect(this.reverbMasterSend).connect(this.reverbWashInput);

    // 3. Flanger (lazy connected & started on first demand)
    this.flangerDelay = track(ctx.createDelay(0.05));
    initParamSafe(this.flangerDelay.delayTime, 0.005, now);
    this.flangerFeedback = makeGain(0.56);
    this.flangerLfo = track(ctx.createOscillator());
    initParamSafe(this.flangerLfo.frequency, 0.52, now);
    this.flangerDepth = makeGain(0.003);
    this.flangerLfo.connect(this.flangerDepth).connect(this.flangerDelay.delayTime);
    this.flangerWet = makeGain(0);

    // 4. 4-Stage Allpass Phaser (lazy connected & started on first demand)
    for (let i = 0; i < 4; i++) {
      const ap = track(ctx.createBiquadFilter());
      ap.type = 'allpass';
      initParamSafe(ap.frequency, 540 + i * 420, now);
      initParamSafe(ap.Q, 1.6, now);
      this.phaserFilters.push(ap);
    }
    this.phaserLfo = track(ctx.createOscillator());
    initParamSafe(this.phaserLfo.frequency, 0.65, now);
    this.phaserDepth = makeGain(520);
    for (let i = 0; i < this.phaserFilters.length; i++) {
      this.phaserLfo.connect(this.phaserDepth).connect(this.phaserFilters[i].frequency);
    }
    this.phaserWet = makeGain(0);

    // 5. Bitcrusher (lazy connected)
    this.crushShaper = track(ctx.createWaveShaper());
    const curve = new Float32Array(256);
    for (let i = 0; i < 256; i++) {
      const x = (i * 2) / 256 - 1;
      curve[i] = Math.round(x * 7) / 7;
    }
    this.crushShaper.curve = curve;
    this.crushTone = makeBiquad('lowpass', 6400, WEBAUDIO_BUTTERWORTH_Q_DB);
    this.crushWet = makeGain(0);
  }

  public ensureReverbConnected(): void {
    if (this.reverbConnected) return;
    this.reverbWashInput
      .connect(this.reverbPreHpf)
      .connect(this.reverbConvolver)
      .connect(this.reverbDamp)
      .connect(this.reverbPostHpf)
      .connect(this.reverbDuckGain)
      .connect(this.reverbReturn)
      .connect(this.masterBusTarget);
    this.reverbConnected = true;
  }

  private ensureFlangerConnected(): void {
    if (!this.flangerStarted) {
      this.flangerLfo.start();
      this.flangerStarted = true;
    }
    if (this.flangerConnected) return;
    this.gateOutput.connect(this.flangerDelay);
    this.flangerDelay.connect(this.flangerFeedback).connect(this.flangerDelay);
    this.flangerDelay.connect(this.flangerWet).connect(this.masterBusTarget);
    this.flangerConnected = true;
  }

  private ensurePhaserConnected(): void {
    if (!this.phaserStarted) {
      this.phaserLfo.start();
      this.phaserStarted = true;
    }
    if (this.phaserConnected) return;
    this.gateOutput.connect(this.phaserFilters[0]);
    for (let i = 0; i < this.phaserFilters.length - 1; i++) {
      this.phaserFilters[i].connect(this.phaserFilters[i + 1]);
    }
    this.phaserFilters[this.phaserFilters.length - 1]
      .connect(this.phaserWet)
      .connect(this.masterBusTarget);
    this.phaserConnected = true;
  }

  private ensureCrushConnected(): void {
    if (this.crushConnected) return;
    this.gateOutput
      .connect(this.crushShaper)
      .connect(this.crushTone)
      .connect(this.crushWet)
      .connect(this.masterBusTarget);
    this.crushConnected = true;
  }

  public setTempoSyncedDelay(bpm: number, division: string, atTime?: number): void {
    const now = this.ctx.currentTime;
    const delaySec = Math.max(0.06, Math.min(1.85, calculateDelaySeconds(bpm, division)));
    rampParamTarget(this.echoDelayL.delayTime, delaySec, now, atTime, 0.025);
    rampParamTarget(this.echoDelayR.delayTime, Math.min(1.95, delaySec * 1.008), now, atTime, 0.025);
  }

  /**
   * Configures tempo-synced Stereo Ping-Pong Tape Dub Delay (3/4 beat or 1/2 beat).
   * Preserves 250 Hz HPF + smooth tape LPF (up to 4.5 kHz) inside both feedback branches.
   */
  public setDubDelayProfile(
    bpm: number,
    beatFraction: 0.75 | 0.5,
    feedback: number,
    filterHz: number,
    atTime?: number
  ): void {
    const now = this.ctx.currentTime;
    const beatSec = 60 / Math.max(60, Math.min(200, bpm));
    const delaySec = Math.max(0.08, Math.min(1.8, beatSec * beatFraction));
    const safeFb = Math.max(0.15, Math.min(0.74, feedback));
    const safeLpHz = Math.max(1400, Math.min(4800, filterHz < 2200 ? 4500 : filterHz));

    rampParamTarget(this.echoDelayL.delayTime, delaySec, now, atTime, 0.025);
    rampParamTarget(this.echoDelayR.delayTime, Math.min(1.95, delaySec * 1.008), now, atTime, 0.025);
    rampParamTarget(this.echoFbGainL.gain, safeFb, now, atTime, 0.025);
    rampParamTarget(this.echoFbGainR.gain, safeFb, now, atTime, 0.025);
    rampParamTarget(this.echoFbHpfL.frequency, TAPE_DELAY_HPF_HZ, now, atTime, 0.03);
    rampParamTarget(this.echoFbHpfR.frequency, TAPE_DELAY_HPF_HZ, now, atTime, 0.03);
    rampParamTarget(this.echoFbLpfL.frequency, safeLpHz, now, atTime, 0.03);
    rampParamTarget(this.echoFbLpfR.frequency, safeLpHz, now, atTime, 0.03);
  }

  /**
   * Subtle kick-synchronized sidechain ducking on the Reverb Wash return (`1.0` -> `0.56`, -5 dB max)
   * so outgoing reverb tails breathe around the incoming track's kick attack without smearing punch.
   */
  public updateReverbDucking(kickStrength01: number, atTime?: number): void {
    if (!this.reverbConnected) return;
    const k = Math.max(0, Math.min(1, Number.isFinite(kickStrength01) ? kickStrength01 : 0));
    const targetGain = 1.0 - k * 0.44;
    if (Math.abs(targetGain - this.lastReverbDuckGain) < 0.008) return;
    const now = this.ctx.currentTime;
    const tau = targetGain < this.lastReverbDuckGain ? 0.01 : 0.045;
    this.lastReverbDuckGain = targetGain;
    rampParamTarget(this.reverbDuckGain.gain, targetGain, now, atTime, tau);
  }

  /**
   * Smoothly settles dub delay feedback/tone and reverb ducker back to nominal defaults.
   */
  public resetTransitionSends(atTime?: number): void {
    const now = this.ctx.currentTime;
    rampParamTarget(this.echoFbGainL.gain, 0.46, now, atTime, 0.03);
    rampParamTarget(this.echoFbGainR.gain, 0.46, now, atTime, 0.03);
    rampParamTarget(this.echoFbHpfL.frequency, TAPE_DELAY_HPF_HZ, now, atTime, 0.03);
    rampParamTarget(this.echoFbHpfR.frequency, TAPE_DELAY_HPF_HZ, now, atTime, 0.03);
    rampParamTarget(this.echoFbLpfL.frequency, TAPE_DELAY_LPF_DEFAULT_HZ, now, atTime, 0.03);
    rampParamTarget(this.echoFbLpfR.frequency, TAPE_DELAY_LPF_DEFAULT_HZ, now, atTime, 0.03);
    if (this.lastReverbDuckGain < 0.995) {
      this.lastReverbDuckGain = 1.0;
      rampParamTarget(this.reverbDuckGain.gain, 1.0, now, atTime, 0.04);
    }
  }

  public applyPerformanceFx(
    active: ActiveFxName,
    intensity: number,
    modY: number,
    masterBpm: number
  ): void {
    const now = this.ctx.currentTime;
    const wet = Math.max(0, Math.min(1, intensity));
    const y = Math.max(0, Math.min(1, modY));

    // Zero all inactive sends cleanly with anti-click micro-ramps
    const echoActive = active === 'echo' || active === 'slip_roll';
    const verbActive = active === 'riser' || active === 'reverb';
    rampParamTarget(this.echoMasterSend.gain, echoActive ? wet * 0.76 : 0, now, now, 0.02);
    rampParamTarget(this.reverbMasterSend.gain, verbActive ? wet * 0.74 : 0, now, now, 0.025);
    rampParamTarget(this.flangerWet.gain, active === 'flanger' ? wet * 0.68 : 0, now, now, 0.02);
    rampParamTarget(this.phaserWet.gain, active === 'phaser' ? wet * 0.72 : 0, now, now, 0.02);
    rampParamTarget(this.crushWet.gain, active === 'crush' ? wet * 0.56 : 0, now, now, 0.02);

    if (active === 'echo' || active === 'slip_roll') {
      const div = active === 'slip_roll'
        ? (y > 0.66 ? '1/16' : y > 0.33 ? '1/8' : '1/4')
        : (y > 0.66 ? '1/8' : y > 0.33 ? '3/16' : '1/4');
      const delaySec = Math.max(0.04, Math.min(1.85, calculateDelaySeconds(masterBpm, div)));
      const fb = active === 'slip_roll' ? 0.78 : (0.32 + wet * 0.48);
      rampParamTarget(this.echoDelayL.delayTime, delaySec, now, now, 0.025);
      rampParamTarget(this.echoDelayR.delayTime, Math.min(1.95, delaySec * 1.008), now, now, 0.025);
      rampParamTarget(this.echoFbGainL.gain, fb, now, now, 0.02);
      rampParamTarget(this.echoFbGainR.gain, fb, now, now, 0.02);
    } else {
      rampParamTarget(this.echoFbGainL.gain, 0.46, now, now, 0.035);
      rampParamTarget(this.echoFbGainR.gain, 0.46, now, now, 0.035);
    }

    if (active === 'riser' || active === 'reverb') {
      this.ensureReverbConnected();
      rampParamTarget(this.reverbDamp.frequency, 2800 + y * 7200, now, now, 0.025);
    } else if (active === 'flanger') {
      this.ensureFlangerConnected();
      rampParamTarget(this.flangerLfo.frequency, 0.18 + y * 2.4, now, now, 0.025);
      rampParamTarget(this.flangerDepth.gain, 0.0014 + wet * 0.0038, now, now, 0.025);
    } else if (active === 'phaser') {
      this.ensurePhaserConnected();
      rampParamTarget(this.phaserLfo.frequency, 0.25 + y * 2.8, now, now, 0.025);
      rampParamTarget(this.phaserDepth.gain, 320 + wet * 920, now, now, 0.025);
    } else if (active === 'crush') {
      this.ensureCrushConnected();
      const toneHz = Math.round(1600 * Math.pow(7.2, y));
      rampParamTarget(this.crushTone.frequency, toneHz, now, now, 0.02);
    }

    if (active !== 'gate') {
      this.nextGateEdgeTime = -1;
      this.gateOutput.gain.cancelScheduledValues(now);
      rampParamTarget(this.gateOutput.gain, 1.0, now, now, 0.015);
    }
  }

  /**
   * Lookahead-scheduled Trance Gate: schedules exact AudioParam ramps on AudioContext.currentTime
   * inside [audioNow, horizonEnd]. Zero rAF/setInterval jitter, >= 5ms anti-click edge ramps!
   */
  public scheduleGateInWindow(
    isGateActive: boolean,
    anyDeckPlaying: boolean,
    bpm: number,
    intensity: number,
    modY: number,
    audioNow: number,
    horizonEnd: number
  ): void {
    if (!isGateActive || !anyDeckPlaying) {
      if (this.nextGateEdgeTime >= 0) {
        this.nextGateEdgeTime = -1;
        this.gateOutput.gain.cancelScheduledValues(audioNow);
        rampParamTarget(this.gateOutput.gain, 1.0, audioNow, audioNow, 0.015);
      }
      return;
    }

    const subdiv = modY > 0.6 ? 8 : 4;
    const stepPeriodSec = 60 / Math.max(60, bpm) / subdiv;
    const duty = Math.max(0.15, Math.min(0.85, 0.25 + (1 - intensity) * 0.45));
    const highDur = stepPeriodSec * duty;
    const lowDur = stepPeriodSec * (1 - duty);
    const rampSec = 0.005;

    if (this.nextGateEdgeTime < audioNow - stepPeriodSec) {
      this.nextGateEdgeTime = audioNow;
      this.gateStepHigh = true;
    }

    while (this.nextGateEdgeTime <= horizonEnd) {
      const t = Math.max(audioNow, this.nextGateEdgeTime);
      const targetVal = this.gateStepHigh ? 1.0 : 0.08;
      rampParamTarget(this.gateOutput.gain, targetVal, audioNow, t, rampSec);
      this.nextGateEdgeTime += this.gateStepHigh ? highDur : lowDur;
      this.gateStepHigh = !this.gateStepHigh;
    }
  }

  public dispose(): void {
    try {
      if (this.flangerStarted) this.flangerLfo.stop();
      if (this.phaserStarted) this.phaserLfo.stop();
    } catch {
      // ignore already stopped LFOs
    }
    this.reverbConvolver.buffer = null;
    disconnectNodesSafe(this.ownedNodes);
    this.ownedNodes.length = 0;
  }
}
