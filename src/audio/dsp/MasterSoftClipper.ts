/**
 * ARTSS DJ CREATOR — Zero-Latency Master Bus WaveShaper Soft-Clipper (Step 7 of 15)
 *
 * Layer 1 (Audio & Logic Core) — strictly 0 imports from `/ui/`, `/platform/`, `@capacitor/*`,
 * strictly 0 direct `.value =` mutations on live `AudioParam` instances,
 * strictly 0 lookahead latency (pure 2-node WaveShaper path: 0 ms group delay in `'none'` mode).
 *
 * Core Persistent Topology (strictly 2 AudioNodes):
 *   DualDeckEngine + PhraseSamplerBus
 *     -> masterVolumePreGain (GainNode: masterVolume * 0.5 = -6 dB summing headroom)
 *     -> waveShaper (WaveShaperNode: odd 4097-point transfer curve, 0 DC offset,
 *                    exact unity below knee 0.80, smooth tanh ceiling 0.9800 up to +6 dBFS)
 *     -> AudioContext.destination
 *
 * Lazy VU / Clip Meter (0 idle FFT/Analyser cost when hidden):
 *   Optional AnalyserNode (fftSize = 256) attached strictly on demand via `attachMeterTap()`,
 *   read with zero heap allocations via `getFloatTimeDomainData(scratch)`.
 */

import { ARCHITECTURE_LIMITS } from '../../contracts';
import {
  DEFAULT_SMOOTH_KNOB_TAU_SEC,
  scheduleSmoothKnob,
  type AudioParamLike,
} from './ClickFreeParam';
import type { AudioNodeLike, GainNodeLike } from './Lr4IsolatorNode';

export type MasterOversampleMode = 'none' | '2x';

export interface WaveShaperNodeLike extends AudioNodeLike {
  curve: Float32Array<ArrayBuffer> | null;
  oversample: OverSampleType;
}

export interface AnalyserNodeLike extends AudioNodeLike {
  fftSize: number;
  smoothingTimeConstant: number;
  getFloatTimeDomainData(array: Float32Array<ArrayBuffer>): void;
}

export interface MasterSoftClipperContextLike {
  readonly currentTime: number;
  createGain(): GainNodeLike;
  createWaveShaper(): WaveShaperNodeLike;
  createAnalyser?(): AnalyserNodeLike;
}

export interface MasterSoftClipperOptions {
  readonly curveLength?: number;
  readonly knee?: number;
  readonly ceiling?: number;
  readonly initialVolume?: number;
  readonly initialOversample?: MasterOversampleMode;
}

export interface MasterNodeCountAudit {
  readonly core: number;
  readonly meter: number;
  readonly total: number;
}

export interface MasterMeterSnapshot {
  readonly peakLinear: number;
  readonly peakDb: number;
  readonly rmsLinear: number;
  readonly rmsDb: number;
  readonly isSoftClipping: boolean;
  readonly isCeilingActive: boolean;
}

export const DEFAULT_SOFT_CLIPPER_CURVE_LENGTH = 4097;
export const MASTER_PRE_GAIN: number = ARCHITECTURE_LIMITS.MASTER_PRE_GAIN; // 0.5 (-6 dB)
export const MASTER_MIN_VOLUME = 0.0;
export const MASTER_MAX_VOLUME = 1.5;

const METER_FFT_SIZE = 256;
const METER_SMOOTHING = 0.75;
const MIN_METER_LINEAR = 1e-6;
const METER_FLOOR_DB = -120;

function clamp(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  if (value < min) return min;
  if (value > max) return max;
  return value;
}

function initParamAtTime(param: AudioParamLike, value: number, now: number): void {
  const safeVal = Number.isFinite(value) ? value : 0;
  const safeTime = Number.isFinite(now) ? Math.max(0, now) : 0;
  param.setValueAtTime(safeVal, safeTime);
}

/**
 * Generates an odd-length soft-clipping transfer table for Web Audio `WaveShaperNode`
 * paired with a `0.5` (-6 dB) input pre-gain:
 *
 * - Strictly odd `length >= 3` so center index `(length - 1) / 2` maps `0.0 -> +0.0` (0 DC offset).
 * - Maps table domain `u in [-1, +1]` to bus signal `xBus = u * 2.0 in [-2.0, +2.0]` (+6 dBFS headroom).
 * - Linear unity (`y = xBus`, 0.0000% THD) for `|xBus| <= knee`.
 * - C1-smooth hyperbolic tangent ceiling (`y = sign(x) * (knee + headroom * tanh((|x| - knee) / headroom))`)
 *   for `|xBus| > knee`, strictly bounded below `ceiling` (0.9800) even at +6 dBFS overload.
 */
export function generateSoftClipperCurve(
  length = DEFAULT_SOFT_CLIPPER_CURVE_LENGTH,
  knee: number = ARCHITECTURE_LIMITS.SOFT_CLIP_KNEE,
  ceiling: number = ARCHITECTURE_LIMITS.SOFT_CLIP_CEILING
): Float32Array<ArrayBuffer> {
  if (!Number.isInteger(length) || length < 3 || length % 2 !== 1) {
    throw new RangeError(
      `Soft-clipper curve length must be an odd integer >= 3 (received ${length})`
    );
  }
  if (
    !Number.isFinite(knee) ||
    !Number.isFinite(ceiling) ||
    knee <= 0 ||
    knee >= ceiling ||
    ceiling > 1.0
  ) {
    throw new RangeError(
      `Soft-clipper parameters must satisfy 0 < knee (${knee}) < ceiling (${ceiling}) <= 1.0`
    );
  }

  const curve = new Float32Array(new ArrayBuffer(length * 4));
  const lastIndex = length - 1;
  const mid = lastIndex / 2;
  const headroom = ceiling - knee;

  for (let i = 0; i < length; i++) {
    const u = (2 * i) / lastIndex - 1;
    const xBus = u * 2.0;
    const absX = Math.abs(xBus);

    if (absX <= knee) {
      curve[i] = xBus;
    } else {
      const shaped = knee + headroom * Math.tanh((absX - knee) / headroom);
      curve[i] = xBus < 0 ? -shaped : shaped;
    }
  }

  // Guarantee exact +0.0 at midpoint (zero DC offset, never -0.0)
  curve[mid] = 0.0;
  return curve;
}

/**
 * Pure reference evaluator mirroring Web Audio `WaveShaperNode` linear interpolation
 * preceded by `MASTER_PRE_GAIN = 0.5`. Used for headless DFT THD & peak verification.
 */
export function evaluateSoftClipperSample(xBus: number, curve: Float32Array): number {
  const n = curve.length;
  if (n < 2 || !Number.isFinite(xBus)) return 0;

  const u = clamp(xBus * MASTER_PRE_GAIN, -1, 1);
  const pos = (u + 1) * 0.5 * (n - 1);
  const idx0 = Math.floor(pos);
  const idx1 = Math.min(n - 1, idx0 + 1);
  const frac = pos - idx0;
  const y0 = curve[idx0] ?? 0;
  const y1 = curve[idx1] ?? 0;
  return y0 * (1 - frac) + y1 * frac;
}

interface DisconnectableAudioNode extends AudioNodeLike {
  disconnect(destination?: AudioNodeLike): void;
}

export class MasterSoftClipper {
  private readonly ctx: MasterSoftClipperContextLike;
  private readonly knee: number;
  private readonly ceiling: number;

  // Strictly 2 persistent core nodes
  private readonly masterVolumePreGain: GainNodeLike;
  private readonly waveShaper: WaveShaperNodeLike;

  private masterVolume: number;
  private oversampleMode: MasterOversampleMode;

  // Lazy VU / Clip meter (zero idle cost until attachMeterTap)
  private meterNode: AnalyserNodeLike | null = null;
  private meterScratch: Float32Array<ArrayBuffer> | null = null;
  private readonly meterSnapshot = {
    peakLinear: 0,
    peakDb: METER_FLOOR_DB,
    rmsLinear: 0,
    rmsDb: METER_FLOOR_DB,
    isSoftClipping: false,
    isCeilingActive: false,
  };

  private disposed = false;

  constructor(ctx: MasterSoftClipperContextLike, options?: MasterSoftClipperOptions) {
    this.ctx = ctx;
    this.knee = options?.knee ?? ARCHITECTURE_LIMITS.SOFT_CLIP_KNEE;
    this.ceiling = options?.ceiling ?? ARCHITECTURE_LIMITS.SOFT_CLIP_CEILING;
    const curveLength = options?.curveLength ?? DEFAULT_SOFT_CLIPPER_CURVE_LENGTH;
    const curve = generateSoftClipperCurve(curveLength, this.knee, this.ceiling);

    this.masterVolume = clamp(options?.initialVolume ?? 1.0, MASTER_MIN_VOLUME, MASTER_MAX_VOLUME);
    this.oversampleMode = options?.initialOversample ?? 'none';

    const now = this.resolveTime();

    this.masterVolumePreGain = ctx.createGain();
    initParamAtTime(this.masterVolumePreGain.gain, this.masterVolume * MASTER_PRE_GAIN, now);

    this.waveShaper = ctx.createWaveShaper();
    // Assign curve strictly ONCE in constructor (never mutate .curve afterwards in WebKit)
    this.waveShaper.curve = curve;
    this.waveShaper.oversample = this.oversampleMode;

    this.masterVolumePreGain.connect(this.waveShaper);
  }

  private resolveTime(atCtxTime?: number): number {
    if (typeof atCtxTime === 'number' && Number.isFinite(atCtxTime)) {
      return Math.max(0, atCtxTime);
    }
    return Number.isFinite(this.ctx.currentTime) ? Math.max(0, this.ctx.currentTime) : 0;
  }

  public getInputNode(): AudioNodeLike {
    return this.masterVolumePreGain;
  }

  public connectOutputTo(destination: AudioNodeLike): void {
    if (this.disposed) return;
    this.waveShaper.connect(destination);
  }

  public setMasterVolume(volume: number, atCtxTime?: number): void {
    if (this.disposed) return;
    this.masterVolume = clamp(volume, MASTER_MIN_VOLUME, MASTER_MAX_VOLUME);
    const t = this.resolveTime(atCtxTime);
    scheduleSmoothKnob(
      this.masterVolumePreGain.gain,
      this.masterVolume * MASTER_PRE_GAIN,
      t,
      DEFAULT_SMOOTH_KNOB_TAU_SEC
    );
  }

  public getMasterVolume(): number {
    return this.masterVolume;
  }

  public setOversample(mode: MasterOversampleMode): void {
    if (this.disposed || this.oversampleMode === mode) return;
    this.oversampleMode = mode;
    // Update oversample mode ONLY — never reassign waveShaper.curve
    this.waveShaper.oversample = mode;
  }

  public getOversample(): MasterOversampleMode {
    return this.oversampleMode;
  }

  public getNodeCount(): MasterNodeCountAudit {
    const core = this.disposed ? 0 : 2;
    const meter = this.meterNode ? 1 : 0;
    return {
      core,
      meter,
      total: core + meter,
    };
  }

  /**
   * Lazily allocates and connects the VU / Clip AnalyserNode only when a meter UI is visible.
   */
  public attachMeterTap(): boolean {
    if (this.disposed) return false;
    if (this.meterNode) return true;
    if (typeof this.ctx.createAnalyser !== 'function') return false;

    const analyser = this.ctx.createAnalyser();
    analyser.fftSize = METER_FFT_SIZE;
    analyser.smoothingTimeConstant = METER_SMOOTHING;

    this.meterScratch = new Float32Array(new ArrayBuffer(METER_FFT_SIZE * 4));
    this.masterVolumePreGain.connect(analyser);
    this.meterNode = analyser;
    return true;
  }

  /**
   * Reads bus peak & RMS in zero-allocation hot path using `getFloatTimeDomainData(scratch)`
   * (rescaled by `2.0` to undo the `-6 dB` pre-attenuation). Returns silent snapshot when detached.
   */
  public readMeterSnapshot(): Readonly<MasterMeterSnapshot> {
    const snap = this.meterSnapshot;
    if (this.disposed || !this.meterNode || !this.meterScratch) {
      snap.peakLinear = 0;
      snap.peakDb = METER_FLOOR_DB;
      snap.rmsLinear = 0;
      snap.rmsDb = METER_FLOOR_DB;
      snap.isSoftClipping = false;
      snap.isCeilingActive = false;
      return snap;
    }

    const buf = this.meterScratch;
    this.meterNode.getFloatTimeDomainData(buf);

    let peak = 0;
    let sumSq = 0;
    const len = buf.length;
    const invPreGain = 1 / MASTER_PRE_GAIN; // 2.0

    for (let i = 0; i < len; i++) {
      const sample = (buf[i] ?? 0) * invPreGain;
      const absSample = sample < 0 ? -sample : sample;
      if (absSample > peak) peak = absSample;
      sumSq += sample * sample;
    }

    const rms = len > 0 ? Math.sqrt(sumSq / len) : 0;

    snap.peakLinear = peak;
    snap.peakDb = peak > MIN_METER_LINEAR ? 20 * Math.log10(peak) : METER_FLOOR_DB;
    snap.rmsLinear = rms;
    snap.rmsDb = rms > MIN_METER_LINEAR ? 20 * Math.log10(rms) : METER_FLOOR_DB;
    snap.isSoftClipping = peak > this.knee;
    snap.isCeilingActive = peak > 1.0;
    return snap;
  }

  /**
   * Disconnects and releases the lazy VU meter AnalyserNode so hidden views incur 0 DSP/FFT cost.
   */
  public detachMeterTap(): void {
    const analyser = this.meterNode;
    if (!analyser) return;
    this.meterNode = null;
    this.meterScratch = null;

    try {
      (this.masterVolumePreGain as DisconnectableAudioNode).disconnect(analyser);
    } catch {
      // ignore selective disconnect failure
    }
    try {
      analyser.disconnect();
    } catch {
      // ignore disconnect failure
    }
    if (!this.disposed) {
      // Ensure core link remains intact even on minimal mock AudioNodes whose disconnect() clears all edges
      try {
        this.masterVolumePreGain.connect(this.waveShaper);
      } catch {
        // ignore already-connected no-op
      }
    }
  }

  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.detachMeterTap();
    try {
      this.masterVolumePreGain.disconnect();
    } catch {
      // ignore disconnect error
    }
    try {
      this.waveShaper.disconnect();
    } catch {
      // ignore disconnect error
    }
  }
}
