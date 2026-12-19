/**
 * ARTSS DJ CREATOR — Phase-Coherent 4th-Order Linkwitz-Riley (LR4, 24 dB/oct) 3-Band Isolator DSP
 *
 * W3C Web Audio API BiquadFilterNode Calibration:
 * - For `lowpass` and `highpass`, Web Audio interprets `Q` in decibels:
 *     alpha = sin(w0) / (2 * 10^(Q_dB / 20))
 *   Therefore, true 2nd-order Butterworth (Q_linear = 1 / sqrt(2) = 0.70710678) requires:
 *     WEBAUDIO_BUTTERWORTH_Q_DB = 20 * log10(Math.SQRT1_2) = -3.010299956639812 dB
 *   Passing linear +0.7071 directly to Web Audio LP/HP erroneously creates Q_lin = 1.085,
 *   producing a +7.4 dB resonant spike when summing LR4 bands!
 * - For `allpass`, Web Audio interprets `Q` linearly:
 *     alpha = sin(w0) / (2 * Q_linear)
 *   Therefore, the 2nd-order all-pass phase-alignment network at f_high = 2500 Hz requires:
 *     WEBAUDIO_ALLPASS_BUTTERWORTH_Q = Math.SQRT1_2 = 0.7071067811865476
 *
 * 3-Band Phase-Coherent LR4 Topology (250 Hz / 2500 Hz):
 *   Low  (< 250 Hz):    LP2(250, -3.01dB) -> LP2(250, -3.01dB) -> AP2(2500, 0.7071) -> gLow
 *   Mid  (250-2500 Hz): HP2(250, -3.01dB) -> HP2(250, -3.01dB) -> LP2(2500, -3.01dB) -> LP2(2500, -3.01dB) -> gMid
 *   High (> 2500 Hz):   HP2(250, -3.01dB) -> HP2(250, -3.01dB) -> HP2(2500, -3.01dB) -> HP2(2500, -3.01dB) -> gHigh
 *
 * Algebraic Identity at Unity (gLow = gMid = gHigh = 1.0):
 *   H_mid + H_high = HP4(250) * (LP4(2500) + HP4(2500)) = HP4(250) * AP2(2500)
 *   H_low + H_mid + H_high = (LP4(250) + HP4(250)) * AP2(2500) = AP2(250) * AP2(2500)
 *   => |H_sum(e^{jw})| === 1.000000 (0.000 dB flat magnitude across 20 Hz - 20 kHz, zero phase cancellation!)
 */

export const ISOLATOR_CROSSOVER_LOW_MID_HZ = 250;
export const ISOLATOR_CROSSOVER_MID_HIGH_HZ = 2500;

/** Exact Web Audio BiquadFilterNode Q parameter (in dB) for 2nd-order Butterworth LP/HP (Q_lin = 1/sqrt(2)). */
export const WEBAUDIO_BUTTERWORTH_Q_DB = 20 * Math.log10(Math.SQRT1_2); // -3.010299956639812

/** Exact Web Audio BiquadFilterNode Q parameter (linear) for 2nd-order Butterworth Allpass (Q_lin = 1/sqrt(2)). */
export const WEBAUDIO_ALLPASS_BUTTERWORTH_Q = Math.SQRT1_2; // 0.7071067811865476

export interface DigitalBiquadCoeffs {
  readonly b0: number;
  readonly b1: number;
  readonly b2: number;
  readonly a1: number;
  readonly a2: number;
}

export interface ComplexNumber {
  readonly re: number;
  readonly im: number;
}

export interface Lr4ResponsePoint {
  readonly freqHz: number;
  readonly lowMagDb: number;
  readonly midMagDb: number;
  readonly highMagDb: number;
  readonly sumMagLinear: number;
  readonly sumMagDb: number;
}

/**
 * Exact W3C Web Audio API `BiquadFilterNode` lowpass coefficient formula (Q interpreted in dB).
 */
export function makeWebAudioLowpass(
  freqHz: number,
  sampleRate: number,
  qDb = WEBAUDIO_BUTTERWORTH_Q_DB
): DigitalBiquadCoeffs {
  const w0 = (2 * Math.PI * freqHz) / sampleRate;
  const cosW = Math.cos(w0);
  const sinW = Math.sin(w0);
  const qLin = Math.pow(10, qDb / 20);
  const alpha = sinW / (2 * qLin);
  const a0 = 1 + alpha;
  return {
    b0: ((1 - cosW) * 0.5) / a0,
    b1: (1 - cosW) / a0,
    b2: ((1 - cosW) * 0.5) / a0,
    a1: (-2 * cosW) / a0,
    a2: (1 - alpha) / a0,
  };
}

/**
 * Exact W3C Web Audio API `BiquadFilterNode` highpass coefficient formula (Q interpreted in dB).
 */
export function makeWebAudioHighpass(
  freqHz: number,
  sampleRate: number,
  qDb = WEBAUDIO_BUTTERWORTH_Q_DB
): DigitalBiquadCoeffs {
  const w0 = (2 * Math.PI * freqHz) / sampleRate;
  const cosW = Math.cos(w0);
  const sinW = Math.sin(w0);
  const qLin = Math.pow(10, qDb / 20);
  const alpha = sinW / (2 * qLin);
  const a0 = 1 + alpha;
  return {
    b0: ((1 + cosW) * 0.5) / a0,
    b1: -(1 + cosW) / a0,
    b2: ((1 + cosW) * 0.5) / a0,
    a1: (-2 * cosW) / a0,
    a2: (1 - alpha) / a0,
  };
}

/**
 * Exact W3C Web Audio API `BiquadFilterNode` allpass coefficient formula (Q interpreted linearly).
 */
export function makeWebAudioAllpass(
  freqHz: number,
  sampleRate: number,
  qLinear = WEBAUDIO_ALLPASS_BUTTERWORTH_Q
): DigitalBiquadCoeffs {
  const w0 = (2 * Math.PI * freqHz) / sampleRate;
  const cosW = Math.cos(w0);
  const sinW = Math.sin(w0);
  const alpha = sinW / (2 * qLinear);
  const a0 = 1 + alpha;
  return {
    b0: (1 - alpha) / a0,
    b1: (-2 * cosW) / a0,
    b2: (1 + alpha) / a0,
    a1: (-2 * cosW) / a0,
    a2: (1 - alpha) / a0,
  };
}

function mulComplex(a: ComplexNumber, b: ComplexNumber): ComplexNumber {
  return {
    re: a.re * b.re - a.im * b.im,
    im: a.re * b.im + a.im * b.re,
  };
}

/**
 * Evaluates exact complex transfer function H(e^{j*w}) of a normalized digital biquad at `freqHz`.
 */
export function evalBiquadComplexResponse(
  c: DigitalBiquadCoeffs,
  freqHz: number,
  sampleRate: number
): ComplexNumber {
  const w = (2 * Math.PI * freqHz) / sampleRate;
  const cos1 = Math.cos(w);
  const sin1 = Math.sin(w);
  const cos2 = Math.cos(2 * w);
  const sin2 = Math.sin(2 * w);

  // z^-1 = cos(w) - j sin(w), z^-2 = cos(2w) - j sin(2w)
  const numRe = c.b0 + c.b1 * cos1 + c.b2 * cos2;
  const numIm = -c.b1 * sin1 - c.b2 * sin2;
  const denRe = 1 + c.a1 * cos1 + c.a2 * cos2;
  const denIm = -c.a1 * sin1 - c.a2 * sin2;
  const denMagSq = Math.max(1e-24, denRe * denRe + denIm * denIm);

  return {
    re: (numRe * denRe + numIm * denIm) / denMagSq,
    im: (numIm * denRe - numRe * denIm) / denMagSq,
  };
}

/**
 * Evaluates the exact complex frequency response of the 3-band Web Audio LR4 Isolator
 * at `freqHz` for arbitrary band linear gains `(gLow, gMid, gHigh)`.
 */
export function evaluateLr4ThreeBandResponse(
  freqHz: number,
  sampleRate = 48000,
  gLow = 1.0,
  gMid = 1.0,
  gHigh = 1.0,
  lowMidHz = ISOLATOR_CROSSOVER_LOW_MID_HZ,
  midHighHz = ISOLATOR_CROSSOVER_MID_HIGH_HZ
): Lr4ResponsePoint {
  const lpLow = makeWebAudioLowpass(lowMidHz, sampleRate, WEBAUDIO_BUTTERWORTH_Q_DB);
  const hpLow = makeWebAudioHighpass(lowMidHz, sampleRate, WEBAUDIO_BUTTERWORTH_Q_DB);
  const apHigh = makeWebAudioAllpass(midHighHz, sampleRate, WEBAUDIO_ALLPASS_BUTTERWORTH_Q);
  const lpHigh = makeWebAudioLowpass(midHighHz, sampleRate, WEBAUDIO_BUTTERWORTH_Q_DB);
  const hpHigh = makeWebAudioHighpass(midHighHz, sampleRate, WEBAUDIO_BUTTERWORTH_Q_DB);

  const hLpLow = evalBiquadComplexResponse(lpLow, freqHz, sampleRate);
  const hHpLow = evalBiquadComplexResponse(hpLow, freqHz, sampleRate);
  const hApHigh = evalBiquadComplexResponse(apHigh, freqHz, sampleRate);
  const hLpHigh = evalBiquadComplexResponse(lpHigh, freqHz, sampleRate);
  const hHpHigh = evalBiquadComplexResponse(hpHigh, freqHz, sampleRate);

  // 4th-order Linkwitz-Riley cascades (2x 2nd-order Butterworth each)
  const hLr4Low = mulComplex(hLpLow, hLpLow);
  const hLr4MidHigh = mulComplex(hHpLow, hHpLow);
  const hLr4MidLp = mulComplex(hLpHigh, hLpHigh);
  const hLr4HighHp = mulComplex(hHpHigh, hHpHigh);

  const bandLow = mulComplex(hLr4Low, hApHigh);
  const bandMid = mulComplex(hLr4MidHigh, hLr4MidLp);
  const bandHigh = mulComplex(hLr4MidHigh, hLr4HighHp);

  const sumRe = bandLow.re * gLow + bandMid.re * gMid + bandHigh.re * gHigh;
  const sumIm = bandLow.im * gLow + bandMid.im * gMid + bandHigh.im * gHigh;

  const magLow = Math.hypot(bandLow.re, bandLow.im) * Math.abs(gLow);
  const magMid = Math.hypot(bandMid.re, bandMid.im) * Math.abs(gMid);
  const magHigh = Math.hypot(bandHigh.re, bandHigh.im) * Math.abs(gHigh);
  const sumMagLinear = Math.hypot(sumRe, sumIm);

  const toDb = (m: number): number => 20 * Math.log10(Math.max(1e-12, m));
  return {
    freqHz,
    lowMagDb: toDb(magLow),
    midMagDb: toDb(magMid),
    highMagDb: toDb(magHigh),
    sumMagLinear,
    sumMagDb: toDb(sumMagLinear),
  };
}

class BiquadState {
  private z1 = 0;
  private z2 = 0;

  public process(x: number, c: DigitalBiquadCoeffs): number {
    // Direct Form II Transposed (superior numerical precision at low frequencies like 250 Hz)
    const y = c.b0 * x + this.z1;
    this.z1 = c.b1 * x - c.a1 * y + this.z2;
    this.z2 = c.b2 * x - c.a2 * y;
    return y;
  }

  public reset(): void {
    this.z1 = 0;
    this.z2 = 0;
  }
}

/**
 * Exact time-domain digital mirror of DeckAudioChannel's 3-band Web Audio LR4 Isolator.
 * Zero allocations in `processSample()`.
 */
export class Lr4ThreeBandIsolatorProcessor {
  private readonly lpLow: DigitalBiquadCoeffs;
  private readonly hpLow: DigitalBiquadCoeffs;
  private readonly apHigh: DigitalBiquadCoeffs;
  private readonly lpHigh: DigitalBiquadCoeffs;
  private readonly hpHigh: DigitalBiquadCoeffs;

  private readonly lowLp1 = new BiquadState();
  private readonly lowLp2 = new BiquadState();
  private readonly lowAp = new BiquadState();
  private readonly mhHp1 = new BiquadState();
  private readonly mhHp2 = new BiquadState();
  private readonly midLp1 = new BiquadState();
  private readonly midLp2 = new BiquadState();
  private readonly highHp1 = new BiquadState();
  private readonly highHp2 = new BiquadState();

  constructor(
    sampleRate = 48000,
    lowMidHz = ISOLATOR_CROSSOVER_LOW_MID_HZ,
    midHighHz = ISOLATOR_CROSSOVER_MID_HIGH_HZ
  ) {
    this.lpLow = makeWebAudioLowpass(lowMidHz, sampleRate, WEBAUDIO_BUTTERWORTH_Q_DB);
    this.hpLow = makeWebAudioHighpass(lowMidHz, sampleRate, WEBAUDIO_BUTTERWORTH_Q_DB);
    this.apHigh = makeWebAudioAllpass(midHighHz, sampleRate, WEBAUDIO_ALLPASS_BUTTERWORTH_Q);
    this.lpHigh = makeWebAudioLowpass(midHighHz, sampleRate, WEBAUDIO_BUTTERWORTH_Q_DB);
    this.hpHigh = makeWebAudioHighpass(midHighHz, sampleRate, WEBAUDIO_BUTTERWORTH_Q_DB);
  }

  public processSample(x: number, gLow = 1.0, gMid = 1.0, gHigh = 1.0): number {
    const low = this.lowAp.process(
      this.lowLp2.process(this.lowLp1.process(x, this.lpLow), this.lpLow),
      this.apHigh
    );
    const midHigh = this.mhHp2.process(this.mhHp1.process(x, this.hpLow), this.hpLow);
    const mid = this.midLp2.process(this.midLp1.process(midHigh, this.lpHigh), this.lpHigh);
    const high = this.highHp2.process(this.highHp1.process(midHigh, this.hpHigh), this.hpHigh);
    return low * gLow + mid * gMid + high * gHigh;
  }

  public reset(): void {
    this.lowLp1.reset();
    this.lowLp2.reset();
    this.lowAp.reset();
    this.mhHp1.reset();
    this.mhHp2.reset();
    this.midLp1.reset();
    this.midLp2.reset();
    this.highHp1.reset();
    this.highHp2.reset();
  }
}
