/**
 * ARTSS DJ CREATOR — Unified 3-Band Cascading True LR4 Isolator Node (Step 4 of 15)
 *
 * Layer 1 (Audio & Logic Core) — strictly 0 imports from `/ui/`, `/platform/`, `@capacitor/*`,
 * and strictly 0 direct `.value =` mutations on live `AudioParam` instances.
 *
 * Exact 13-Node Cascading Topology per Deck (zero extra wrapper GainNodes):
 *   LOW  (4 nodes): lpLow1(LP2@f1) -> lpLow2(LP2@f1) -> apLow(AP2@f2) -> lowGain
 *   TRUNK (2 nodes): hpTrunk1(HP2@f1) -> hpTrunk2(HP2@f1)
 *   MID  (3 nodes): hpTrunk2 -> lpMid1(LP2@f2) -> lpMid2(LP2@f2) -> midGain
 *   HIGH (3 nodes): hpTrunk2 -> hpHigh1(HP2@f2) -> hpHigh2(HP2@f2) -> highGain
 *   SUM  (1 node):  lowGain + midGain + highGain -> outputNode (GainNode 1.0)
 *   Total = 4 + 2 + 3 + 3 + 1 = 13 AudioNodes.
 *
 * Filter Backends:
 * - Primary (`'iir'`): 9 separate 2nd-order `IIRFilterNode` cascades (NEVER collapsed to 4th order)
 *   with pre-validated BIBO stability in both Float64 and Float32.
 * - Fallback (`'biquad_fallback'`): 9 `BiquadFilterNode` instances strictly calibrated with
 *   `BUTTERWORTH_Q_DB = -3.010299956639812 dB` for lowpass/highpass and `BUTTERWORTH_Q_LINEAR`
 *   (`Math.SQRT1_2`) for allpass. NEVER pass linear `0.7071` or `0` to LP/HP BiquadFilterNode.Q!
 */

import { ARCHITECTURE_LIMITS, type EqBand, type EqMode } from '../../contracts';
import {
  DEFAULT_COSINE_RAMP_SEC,
  DEFAULT_SMOOTH_KNOB_TAU_SEC,
  scheduleCosineRamp,
  scheduleSmoothKnob,
  type AudioParamLike,
} from './ClickFreeParam';
import {
  BUTTERWORTH_Q_DB,
  BUTTERWORTH_Q_LINEAR,
  assertBiboStable,
  computeAllPass2,
  computeButterworth2HP,
  computeButterworth2LP,
  computeEqKnobGain,
  quantizeBiquadToFloat32,
  type BiquadCoefficients,
} from './Lr4Coefficients';

export type Lr4FilterBackend = 'iir' | 'biquad_fallback';

export interface AudioNodeLike {
  connect(destination: AudioNodeLike): AudioNodeLike | void;
  disconnect(): void;
}

export interface GainNodeLike extends AudioNodeLike {
  readonly gain: AudioParamLike;
}

export interface BiquadFilterNodeLike extends AudioNodeLike {
  type: BiquadFilterType;
  readonly frequency: AudioParamLike;
  readonly Q: AudioParamLike;
}

export interface Lr4AudioContextLike {
  readonly sampleRate: number;
  readonly currentTime: number;
  createGain(): GainNodeLike;
  createBiquadFilter(): BiquadFilterNodeLike;
  createIIRFilter?(feedforward: readonly number[], feedback: readonly number[]): AudioNodeLike;
}

export interface Lr4IsolatorOptions {
  readonly lowMidHz?: number;
  readonly midHighHz?: number;
  readonly initialMode?: EqMode;
  readonly preferBiquadFallback?: boolean;
  readonly killRampSec?: number;
  readonly knobTauSec?: number;
}

export interface Lr4IsolatorState {
  readonly mode: EqMode;
  readonly lowMidHz: number;
  readonly midHighHz: number;
  readonly backend: Lr4FilterBackend;
  readonly nodeCount: number;
  readonly knobs: Readonly<Record<EqBand, number>>;
  readonly kills: Readonly<Record<EqBand, boolean>>;
  readonly linearGains: Readonly<Record<EqBand, number>>;
}

const BANDS: readonly EqBand[] = ['low', 'mid', 'high'];

function initParamAtTime(param: AudioParamLike, value: number, now: number): void {
  const safeVal = Number.isFinite(value) ? value : 0;
  const safeTime = Number.isFinite(now) ? Math.max(0, now) : 0;
  param.setValueAtTime(safeVal, safeTime);
}

export class Lr4IsolatorNode {
  private readonly ctx: Lr4AudioContextLike;
  private readonly lowMidHz: number;
  private readonly midHighHz: number;
  private readonly backend: Lr4FilterBackend;
  private readonly killRampSec: number;
  private readonly knobTauSec: number;

  private readonly lpLow1: AudioNodeLike;
  private readonly lpLow2: AudioNodeLike;
  private readonly apLow: AudioNodeLike;
  private readonly hpTrunk1: AudioNodeLike;
  private readonly hpTrunk2: AudioNodeLike;
  private readonly lpMid1: AudioNodeLike;
  private readonly lpMid2: AudioNodeLike;
  private readonly hpHigh1: AudioNodeLike;
  private readonly hpHigh2: AudioNodeLike;

  private readonly bandGains: Record<EqBand, GainNodeLike>;
  private readonly outputNode: GainNodeLike;
  private readonly allNodes: AudioNodeLike[];

  private mode: EqMode;
  private readonly knobs: Record<EqBand, number> = { low: 0, mid: 0, high: 0 };
  private readonly kills: Record<EqBand, boolean> = { low: false, mid: false, high: false };
  private readonly linearGains: Record<EqBand, number> = { low: 1, mid: 1, high: 1 };
  private disposed = false;

  constructor(ctx: Lr4AudioContextLike, options?: Lr4IsolatorOptions) {
    this.ctx = ctx;
    this.lowMidHz = options?.lowMidHz ?? ARCHITECTURE_LIMITS.LR4_CROSSOVER_HZ.lowMid;
    this.midHighHz = options?.midHighHz ?? ARCHITECTURE_LIMITS.LR4_CROSSOVER_HZ.midHigh;
    if (this.lowMidHz <= 0 || this.midHighHz <= this.lowMidHz || this.midHighHz >= ctx.sampleRate * 0.5) {
      throw new RangeError(
        `Invalid LR4 crossover frequencies: lowMidHz=${this.lowMidHz}, midHighHz=${this.midHighHz}, fs=${ctx.sampleRate}`
      );
    }

    this.mode = options?.initialMode ?? 'isolator';
    this.killRampSec = Math.max(0.008, Math.min(0.012, options?.killRampSec ?? DEFAULT_COSINE_RAMP_SEC));
    this.knobTauSec = Math.max(0.001, options?.knobTauSec ?? DEFAULT_SMOOTH_KNOB_TAU_SEC);

    const canUseIir =
      !options?.preferBiquadFallback && typeof ctx.createIIRFilter === 'function';
    this.backend = canUseIir ? 'iir' : 'biquad_fallback';

    const fs = ctx.sampleRate;
    const now = Number.isFinite(ctx.currentTime) ? Math.max(0, ctx.currentTime) : 0;

    const makeIirSection = (sec: BiquadCoefficients): AudioNodeLike => {
      // Strictly validate both Float64 and Float32-quantized poles before constructing IIRFilterNode
      assertBiboStable(sec.a);
      assertBiboStable(quantizeBiquadToFloat32(sec).a);
      if (typeof ctx.createIIRFilter !== 'function') {
        throw new Error('createIIRFilter is unavailable');
      }
      return ctx.createIIRFilter(sec.b, sec.a);
    };

    const makeBiquadSection = (
      type: 'lowpass' | 'highpass' | 'allpass',
      fc: number
    ): BiquadFilterNodeLike => {
      const filter = ctx.createBiquadFilter();
      filter.type = type;
      initParamAtTime(filter.frequency, fc, now);
      // INVARIANT: Web Audio LP/HP interpret Q in dB -> NEVER pass linear 0.7071 or 0!
      // LP/HP MUST receive BUTTERWORTH_Q_DB (-3.010299956639812 dB); All-Pass receives linear Math.SQRT1_2.
      const calibratedQ = type === 'allpass' ? BUTTERWORTH_Q_LINEAR : BUTTERWORTH_Q_DB;
      initParamAtTime(filter.Q, calibratedQ, now);
      return filter;
    };

    const makeGainNode = (initialGain: number): GainNodeLike => {
      const g = ctx.createGain();
      initParamAtTime(g.gain, initialGain, now);
      return g;
    };

    if (this.backend === 'iir') {
      const lp1 = computeButterworth2LP(this.lowMidHz, fs);
      const hp1 = computeButterworth2HP(this.lowMidHz, fs);
      const ap2 = computeAllPass2(this.midHighHz, fs, BUTTERWORTH_Q_LINEAR);
      const lp2 = computeButterworth2LP(this.midHighHz, fs);
      const hp2 = computeButterworth2HP(this.midHighHz, fs);

      // Strictly 2nd-order cascades (NEVER collapsed to 4th order for Float32 numerical stability)
      this.lpLow1 = makeIirSection(lp1);
      this.lpLow2 = makeIirSection(lp1);
      this.apLow = makeIirSection(ap2);

      this.hpTrunk1 = makeIirSection(hp1);
      this.hpTrunk2 = makeIirSection(hp1);

      this.lpMid1 = makeIirSection(lp2);
      this.lpMid2 = makeIirSection(lp2);

      this.hpHigh1 = makeIirSection(hp2);
      this.hpHigh2 = makeIirSection(hp2);
    } else {
      this.lpLow1 = makeBiquadSection('lowpass', this.lowMidHz);
      this.lpLow2 = makeBiquadSection('lowpass', this.lowMidHz);
      this.apLow = makeBiquadSection('allpass', this.midHighHz);

      this.hpTrunk1 = makeBiquadSection('highpass', this.lowMidHz);
      this.hpTrunk2 = makeBiquadSection('highpass', this.lowMidHz);

      this.lpMid1 = makeBiquadSection('lowpass', this.midHighHz);
      this.lpMid2 = makeBiquadSection('lowpass', this.midHighHz);

      this.hpHigh1 = makeBiquadSection('highpass', this.midHighHz);
      this.hpHigh2 = makeBiquadSection('highpass', this.midHighHz);
    }

    const lowGain = makeGainNode(1.0);
    const midGain = makeGainNode(1.0);
    const highGain = makeGainNode(1.0);
    this.bandGains = { low: lowGain, mid: midGain, high: highGain };
    this.outputNode = makeGainNode(1.0);

    // Wire exact 13-node cascading topology
    // LOW (4 nodes): lpLow1 -> lpLow2 -> apLow -> lowGain -> outputNode
    this.lpLow1.connect(this.lpLow2);
    this.lpLow2.connect(this.apLow);
    this.apLow.connect(lowGain);
    lowGain.connect(this.outputNode);

    // Shared HP trunk (2 nodes): hpTrunk1 -> hpTrunk2 -> splits into MID and HIGH
    this.hpTrunk1.connect(this.hpTrunk2);

    // MID (3 nodes): hpTrunk2 -> lpMid1 -> lpMid2 -> midGain -> outputNode
    this.hpTrunk2.connect(this.lpMid1);
    this.lpMid1.connect(this.lpMid2);
    this.lpMid2.connect(midGain);
    midGain.connect(this.outputNode);

    // HIGH (3 nodes): hpTrunk2 -> hpHigh1 -> hpHigh2 -> highGain -> outputNode
    this.hpTrunk2.connect(this.hpHigh1);
    this.hpHigh1.connect(this.hpHigh2);
    this.hpHigh2.connect(highGain);
    highGain.connect(this.outputNode);

    this.allNodes = [
      this.lpLow1,
      this.lpLow2,
      this.apLow,
      lowGain,
      this.hpTrunk1,
      this.hpTrunk2,
      this.lpMid1,
      this.lpMid2,
      midGain,
      this.hpHigh1,
      this.hpHigh2,
      highGain,
      this.outputNode,
    ];
  }

  private resolveTime(now?: number): number {
    if (typeof now === 'number' && Number.isFinite(now)) {
      return Math.max(0, now);
    }
    return Number.isFinite(this.ctx.currentTime) ? Math.max(0, this.ctx.currentTime) : 0;
  }

  /**
   * Connects an upstream audio source directly to `lpLow1` and `hpTrunk1`
   * with zero intermediate GainNode wrappers (maintaining strictly 13 nodes per deck).
   */
  public connectInputFrom(upstream: AudioNodeLike): void {
    if (this.disposed) return;
    upstream.connect(this.lpLow1);
    upstream.connect(this.hpTrunk1);
  }

  public getOutputNode(): GainNodeLike {
    return this.outputNode;
  }

  public getNodeCount(): number {
    return this.allNodes.length;
  }

  public getFilterBackend(): Lr4FilterBackend {
    return this.backend;
  }

  public setMode(mode: EqMode, now?: number): void {
    if (this.disposed || this.mode === mode) return;
    this.mode = mode;
    const t = this.resolveTime(now);

    for (let i = 0; i < BANDS.length; i++) {
      const band = BANDS[i];
      if (!band || this.kills[band]) continue;
      const target = computeEqKnobGain(this.knobs[band], this.mode);
      this.linearGains[band] = target;
      scheduleSmoothKnob(this.bandGains[band].gain, target, t, this.knobTauSec);
    }
  }

  public setBandKnob(band: EqBand, knob: number, now?: number): void {
    if (this.disposed) return;
    const clamped = Number.isFinite(knob) ? Math.max(-1, Math.min(1, knob)) : 0;
    this.knobs[band] = clamped;
    if (this.kills[band]) {
      return;
    }

    const t = this.resolveTime(now);
    const target = computeEqKnobGain(clamped, this.mode);
    this.linearGains[band] = target;
    scheduleSmoothKnob(this.bandGains[band].gain, target, t, this.knobTauSec);
  }

  public setKill(band: EqBand, killed: boolean, now?: number): void {
    if (this.disposed) return;
    const nextKilled = Boolean(killed);
    const t = this.resolveTime(now);
    const prevLinear = this.linearGains[band];
    this.kills[band] = nextKilled;

    const target = nextKilled ? 0.0 : computeEqKnobGain(this.knobs[band], this.mode);
    this.linearGains[band] = target;
    scheduleCosineRamp(this.bandGains[band].gain, target, t, this.killRampSec, prevLinear);
  }

  public resetAll(now?: number): void {
    if (this.disposed) return;
    const t = this.resolveTime(now);

    for (let i = 0; i < BANDS.length; i++) {
      const band = BANDS[i];
      if (!band) continue;
      const prevLinear = this.linearGains[band];
      this.knobs[band] = 0;
      this.kills[band] = false;
      this.linearGains[band] = 1.0;
      scheduleCosineRamp(this.bandGains[band].gain, 1.0, t, this.killRampSec, prevLinear);
    }
  }

  public getState(): Lr4IsolatorState {
    return {
      mode: this.mode,
      lowMidHz: this.lowMidHz,
      midHighHz: this.midHighHz,
      backend: this.backend,
      nodeCount: this.allNodes.length,
      knobs: { ...this.knobs },
      kills: { ...this.kills },
      linearGains: { ...this.linearGains },
    };
  }

  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    for (let i = 0; i < this.allNodes.length; i++) {
      const node = this.allNodes[i];
      if (!node) continue;
      try {
        node.disconnect();
      } catch {
        // ignore already-disconnected nodes
      }
    }
    this.allNodes.length = 0;
  }
}
