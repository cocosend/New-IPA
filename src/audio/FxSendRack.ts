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

export class FxSendRack {
  public readonly masterInput: GainNode;
  public readonly gateOutput: GainNode;
  public readonly dubDelayInput: GainNode;
  public readonly reverbWashInput: GainNode;

  private readonly ctx: AudioContext;
  private readonly masterBusTarget: AudioNode;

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

    // Master dry path through lookahead-scheduled gate node
    this.masterInput = ctx.createGain();
    this.masterInput.gain.value = 1.0;

    this.gateOutput = ctx.createGain();
    this.gateOutput.gain.value = 1.0;

    this.masterInput.connect(this.gateOutput);
    this.gateOutput.connect(masterBusTarget);

    // 1. Tempo-Synced Dub Delay Send/Return Bus
    this.dubDelayInput = ctx.createGain();
    this.dubDelayInput.gain.value = 1.0;

    this.echoMasterSend = ctx.createGain();
    this.echoMasterSend.gain.value = 0;

    this.echoDelay = ctx.createDelay(2.0);
    this.echoDelay.delayTime.value = calculateDelaySeconds(124, '3/16');

    this.echoFeedback = ctx.createGain();
    this.echoFeedback.gain.value = 0.44;

    this.echoFilter = ctx.createBiquadFilter();
    this.echoFilter.type = 'bandpass';
    this.echoFilter.frequency.value = 1650;
    this.echoFilter.Q.value = 0.65;

    this.echoReturn = ctx.createGain();
    this.echoReturn.gain.value = 0.92;

    this.gateOutput.connect(this.echoMasterSend).connect(this.dubDelayInput);
    this.dubDelayInput.connect(this.echoDelay);
    this.echoDelay.connect(this.echoFilter).connect(this.echoFeedback).connect(this.echoDelay);
    this.echoFilter.connect(this.echoReturn).connect(masterBusTarget);

    // 2. Warm Air-Damped Reverb Wash Send/Return Bus (convolver connected lazily)
    this.reverbWashInput = ctx.createGain();
    this.reverbWashInput.gain.value = 1.0;

    this.reverbMasterSend = ctx.createGain();
    this.reverbMasterSend.gain.value = 0;

    this.reverbConvolver = ctx.createConvolver();
    this.reverbConvolver.buffer = createSyntheticReverbImpulse(ctx, 1.85, 2.55);

    this.reverbDamp = ctx.createBiquadFilter();
    this.reverbDamp.type = 'lowpass';
    this.reverbDamp.frequency.value = 7600;
    this.reverbDamp.Q.value = 0.65;

    this.reverbReturn = ctx.createGain();
    this.reverbReturn.gain.value = 0.85;

    this.gateOutput.connect(this.reverbMasterSend).connect(this.reverbWashInput);

    // 3. Flanger (lazy connected & started on first demand)
    this.flangerDelay = ctx.createDelay(0.05);
    this.flangerDelay.delayTime.value = 0.005;
    this.flangerFeedback = ctx.createGain();
    this.flangerFeedback.gain.value = 0.56;
    this.flangerLfo = ctx.createOscillator();
    this.flangerLfo.frequency.value = 0.52;
    this.flangerDepth = ctx.createGain();
    this.flangerDepth.gain.value = 0.003;
    this.flangerLfo.connect(this.flangerDepth).connect(this.flangerDelay.delayTime);
    this.flangerWet = ctx.createGain();
    this.flangerWet.gain.value = 0;

    // 4. 4-Stage Allpass Phaser (lazy connected & started on first demand)
    for (let i = 0; i < 4; i++) {
      const ap = ctx.createBiquadFilter();
      ap.type = 'allpass';
      ap.frequency.value = 540 + i * 420;
      ap.Q.value = 1.6;
      this.phaserFilters.push(ap);
    }
    this.phaserLfo = ctx.createOscillator();
    this.phaserLfo.frequency.value = 0.65;
    this.phaserDepth = ctx.createGain();
    this.phaserDepth.gain.value = 520;
    for (let i = 0; i < this.phaserFilters.length; i++) {
      this.phaserLfo.connect(this.phaserDepth).connect(this.phaserFilters[i].frequency);
    }
    this.phaserWet = ctx.createGain();
    this.phaserWet.gain.value = 0;

    // 5. Bitcrusher (lazy connected)
    this.crushShaper = ctx.createWaveShaper();
    const curve = new Float32Array(256);
    for (let i = 0; i < 256; i++) {
      const x = (i * 2) / 256 - 1;
      curve[i] = Math.round(x * 7) / 7;
    }
    this.crushShaper.curve = curve;
    this.crushTone = ctx.createBiquadFilter();
    this.crushTone.type = 'lowpass';
    this.crushTone.frequency.value = 6400;
    this.crushTone.Q.value = 1.1;
    this.crushWet = ctx.createGain();
    this.crushWet.gain.value = 0;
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
    const t = atTime ?? this.ctx.currentTime;
    const delaySec = calculateDelaySeconds(bpm, division);
    this.echoDelay.delayTime.setTargetAtTime(delaySec, t, 0.025);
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
    const t = Math.max(this.ctx.currentTime, atTime ?? this.ctx.currentTime);
    const beatSec = 60 / Math.max(60, Math.min(200, bpm));
    const delaySec = Math.max(0.08, Math.min(1.8, beatSec * beatFraction));
    const safeFb = Math.max(0.15, Math.min(0.76, feedback));
    const safeHz = Math.max(450, Math.min(5200, filterHz));

    this.echoDelay.delayTime.setTargetAtTime(delaySec, t, 0.02);
    this.echoFeedback.gain.setTargetAtTime(safeFb, t, 0.025);
    this.echoFilter.frequency.setTargetAtTime(safeHz, t, 0.03);
  }

  public applyPerformanceFx(
    active: ActiveFxName,
    intensity: number,
    modY: number,
    masterBpm: number
  ): void {
    const t = this.ctx.currentTime;
    const wet = Math.max(0, Math.min(1, intensity));
    const y = Math.max(0, Math.min(1, modY));

    // Zero all inactive sends cleanly
    this.echoMasterSend.gain.setTargetAtTime(active === 'echo' ? wet * 0.72 : 0, t, 0.025);
    this.reverbMasterSend.gain.setTargetAtTime(active === 'riser' ? wet * 0.72 : 0, t, 0.03);
    this.flangerWet.gain.setTargetAtTime(active === 'flanger' ? wet * 0.68 : 0, t, 0.025);
    this.phaserWet.gain.setTargetAtTime(active === 'phaser' ? wet * 0.72 : 0, t, 0.025);
    this.crushWet.gain.setTargetAtTime(active === 'crush' ? wet * 0.56 : 0, t, 0.025);

    if (active === 'echo') {
      const div = y > 0.66 ? '1/8' : y > 0.33 ? '3/16' : '1/4';
      this.echoDelay.delayTime.setTargetAtTime(calculateDelaySeconds(masterBpm, div), t, 0.025);
      this.echoFeedback.gain.setTargetAtTime(0.32 + wet * 0.44, t, 0.025);
    } else {
      this.echoFeedback.gain.setTargetAtTime(0.44, t, 0.04);
    }

    if (active === 'riser') {
      this.ensureReverbConnected();
      this.reverbDamp.frequency.setTargetAtTime(3200 + y * 9200, t, 0.03);
    } else if (active === 'flanger') {
      this.ensureFlangerConnected();
      this.flangerLfo.frequency.setTargetAtTime(0.18 + y * 2.4, t, 0.03);
      this.flangerDepth.gain.setTargetAtTime(0.0014 + wet * 0.0038, t, 0.03);
    } else if (active === 'phaser') {
      this.ensurePhaserConnected();
      this.phaserLfo.frequency.setTargetAtTime(0.25 + y * 2.8, t, 0.03);
      this.phaserDepth.gain.setTargetAtTime(320 + wet * 920, t, 0.03);
    } else if (active === 'crush') {
      this.ensureCrushConnected();
      const toneHz = Math.round(1600 * Math.pow(7.2, y));
      this.crushTone.frequency.setTargetAtTime(toneHz, t, 0.025);
    }

    if (active !== 'gate') {
      this.nextGateEdgeTime = -1;
      this.gateOutput.gain.cancelScheduledValues(t);
      this.gateOutput.gain.setTargetAtTime(1.0, t, 0.018);
    }
  }

  /**
   * Lookahead-scheduled Trance Gate: schedules exact AudioParam ramps on AudioContext.currentTime
   * inside [audioNow, horizonEnd]. Zero rAF/setInterval jitter!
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
        this.gateOutput.gain.setTargetAtTime(1.0, audioNow, 0.015);
      }
      return;
    }

    const subdiv = modY > 0.6 ? 8 : 4;
    const stepPeriodSec = 60 / Math.max(60, bpm) / subdiv;
    const duty = Math.max(0.15, Math.min(0.85, 0.25 + (1 - intensity) * 0.45));
    const highDur = stepPeriodSec * duty;
    const lowDur = stepPeriodSec * (1 - duty);
    const rampSec = 0.004;

    if (this.nextGateEdgeTime < audioNow - stepPeriodSec) {
      this.nextGateEdgeTime = audioNow;
      this.gateStepHigh = true;
    }

    while (this.nextGateEdgeTime <= horizonEnd) {
      const t = Math.max(audioNow, this.nextGateEdgeTime);
      const targetVal = this.gateStepHigh ? 1.0 : 0.08;
      this.gateOutput.gain.setTargetAtTime(targetVal, t, rampSec);
      this.nextGateEdgeTime += this.gateStepHigh ? highDur : lowDur;
      this.gateStepHigh = !this.gateStepHigh;
    }
  }

  public dispose(): void {
    try {
      if (this.flangerStarted) this.flangerLfo.stop();
      if (this.phaserStarted) this.phaserLfo.stop();
    } catch {
      // ignore
    }
    try {
      this.masterInput.disconnect();
      this.gateOutput.disconnect();
      this.dubDelayInput.disconnect();
      this.reverbWashInput.disconnect();
      this.echoDelay.disconnect();
      this.echoFeedback.disconnect();
      this.echoFilter.disconnect();
      this.echoReturn.disconnect();
      this.reverbConvolver.disconnect();
      this.reverbDamp.disconnect();
      this.reverbReturn.disconnect();
      this.flangerDelay.disconnect();
      this.flangerFeedback.disconnect();
      this.flangerWet.disconnect();
      this.phaserWet.disconnect();
      this.crushShaper.disconnect();
      this.crushTone.disconnect();
      this.crushWet.disconnect();
    } catch {
      // ignore
    }
  }
}
