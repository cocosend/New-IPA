/**
 * ARTSS DJ CREATOR — Layer 1 Master Send FX Rack (Zero DOM/UI)
 *
 * Implements:
 * - Tempo-Synced Dub Delay (accepts both per-deck pre-fader sends and master FX sends)
 * - Warm Air-Damped Reverb Wash (accepts per-deck sends and master FX sends)
 * - Master Insert Gate (scheduled via AudioContext.currentTime lookahead — never rAF!)
 * - Performance FX sends (Flanger, Phaser, Bitcrusher) with lazy activation
 *   so idle FX consume zero unnecessary mobile CPU.
 */

import type { ActiveFxName } from '../types';
import { calculateDelaySeconds, createSyntheticReverbImpulse } from './beatwaveSynth';
import { disconnectNodesSafe, initParamSafe, rampParamTarget } from './dsp/audioParamRamp';

export class FxSendRack {
  public readonly masterInput: GainNode;
  public readonly gateOutput: GainNode;
  public readonly dubDelayInput: GainNode;
  public readonly reverbWashInput: GainNode;

  private readonly ctx: AudioContext;
  private readonly masterBusTarget: AudioNode;
  private readonly ownedNodes: AudioNode[] = [];

  // Tempo-Synced Dub Delay
  private readonly echoDelay: DelayNode;
  private readonly echoFeedback: GainNode;
  private readonly echoFilter: BiquadFilterNode;
  private readonly echoMasterSend: GainNode;
  private readonly echoReturn: GainNode;

  // Warm Air-Damped Reverb Wash
  private readonly reverbConvolver: ConvolverNode;
  private readonly reverbDamp: BiquadFilterNode;
  private readonly reverbMasterSend: GainNode;
  private readonly reverbReturn: GainNode;
  private reverbConnected = false;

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

    // Master dry path through lookahead-scheduled gate node
    this.masterInput = makeGain(1.0);
    this.gateOutput = makeGain(1.0);
    this.masterInput.connect(this.gateOutput);
    this.gateOutput.connect(masterBusTarget);

    // 1. Tempo-Synced Dub Delay Send/Return Bus
    this.dubDelayInput = makeGain(1.0);
    this.echoMasterSend = makeGain(0);

    this.echoDelay = track(ctx.createDelay(2.0));
    initParamSafe(this.echoDelay.delayTime, calculateDelaySeconds(124, '3/16'), now);

    this.echoFeedback = makeGain(0.44);

    this.echoFilter = track(ctx.createBiquadFilter());
    this.echoFilter.type = 'bandpass';
    initParamSafe(this.echoFilter.frequency, 1650, now);
    initParamSafe(this.echoFilter.Q, 0.65, now);

    this.echoReturn = makeGain(0.92);

    this.gateOutput.connect(this.echoMasterSend).connect(this.dubDelayInput);
    this.dubDelayInput.connect(this.echoDelay);
    this.echoDelay.connect(this.echoFilter).connect(this.echoFeedback).connect(this.echoDelay);
    this.echoFilter.connect(this.echoReturn).connect(masterBusTarget);

    // 2. Warm Air-Damped Reverb Wash Send/Return Bus (convolver connected lazily)
    this.reverbWashInput = makeGain(1.0);
    this.reverbMasterSend = makeGain(0);

    this.reverbConvolver = track(ctx.createConvolver());
    this.reverbConvolver.buffer = createSyntheticReverbImpulse(ctx, 1.85, 2.55);

    this.reverbDamp = track(ctx.createBiquadFilter());
    this.reverbDamp.type = 'lowpass';
    initParamSafe(this.reverbDamp.frequency, 7600, now);
    initParamSafe(this.reverbDamp.Q, 0.65, now);

    this.reverbReturn = makeGain(0.85);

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
    this.crushTone = track(ctx.createBiquadFilter());
    this.crushTone.type = 'lowpass';
    initParamSafe(this.crushTone.frequency, 6400, now);
    initParamSafe(this.crushTone.Q, 1.1, now);
    this.crushWet = makeGain(0);
  }

  public ensureReverbConnected(): void {
    if (this.reverbConnected) return;
    this.reverbWashInput
      .connect(this.reverbConvolver)
      .connect(this.reverbDamp)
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
    const delaySec = calculateDelaySeconds(bpm, division);
    rampParamTarget(this.echoDelay.delayTime, delaySec, now, atTime, 0.02);
  }

  /**
   * Configures tempo-synced Dub Freeze / Echo-Out delay (3/4 beat or 1/2 beat).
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
    const safeFb = Math.max(0.15, Math.min(0.76, feedback));
    const safeHz = Math.max(450, Math.min(5200, filterHz));

    rampParamTarget(this.echoDelay.delayTime, delaySec, now, atTime, 0.02);
    rampParamTarget(this.echoFeedback.gain, safeFb, now, atTime, 0.025);
    rampParamTarget(this.echoFilter.frequency, safeHz, now, atTime, 0.03);
  }

  /**
   * Smoothly settles dub delay feedback/tone back to nominal defaults after a transition abort.
   */
  public resetTransitionSends(atTime?: number): void {
    const now = this.ctx.currentTime;
    rampParamTarget(this.echoFeedback.gain, 0.44, now, atTime, 0.03);
    rampParamTarget(this.echoFilter.frequency, 1650, now, atTime, 0.03);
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
    rampParamTarget(this.echoMasterSend.gain, active === 'echo' ? wet * 0.72 : 0, now, now, 0.02);
    rampParamTarget(this.reverbMasterSend.gain, active === 'riser' ? wet * 0.72 : 0, now, now, 0.025);
    rampParamTarget(this.flangerWet.gain, active === 'flanger' ? wet * 0.68 : 0, now, now, 0.02);
    rampParamTarget(this.phaserWet.gain, active === 'phaser' ? wet * 0.72 : 0, now, now, 0.02);
    rampParamTarget(this.crushWet.gain, active === 'crush' ? wet * 0.56 : 0, now, now, 0.02);

    if (active === 'echo') {
      const div = y > 0.66 ? '1/8' : y > 0.33 ? '3/16' : '1/4';
      rampParamTarget(this.echoDelay.delayTime, calculateDelaySeconds(masterBpm, div), now, now, 0.02);
      rampParamTarget(this.echoFeedback.gain, 0.32 + wet * 0.44, now, now, 0.02);
    } else {
      rampParamTarget(this.echoFeedback.gain, 0.44, now, now, 0.035);
    }

    if (active === 'riser') {
      this.ensureReverbConnected();
      rampParamTarget(this.reverbDamp.frequency, 3200 + y * 9200, now, now, 0.025);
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
