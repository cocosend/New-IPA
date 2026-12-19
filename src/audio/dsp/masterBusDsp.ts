/**
 * ARTSS DJ CREATOR — Zero-Allocation Master Bus DSP Core
 *
 * Shared between `masterDsp.worklet.ts` (AudioWorklet realtime thread) and unit/invariant tests.
 * Strictly zero heap allocations inside `processBlock()`.
 *
 * Signal Chain:
 *   1. Soft Bus Glue Compressor (stereo-linked peak/RMS hybrid, 6 dB soft knee, 12ms atk / 140ms rel)
 *   2. Analog Club Soft-Knee Saturator (linear unity below 0.72, C1-smooth tanh soft-knee + subtle
 *      warm harmonic glue above knee, zero DC offset)
 *   3. 3.0 ms Lookahead True-Peak Brickwall Limiter:
 *      - 4x Hermite cubic inter-sample peak (ISP) detector at t = 0.25, 0.50, 0.75
 *      - Exact sliding-window maximum over the 3.0 ms lookahead ring buffer (monotonic deque in
 *        preallocated typed arrays -> O(1) amortized per sample, 0 allocations!)
 *      - Smooth attack ramp over lookahead + dual-stage program-dependent release (no pumping)
 *      - Strict -0.5 dBFS hard ceiling (0.9440608762859234 linear)
 */

export const MASTER_CEILING_MINUS_0_5_DBFS = 0.9440608762859234; // 10^(-0.5 / 20)
export const MASTER_LOOKAHEAD_SEC = 0.003; // 3.0 ms (within 2-5 ms club mastering window)

export interface MasterBusParams {
  readonly compThresholdDb: number;
  readonly compRatio: number;
  readonly compMakeupDb: number;
  readonly satDrive: number; // 0..2.0 (0 = bypass, 1.15 = punch, 1.35 = warm, 0.65 = flat)
  readonly ceiling: number;
}

export interface MasterBlockMetrics {
  peakL: number;
  peakR: number;
  truePeak: number;
  compMinGain: number;
  limMinGain: number;
  clipped: boolean;
}

/**
 * C1-smooth soft-knee analog club saturator (pure math, zero allocations).
 * - Below `knee` (0.72 = -2.85 dBFS): exact linear unity (0% coloration on quiet/clean passages).
 * - Above `knee`: smooth tanh soft-knee saturation + subtle warm harmonic glue with zero DC offset.
 */
export function applyClubSoftClip(x: number, satDrive: number): number {
  if (satDrive <= 0.001) return x;
  const ax = x < 0 ? -x : x;
  const knee = 0.72;
  if (ax <= knee) return x;

  const span = 1.0 - knee; // 0.28
  const excess = (ax - knee) / span;
  const drive = 0.65 + satDrive * 0.55;
  // C1 continuous at excess = 0 because d/du [tanh(u * drive) / drive] |_{u=0} = 1
  const shaped = Math.tanh(excess * drive) / drive;
  // Subtle odd+even analog club sheen strictly bounded and zero at excess = 0
  const sheen = 1.0 + 0.018 * Math.min(1, satDrive) * Math.min(1, excess) * (x >= 0 ? 1 : -0.45);
  const mag = knee + span * shaped * sheen;
  return x >= 0 ? mag : -mag;
}

/**
 * Generates a smooth soft-knee WaveShaper curve for the non-AudioWorklet native fallback chain.
 */
export function buildSoftClipWaveShaperCurve(samples = 2048, satDrive = 1.1): Float32Array<ArrayBuffer> {
  const curve = new Float32Array(new ArrayBuffer(samples * 4));
  for (let i = 0; i < samples; i++) {
    const x = (i * 2) / (samples - 1) - 1;
    const y = applyClubSoftClip(x * 1.15, satDrive) / 1.15;
    curve[i] = Math.max(-MASTER_CEILING_MINUS_0_5_DBFS, Math.min(MASTER_CEILING_MINUS_0_5_DBFS, y));
  }
  return curve;
}

export class MasterBusDspCore {
  public readonly sampleRate: number;
  public readonly lookaheadSamples: number;

  // Audio lookahead delay rings
  private readonly ringL: Float32Array;
  private readonly ringR: Float32Array;
  private writeIdx = 0;

  // Monotonic deque ring for exact O(1) sliding-window max over 3.0 ms lookahead
  private readonly dequeVal: Float32Array;
  private readonly dequePos: Int32Array;
  private readonly dequeMask: number;
  private dequeHead = 0;
  private dequeTail = 0;
  private sampleIndex = 0;

  // Bus glue compressor state
  private compEnv = 0;
  private compGainSmooth = 1.0;

  // Lookahead limiter state (dual-stage pump-free release)
  private limGainFast = 1.0;
  private limGainSlow = 1.0;
  private limHoldCounter = 0;
  private readonly limHoldSamples: number;

  // 4-point Hermite cubic inter-sample peak history (pre-limiter & output verification)
  private prev1L = 0;
  private prev2L = 0;
  private prev3L = 0;
  private prev1R = 0;
  private prev2R = 0;
  private prev3R = 0;

  private outPrev1L = 0;
  private outPrev2L = 0;
  private outPrev3L = 0;
  private outPrev1R = 0;
  private outPrev2R = 0;
  private outPrev3R = 0;

  // Precomputed ballistics
  private readonly compAtk: number;
  private readonly compRel: number;
  private readonly limAtk: number;
  private readonly limRelFast: number;
  private readonly limRelSlow: number;

  constructor(sr: number) {
    this.sampleRate = Math.max(8000, sr || 44100);
    // 3.0 ms lookahead (e.g. 132 samples @ 44.1 kHz, 144 @ 48 kHz)
    this.lookaheadSamples = Math.max(32, Math.min(512, Math.round(this.sampleRate * MASTER_LOOKAHEAD_SEC)));
    this.limHoldSamples = Math.max(16, Math.round(this.sampleRate * 0.0025));

    this.ringL = new Float32Array(this.lookaheadSamples);
    this.ringR = new Float32Array(this.lookaheadSamples);

    // Next power-of-two capacity strictly >= lookaheadSamples + 2 for bitmask circular deque
    let cap = 64;
    while (cap < this.lookaheadSamples + 4) cap <<= 1;
    this.dequeVal = new Float32Array(cap);
    this.dequePos = new Int32Array(cap);
    this.dequeMask = cap - 1;

    // Compressor & limiter ballistics
    this.compAtk = 1 - Math.exp(-1 / (this.sampleRate * 0.012)); // 12 ms attack (preserves kick punch)
    this.compRel = 1 - Math.exp(-1 / (this.sampleRate * 0.145)); // 145 ms musical club release
    // Smooth attack reaches full gain reduction cleanly within the 3.0 ms lookahead window
    this.limAtk = 1 - Math.exp(-3.2 / this.lookaheadSamples);
    // Dual-stage release: 52 ms fast recovery on short transients + 190 ms slow floor (no pumping)
    this.limRelFast = 1 - Math.exp(-1 / (this.sampleRate * 0.052));
    this.limRelSlow = 1 - Math.exp(-1 / (this.sampleRate * 0.19));
  }

  /**
   * Computes 4x Hermite cubic inter-sample peak across t = 0.25, 0.50, 0.75 + sample x0.
   */
  private static hermiteMaxAbs4x(x3: number, x2: number, x1: number, x0: number): number {
    let maxA = x0 < 0 ? -x0 : x0;
    const a1 = x1 < 0 ? -x1 : x1;
    if (a1 > maxA) maxA = a1;

    // 4-point Catmull-Rom / Hermite cubic spline between x2 (t=0) and x1 (t=1)
    const c0 = x2;
    const c1 = 0.5 * (x1 - x3);
    const c2 = x3 - 2.5 * x2 + 2.0 * x1 - 0.5 * x0;
    const c3 = 0.5 * (x0 - x3) + 1.5 * (x2 - x1);

    // t = 0.25
    const y25 = c0 + 0.25 * (c1 + 0.25 * (c2 + 0.25 * c3));
    const a25 = y25 < 0 ? -y25 : y25;
    if (a25 > maxA) maxA = a25;

    // t = 0.50
    const y50 = c0 + 0.5 * (c1 + 0.5 * (c2 + 0.5 * c3));
    const a50 = y50 < 0 ? -y50 : y50;
    if (a50 > maxA) maxA = a50;

    // t = 0.75
    const y75 = c0 + 0.75 * (c1 + 0.75 * (c2 + 0.75 * c3));
    const a75 = y75 < 0 ? -y75 : y75;
    if (a75 > maxA) maxA = a75;

    return maxA;
  }

  /**
   * Processes one stereo audio block strictly in-place with ZERO heap allocations.
   * Updates `metricsOut` in-place (caller resets `metricsOut` after reporting).
   */
  public processBlock(
    inL: Float32Array,
    inR: Float32Array,
    outL: Float32Array,
    outR: Float32Array,
    blockLen: number,
    params: MasterBusParams,
    metricsOut: MasterBlockMetrics
  ): void {
    const threshDb = params.compThresholdDb;
    const ratio = params.compRatio > 1.0 ? params.compRatio : 1.0;
    const makeupLin = Math.pow(10, params.compMakeupDb / 20);
    const satDrive = params.satDrive > 0 ? params.satDrive : 0;
    const ceiling =
      params.ceiling < MASTER_CEILING_MINUS_0_5_DBFS
        ? params.ceiling
        : MASTER_CEILING_MINUS_0_5_DBFS;
    // Slight internal target margin (-0.04 dB below ceiling) so 4x inter-sample peaks never breach -0.5 dBFS
    const limiterTargetCeiling = ceiling * 0.995;

    const kneeDb = 6.0;
    const halfKnee = kneeDb * 0.5;
    const compAtk = this.compAtk;
    const compRel = this.compRel;
    const limAtk = this.limAtk;
    const limRelFast = this.limRelFast;
    const limRelSlow = this.limRelSlow;

    const ringLen = this.lookaheadSamples;
    const ringL = this.ringL;
    const ringR = this.ringR;
    const dqVal = this.dequeVal;
    const dqPos = this.dequePos;
    const dqMask = this.dequeMask;

    let wIdx = this.writeIdx;
    let dqHead = this.dequeHead;
    let dqTail = this.dequeTail;
    let sIdx = this.sampleIndex;

    let compEnv = this.compEnv;
    let compGainSmooth = this.compGainSmooth;
    let limGainFast = this.limGainFast;
    let limGainSlow = this.limGainSlow;
    let limHold = this.limHoldCounter;

    let p1L = this.prev1L;
    let p2L = this.prev2L;
    let p3L = this.prev3L;
    let p1R = this.prev1R;
    let p2R = this.prev2R;
    let p3R = this.prev3R;

    let op1L = this.outPrev1L;
    let op2L = this.outPrev2L;
    let op3L = this.outPrev3L;
    let op1R = this.outPrev1R;
    let op2R = this.outPrev2R;
    let op3R = this.outPrev3R;

    let mPeakL = metricsOut.peakL;
    let mPeakR = metricsOut.peakR;
    let mTruePeak = metricsOut.truePeak;
    let mCompMin = metricsOut.compMinGain;
    let mLimMin = metricsOut.limMinGain;
    let mClip = metricsOut.clipped;

    const sameOut = outR === outL;

    for (let i = 0; i < blockLen; i++) {
      // Denormal flush (ARM / x86 safe)
      let xL = inL[i];
      let xR = inR[i];
      if (!Number.isFinite(xL) || (xL > -1e-20 && xL < 1e-20)) xL = 0;
      if (!Number.isFinite(xR) || (xR > -1e-20 && xR < 1e-20)) xR = 0;

      // 1. Soft Bus Glue Compressor
      const aL = xL < 0 ? -xL : xL;
      const aR = xR < 0 ? -xR : xR;
      const linked = aL > aR ? aL : aR;
      const envCoeff = linked > compEnv ? compAtk : compRel;
      compEnv += envCoeff * (linked - compEnv);

      let targetCompGain = 1.0;
      if (compEnv > 1e-6) {
        const levelDb = 20 * Math.log10(compEnv);
        const overDb = levelDb - threshDb;
        if (overDb > -halfKnee) {
          let grDb = 0;
          if (overDb < halfKnee) {
            const xk = overDb + halfKnee;
            grDb = ((1 - 1 / ratio) * xk * xk) / (2 * kneeDb);
          } else {
            grDb = (1 - 1 / ratio) * overDb;
          }
          targetCompGain = Math.pow(10, -grDb / 20);
        }
      }

      const cgCoeff = targetCompGain < compGainSmooth ? compAtk : compRel;
      compGainSmooth += cgCoeff * (targetCompGain - compGainSmooth);
      if (compGainSmooth < mCompMin) mCompMin = compGainSmooth;

      // 2. Soft-Knee Analog Club Saturator (upper-peak harmonic glue)
      const gluedL = applyClubSoftClip(xL * compGainSmooth * makeupLin, satDrive);
      const gluedR = applyClubSoftClip(xR * compGainSmooth * makeupLin, satDrive);

      // 3. 4x Hermite True-Peak Detection + 3.0 ms Monotonic Lookahead Window
      const ispL = MasterBusDspCore.hermiteMaxAbs4x(p3L, p2L, p1L, gluedL);
      const ispR = MasterBusDspCore.hermiteMaxAbs4x(p3R, p2R, p1R, gluedR);
      p3L = p2L; p2L = p1L; p1L = gluedL;
      p3R = p2R; p2R = p1R; p1R = gluedR;

      const curPeak = ispL > ispR ? ispL : ispR;

      // Push curPeak into monotonic decreasing deque (O(1) amortized, 0 allocations)
      while (dqTail !== dqHead && dqVal[(dqTail - 1) & dqMask] <= curPeak) {
        dqTail = (dqTail - 1) & dqMask;
      }
      dqVal[dqTail] = curPeak;
      dqPos[dqTail] = sIdx;
      dqTail = (dqTail + 1) & dqMask;

      // Evict peaks older than the 3.0 ms lookahead window
      const expireBefore = sIdx - ringLen;
      while (dqHead !== dqTail && dqPos[dqHead] <= expireBefore) {
        dqHead = (dqHead + 1) & dqMask;
      }
      const windowPeak = dqHead !== dqTail ? dqVal[dqHead] : curPeak;

      // Read 3.0 ms delayed audio & write current saturated audio
      const delayedL = ringL[wIdx];
      const delayedR = ringR[wIdx];
      ringL[wIdx] = gluedL;
      ringR[wIdx] = gluedR;
      wIdx++;
      if (wIdx >= ringLen) wIdx = 0;
      sIdx++;

      // 4. Lookahead True-Peak Limiter (smooth attack across 3.0 ms + dual-stage pump-free release)
      const neededGain = windowPeak > limiterTargetCeiling ? limiterTargetCeiling / windowPeak : 1.0;

      if (neededGain < limGainFast) {
        limGainFast += limAtk * (neededGain - limGainFast);
        // Guarantee instant ceiling lock if delayed sample itself would exceed ceiling
        const dAbsL = delayedL < 0 ? -delayedL : delayedL;
        const dAbsR = delayedR < 0 ? -delayedR : delayedR;
        const dMax = dAbsL > dAbsR ? dAbsL : dAbsR;
        if (dMax * limGainFast > limiterTargetCeiling && dMax > 1e-9) {
          limGainFast = limiterTargetCeiling / dMax;
        }
        limHold = this.limHoldSamples;
      } else if (limHold > 0) {
        limHold--;
      } else {
        limGainFast += limRelFast * (neededGain - limGainFast);
      }

      // Slow program-dependent release floor avoids pumping on sustained loudness
      if (neededGain < limGainSlow) {
        limGainSlow += limAtk * 0.45 * (neededGain - limGainSlow);
      } else {
        limGainSlow += limRelSlow * (neededGain - limGainSlow);
      }

      // Blend fast transient recovery with slow glue floor so kicks punch without breathing
      const limGain = limGainFast < limGainSlow ? limGainFast : limGainFast * 0.65 + limGainSlow * 0.35;
      if (limGain < mLimMin) mLimMin = limGain;

      let yL = delayedL * limGain;
      let yR = delayedR * limGain;

      // Final strict -0.5 dBFS brickwall guard (guarantees 0.000 dB overshoot above -0.5 dBFS)
      if (yL > ceiling) {
        yL = ceiling;
        mClip = true;
      } else if (yL < -ceiling) {
        yL = -ceiling;
        mClip = true;
      }
      if (yR > ceiling) {
        yR = ceiling;
        mClip = true;
      } else if (yR < -ceiling) {
        yR = -ceiling;
        mClip = true;
      }

      outL[i] = yL;
      if (!sameOut) outR[i] = yR;

      const oyL = yL < 0 ? -yL : yL;
      const oyR = yR < 0 ? -yR : yR;
      if (oyL > mPeakL) mPeakL = oyL;
      if (oyR > mPeakR) mPeakR = oyR;

      const outIspL = MasterBusDspCore.hermiteMaxAbs4x(op3L, op2L, op1L, yL);
      const outIspR = MasterBusDspCore.hermiteMaxAbs4x(op3R, op2R, op1R, yR);
      op3L = op2L; op2L = op1L; op1L = yL;
      op3R = op2R; op2R = op1R; op1R = yR;
      const outTp = outIspL > outIspR ? outIspL : outIspR;
      if (outTp > mTruePeak) mTruePeak = outTp;
    }

    this.writeIdx = wIdx;
    this.dequeHead = dqHead;
    this.dequeTail = dqTail;
    this.sampleIndex = sIdx;

    this.compEnv = compEnv;
    this.compGainSmooth = compGainSmooth;
    this.limGainFast = limGainFast;
    this.limGainSlow = limGainSlow;
    this.limHoldCounter = limHold;

    this.prev1L = p1L;
    this.prev2L = p2L;
    this.prev3L = p3L;
    this.prev1R = p1R;
    this.prev2R = p2R;
    this.prev3R = p3R;

    this.outPrev1L = op1L;
    this.outPrev2L = op2L;
    this.outPrev3L = op3L;
    this.outPrev1R = op1R;
    this.outPrev2R = op2R;
    this.outPrev3R = op3R;

    metricsOut.peakL = mPeakL;
    metricsOut.peakR = mPeakR;
    metricsOut.truePeak = mTruePeak;
    metricsOut.compMinGain = mCompMin;
    metricsOut.limMinGain = mLimMin;
    metricsOut.clipped = mClip;
  }
}
