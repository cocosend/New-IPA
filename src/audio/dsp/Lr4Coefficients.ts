/**
 * ARTSS DJ CREATOR — Pure Float64 / Float32 LR4 Crossover & Pioneer EQ Curve Mathematics (Step 4 of 15)
 *
 * Layer 1 (Audio & Logic Core) — 100% pure DSP math, 0 DOM, 0 Web Audio runtime dependencies.
 *
 * Implements:
 * - Normalized (a0 = 1) RBJ 2nd-order Butterworth LP / HP & 2nd-order All-Pass coefficients.
 * - W3C Web Audio `BiquadFilterNode` Q-in-dB transfer model (proving why passing linear `0.7071`
 *   creates a +7.44 dB resonant spike while `BUTTERWORTH_Q_DB = -3.0103 dB` is exact).
 * - Float32 coefficient quantization (`Math.fround`) + BIBO pole-radius stability assertion (`|p| < 1`).
 * - Exact complex frequency response evaluator `H(e^{j*w})` for single sections & cascades.
 * - Authentic Pioneer DJM `'isolator'` vs `'eq'` knob gain mapping curves.
 */

import { ARCHITECTURE_LIMITS, type EqMode } from '../../contracts';

export interface BiquadCoefficients {
  readonly b: readonly [number, number, number];
  readonly a: readonly [number, number, number];
}

export interface ComplexResponse {
  readonly re: number;
  readonly im: number;
  readonly mag: number;
  readonly magDb: number;
  readonly phaseRad: number;
}

/** Linear 2nd-order Butterworth Q (`1 / sqrt(2) = 0.7071067811865476`) — valid for IIR & Web Audio All-Pass ONLY. */
export const BUTTERWORTH_Q_LINEAR = Math.SQRT1_2;

/** Web Audio `BiquadFilterNode` Q in decibels for 2nd-order Butterworth LP/HP (`20 * log10(1/sqrt(2)) = -3.0103 dB`). */
export const BUTTERWORTH_Q_DB = ARCHITECTURE_LIMITS.BUTTERWORTH_Q_DB;

const MIN_LINEAR_MAG = 1e-12;

function validateCutoffAndRate(fc: number, fs: number): void {
  if (!Number.isFinite(fs) || fs <= 0) {
    throw new RangeError(`Invalid sample rate fs: ${fs}`);
  }
  if (!Number.isFinite(fc) || fc <= 0 || fc >= fs * 0.5) {
    throw new RangeError(`Cutoff frequency fc (${fc} Hz) must lie strictly within (0, fs/2 = ${fs * 0.5} Hz)`);
  }
}

/**
 * Computes normalized (`a[0] = 1`) 2nd-order Butterworth low-pass biquad coefficients in Float64.
 */
export function computeButterworth2LP(fc: number, fs: number): BiquadCoefficients {
  validateCutoffAndRate(fc, fs);
  const w0 = (2 * Math.PI * fc) / fs;
  const cosW0 = Math.cos(w0);
  const sinW0 = Math.sin(w0);
  const alpha = sinW0 / (2 * BUTTERWORTH_Q_LINEAR);
  const a0 = 1 + alpha;

  return {
    b: [((1 - cosW0) * 0.5) / a0, (1 - cosW0) / a0, ((1 - cosW0) * 0.5) / a0],
    a: [1, (-2 * cosW0) / a0, (1 - alpha) / a0],
  };
}

/**
 * Computes normalized (`a[0] = 1`) 2nd-order Butterworth high-pass biquad coefficients in Float64.
 */
export function computeButterworth2HP(fc: number, fs: number): BiquadCoefficients {
  validateCutoffAndRate(fc, fs);
  const w0 = (2 * Math.PI * fc) / fs;
  const cosW0 = Math.cos(w0);
  const sinW0 = Math.sin(w0);
  const alpha = sinW0 / (2 * BUTTERWORTH_Q_LINEAR);
  const a0 = 1 + alpha;

  return {
    b: [((1 + cosW0) * 0.5) / a0, -(1 + cosW0) / a0, ((1 + cosW0) * 0.5) / a0],
    a: [1, (-2 * cosW0) / a0, (1 - alpha) / a0],
  };
}

/**
 * Computes normalized (`a[0] = 1`) 2nd-order All-Pass phase-alignment biquad coefficients at `fc`
 * (aligned to the Mid/High crossover `f2` on the Low band so `Low + Mid + High` sums flat).
 */
export function computeAllPass2(
  fc: number,
  fs: number,
  qLinear = BUTTERWORTH_Q_LINEAR
): BiquadCoefficients {
  validateCutoffAndRate(fc, fs);
  if (!Number.isFinite(qLinear) || qLinear <= 0) {
    throw new RangeError(`Invalid All-Pass linear Q: ${qLinear}`);
  }
  const w0 = (2 * Math.PI * fc) / fs;
  const cosW0 = Math.cos(w0);
  const sinW0 = Math.sin(w0);
  const alpha = sinW0 / (2 * qLinear);
  const a0 = 1 + alpha;

  return {
    b: [(1 - alpha) / a0, (-2 * cosW0) / a0, (1 + alpha) / a0],
    a: [1, (-2 * cosW0) / a0, (1 - alpha) / a0],
  };
}

/**
 * Exact W3C Web Audio API `BiquadFilterNode` lowpass model where `Q` is interpreted in dB:
 * `alpha = sin(w0) / (2 * 10^(qDb / 20))`.
 */
export function computeBiquadLowpassWithQDb(
  fc: number,
  qDb: number,
  fs: number
): BiquadCoefficients {
  validateCutoffAndRate(fc, fs);
  if (!Number.isFinite(qDb)) {
    throw new RangeError(`Invalid qDb: ${qDb}`);
  }
  const w0 = (2 * Math.PI * fc) / fs;
  const cosW0 = Math.cos(w0);
  const sinW0 = Math.sin(w0);
  const qLin = Math.pow(10, qDb / 20);
  const alpha = sinW0 / (2 * qLin);
  const a0 = 1 + alpha;

  return {
    b: [((1 - cosW0) * 0.5) / a0, (1 - cosW0) / a0, ((1 - cosW0) * 0.5) / a0],
    a: [1, (-2 * cosW0) / a0, (1 - alpha) / a0],
  };
}

/**
 * Exact W3C Web Audio API `BiquadFilterNode` highpass model where `Q` is interpreted in dB:
 * `alpha = sin(w0) / (2 * 10^(qDb / 20))`.
 */
export function computeBiquadHighpassWithQDb(
  fc: number,
  qDb: number,
  fs: number
): BiquadCoefficients {
  validateCutoffAndRate(fc, fs);
  if (!Number.isFinite(qDb)) {
    throw new RangeError(`Invalid qDb: ${qDb}`);
  }
  const w0 = (2 * Math.PI * fc) / fs;
  const cosW0 = Math.cos(w0);
  const sinW0 = Math.sin(w0);
  const qLin = Math.pow(10, qDb / 20);
  const alpha = sinW0 / (2 * qLin);
  const a0 = 1 + alpha;

  return {
    b: [((1 + cosW0) * 0.5) / a0, -(1 + cosW0) / a0, ((1 + cosW0) * 0.5) / a0],
    a: [1, (-2 * cosW0) / a0, (1 - alpha) / a0],
  };
}

/**
 * Quantizes biquad coefficients to IEEE 754 Float32 (`Math.fround`) to mirror
 * Web Audio `IIRFilterNode` internal single-precision storage.
 */
export function quantizeBiquadToFloat32(sec: BiquadCoefficients): BiquadCoefficients {
  return {
    b: [Math.fround(sec.b[0]), Math.fround(sec.b[1]), Math.fround(sec.b[2])],
    a: [Math.fround(sec.a[0]), Math.fround(sec.a[1]), Math.fround(sec.a[2])],
  };
}

/**
 * Computes the maximum pole radius of denominator `a[0]*z^2 + a[1]*z + a[2] = 0`.
 */
export function computeMaxPoleRadius(a: readonly [number, number, number]): number {
  const [a0, a1, a2] = a;
  if (!Number.isFinite(a0) || !Number.isFinite(a1) || !Number.isFinite(a2) || a0 === 0) {
    return Number.POSITIVE_INFINITY;
  }
  const p = a1 / a0;
  const q = a2 / a0;
  const disc = p * p - 4 * q;

  if (disc < 0) {
    // Complex-conjugate pole pair: |z|^2 = (-p/2)^2 + (sqrt(4q - p^2)/2)^2 = q
    return q >= 0 ? Math.sqrt(q) : Number.POSITIVE_INFINITY;
  }

  const sqrtDisc = Math.sqrt(disc);
  const r1 = Math.abs((-p + sqrtDisc) * 0.5);
  const r2 = Math.abs((-p - sqrtDisc) * 0.5);
  return Math.max(r1, r2);
}

/**
 * Asserts strict BIBO stability for a 2nd-order IIR denominator `a[0]*z^2 + a[1]*z + a[2] = 0`
 * (every pole strictly inside the unit circle: `|p| < 1.0`).
 */
export function assertBiboStable(a: readonly [number, number, number]): void {
  const maxRadius = computeMaxPoleRadius(a);
  if (!Number.isFinite(maxRadius) || maxRadius >= 1.0) {
    throw new Error(
      `Unstable IIR biquad denominator [${a[0]}, ${a[1]}, ${a[2]}]: max pole radius = ${maxRadius} >= 1.0`
    );
  }
}

/**
 * Evaluates exact complex frequency response `H(e^{j*w})` of a biquad section at `freqHz`.
 */
export function evaluateBiquadComplexResponse(
  sec: BiquadCoefficients,
  freqHz: number,
  fs: number
): ComplexResponse {
  const w = (2 * Math.PI * freqHz) / fs;
  const cos1 = Math.cos(w);
  const sin1 = Math.sin(w);
  const cos2 = Math.cos(2 * w);
  const sin2 = Math.sin(2 * w);

  const numRe = sec.b[0] + sec.b[1] * cos1 + sec.b[2] * cos2;
  const numIm = -sec.b[1] * sin1 - sec.b[2] * sin2;

  const denRe = sec.a[0] + sec.a[1] * cos1 + sec.a[2] * cos2;
  const denIm = -sec.a[1] * sin1 - sec.a[2] * sin2;
  const denMagSq = Math.max(1e-30, denRe * denRe + denIm * denIm);

  const re = (numRe * denRe + numIm * denIm) / denMagSq;
  const im = (numIm * denRe - numRe * denIm) / denMagSq;
  const mag = Math.hypot(re, im);

  return {
    re,
    im,
    mag,
    magDb: 20 * Math.log10(Math.max(MIN_LINEAR_MAG, mag)),
    phaseRad: Math.atan2(im, re),
  };
}

/**
 * Evaluates the cascaded complex product `H_total(e^{j*w}) = prod_k H_k(e^{j*w})`.
 */
export function evaluateCascadeComplexResponse(
  sections: readonly BiquadCoefficients[],
  freqHz: number,
  fs: number
): ComplexResponse {
  let re = 1;
  let im = 0;

  for (let i = 0; i < sections.length; i++) {
    const sec = sections[i];
    if (!sec) continue;
    const h = evaluateBiquadComplexResponse(sec, freqHz, fs);
    const nextRe = re * h.re - im * h.im;
    const nextIm = re * h.im + im * h.re;
    re = nextRe;
    im = nextIm;
  }

  const mag = Math.hypot(re, im);
  return {
    re,
    im,
    mag,
    magDb: 20 * Math.log10(Math.max(MIN_LINEAR_MAG, mag)),
    phaseRad: Math.atan2(im, re),
  };
}

/**
 * Authentic Pioneer DJM EQ vs Isolator knob transfer curves:
 * - `knob` in `[-1, +1]`: `0` = 12 o'clock (`1.0`), `+1` = `+6 dB` (`~1.9953`).
 * - `'eq'` mode (`knob < 0`): steeper attenuation in first half of knob travel (`-0.35`),
 *   settling smoothly onto a `-26 dB` floor (`~0.05012`) at `-1.0`.
 * - `'isolator'` mode (`knob < 0`): gentler initial curve accelerating cleanly to strict
 *   total kill `0.0` (`-inf dB`) for `knob <= -0.99`.
 */
export function computeEqKnobGain(knob: number, mode: EqMode): number {
  const safeKnob = Number.isFinite(knob) ? Math.max(-1, Math.min(1, knob)) : 0;

  if (safeKnob >= 0) {
    return Math.pow(10, (safeKnob * 6) / 20);
  }

  const t = -safeKnob; // (0, 1]
  if (mode === 'eq') {
    const cutDb = -26 * (1 - Math.pow(1 - t, 1.8));
    return Math.pow(10, cutDb / 20);
  }

  // Isolator mode: gentler top half, true total kill (0.0) at bottom end
  if (t >= 0.99) {
    return 0;
  }
  return Math.pow(1 - t, 1.65);
}
