/**
 * ARTSS DJ CREATOR — Zero-Allocation Streaming WSOLA Pitch-Compensator Core (Step 11)
 *
 * Pure DSP module (ZERO DOM / ZERO Web Audio dependencies) shared between:
 * - `src/audio/worklets/wsolaKeyLock.worklet.ts` (realtime AudioWorklet thread)
 * - `tests/step11.invariants.ts` (deterministic pitch/RMS/latency/click/memory verification)
 *
 * Signal Math:
 *   Because `AudioBufferSourceNode.playbackRate = r` already speeds up or slows down the
 *   incoming audio by factor `r`, this streaming processor receives 128 input samples and
 *   outputs 128 samples with pitch compensation factor `p = 1 / r`.
 *
 *   - 2-voice ping-pong Overlap-Add with periodic Hann window:
 *       W = 2048 (sr >= 46000 Hz, 42.7 ms) or 1920 (sr < 46000 Hz, 43.5 ms)
 *       H = W / 2 (exact COLA identity: w[n] + w[n + H] === 1.0 everywhere)
 *   - Two-stage WSOLA phase-locked similarity search over precomputed mono ring:
 *       seekRadius = round(0.008 * sr) (±8 ms)
 *       Stage 1: coarse normalized cross-correlation (stride 4) over 256-sample template
 *       Stage 2: fine refinement (±4 around peak, stride 1) + parabolic sub-sample alignment
 *   - 4-point cubic Hermite interpolation over power-of-two ring (`ringLen = 4096`, mask `4095`)
 *   - Fixed processing latency:
 *       fixedLatency = ceil((1 / 0.88 - 1) * W) + seekRadius + 128 + 16 (~16.8 ms @ 48 kHz)
 *   - Phase-Matched Dry Tap:
 *       When `latencyMix === 1`, dry bypass reads `ring[(writeIdx - fixedLatency) & mask]`
 *       so Deck A (1.00x dry) and Deck B (1.06x wet) ALWAYS share 0.0 ms relative phase offset!
 *       Dry <-> Wet crossfading uses equal-power smooth ramp (~12 ms) for click-free transitions.
 *   - Memory budget: 3 × 4096 + W Float32 = 56 KB @ 48 kHz (strictly <= 64 KB per deck).
 *   - Strictly ZERO heap allocations inside `processBlock()`.
 */

export const WSOLA_RING_LENGTH = 4096;
export const WSOLA_RING_MASK = WSOLA_RING_LENGTH - 1;
export const WSOLA_MIN_TEMPO_RATIO = 0.88;
export const WSOLA_MAX_TEMPO_RATIO = 1.14;
export const WSOLA_DRY_DEADBAND = 0.004;
export const WSOLA_AUTO_ENABLE_THRESHOLD = 0.015;
export const WSOLA_TEMPLATE_LEN = 256;
export const WSOLA_CROSSFADE_MS = 12;
export const WSOLA_MAX_MEMORY_BYTES_PER_DECK = 64 * 1024;

export interface WsolaBlockParams {
  tempoRatio: number;
  wetMix: number; // 0 = dry tap, 1 = pitch-compensated wet
  latencyMix: number; // 1 = phase-matched fixedLatency, 0 = true 0-delay bypass
}

export class WsolaPitchCore {
  public readonly sampleRate: number;
  public readonly windowSize: number;
  public readonly hopSize: number;
  public readonly seekRadius: number;
  public readonly fixedLatency: number;
  public readonly allocatedBytes: number;

  // Preallocated typed buffers (56 KB @ 48 kHz, strictly <= 64 KB/deck)
  private readonly ringL: Float32Array;
  private readonly ringR: Float32Array;
  private readonly ringMono: Float32Array;
  private readonly hann: Float32Array;

  // Ring write cursor (monotonic modulo WSOLA_RING_LENGTH)
  private writeIdx = 0;

  // 2-voice ping-pong OLA grain state
  private g0ReadPos = 0;
  private g0Phase = 0;
  private g1ReadPos = 0;
  private g1Phase = 0;

  // Per-sample smoothed crossfade gains (strictly click-free dry <-> wet & 0-delay transitions)
  private wetSmooth = 0;
  private latencySmooth = 1;
  private readonly smoothAlpha: number;

  constructor(sampleRate: number) {
    const sr = Number.isFinite(sampleRate) && sampleRate >= 16000 ? sampleRate : 48000;
    this.sampleRate = sr;
    this.windowSize = sr >= 46000 ? 2048 : 1920;
    this.hopSize = this.windowSize >> 1;
    this.seekRadius = Math.round(0.008 * sr);
    this.fixedLatency =
      Math.ceil((1 / WSOLA_MIN_TEMPO_RATIO - 1) * this.windowSize) +
      this.seekRadius +
      128 +
      16;

    this.ringL = new Float32Array(WSOLA_RING_LENGTH);
    this.ringR = new Float32Array(WSOLA_RING_LENGTH);
    this.ringMono = new Float32Array(WSOLA_RING_LENGTH);
    this.hann = new Float32Array(this.windowSize);

    // Periodic Hann window: w[n] + w[n + W/2] === 1.0 (exact COLA for 50% overlap)
    const twoPiOverW = (Math.PI * 2) / this.windowSize;
    for (let n = 0; n < this.windowSize; n++) {
      this.hann[n] = 0.5 * (1 - Math.cos(twoPiOverW * n));
    }

    // ~12 ms exponential smoothing time constant (~4 ms tau reaches 95% in 12 ms)
    const tauSec = WSOLA_CROSSFADE_MS / 3000;
    this.smoothAlpha = 1 - Math.exp(-1 / Math.max(1, tauSec * sr));

    this.allocatedBytes =
      this.ringL.byteLength +
      this.ringR.byteLength +
      this.ringMono.byteLength +
      this.hann.byteLength;

    this.reset();
  }

  public getLatencySamples(): number {
    return this.fixedLatency;
  }

  public getLatencySec(): number {
    return this.fixedLatency / this.sampleRate;
  }

  public getLatencyMs(): number {
    return (this.fixedLatency * 1000) / this.sampleRate;
  }

  public getMemoryKb(): number {
    return Number((this.allocatedBytes / 1024).toFixed(2));
  }

  public reset(initialLatencyMix = 1): void {
    this.ringL.fill(0);
    this.ringR.fill(0);
    this.ringMono.fill(0);
    this.writeIdx = 0;
    const baseRead = (WSOLA_RING_LENGTH - this.fixedLatency) & WSOLA_RING_MASK;
    this.g0Phase = 0;
    this.g0ReadPos = baseRead;
    this.g1Phase = this.hopSize;
    this.g1ReadPos = baseRead;
    this.wetSmooth = 0;
    this.latencySmooth = initialLatencyMix >= 0.5 ? 1 : 0;
  }

  /**
   * 4-point cubic Hermite interpolation over power-of-two ring buffer (0 allocations).
   */
  private readHermite(ring: Float32Array, pos: number): number {
    const i1 = Math.floor(pos) & WSOLA_RING_MASK;
    const t = pos - Math.floor(pos);
    const xm1 = ring[(i1 - 1) & WSOLA_RING_MASK];
    const x0 = ring[i1];
    const x1 = ring[(i1 + 1) & WSOLA_RING_MASK];
    const x2 = ring[(i1 + 2) & WSOLA_RING_MASK];

    const c0 = x0;
    const c1 = 0.5 * (x1 - xm1);
    const c2 = xm1 - 2.5 * x0 + 2.0 * x1 - 0.5 * x2;
    const c3 = 0.5 * (x2 - xm1) + 1.5 * (x0 - x1);
    return ((c3 * t + c2) * t + c1) * t + c0;
  }

  /**
   * Two-stage normalized cross-correlation WSOLA phase search over the precomputed mono ring:
   *   - Stage 1: coarse sweep over [-seekRadius, +seekRadius] with step 4, template stride 4
   *   - Stage 2: fine sweep ±4 samples around peak with step 1, template stride 4
   *   - Parabolic sub-sample refinement for sub-0.1-sample phase lock (< 0.5 cent accuracy)
   */
  private findBestGrainStart(refPos: number, nominalStart: number): number {
    const mono = this.ringMono;
    const refBase = Math.floor(refPos);
    const refFrac = refPos - refBase;

    // Quick reference energy check (skip search during silence)
    let refEnergy = 0;
    for (let k = 0; k < WSOLA_TEMPLATE_LEN; k += 4) {
      const rv = mono[(refBase + k) & WSOLA_RING_MASK];
      refEnergy += rv * rv;
    }
    if (refEnergy < 1e-7) {
      return nominalStart;
    }

    const radius = this.seekRadius;

    // Stage 1: coarse search (lag step 4, template stride 4 -> ~192 × 64 MACs)
    let bestDelta = 0;
    let bestScore = -2;
    for (let d = -radius; d <= radius; d += 4) {
      const candBase = nominalStart + d;
      let dot = 0;
      let candEnergy = 0;
      for (let k = 0; k < WSOLA_TEMPLATE_LEN; k += 4) {
        const rv = mono[(refBase + k) & WSOLA_RING_MASK];
        const cv = mono[(candBase + k) & WSOLA_RING_MASK];
        dot += rv * cv;
        candEnergy += cv * cv;
      }
      const denom = Math.sqrt(refEnergy * candEnergy + 1e-12);
      const score = dot / denom;
      if (score > bestScore) {
        bestScore = score;
        bestDelta = d;
      }
    }

    // Stage 2: fine search ±4 samples around coarse peak (lag step 1, template stride 4)
    const fineMin = Math.max(-radius, bestDelta - 4);
    const fineMax = Math.min(radius, bestDelta + 4);
    let fineBestDelta = bestDelta;
    let fineBestScore = -2;
    let prevScore = -2;
    let nextScore = -2;
    let lastScore = -2;

    for (let d = fineMin; d <= fineMax; d++) {
      const candBase = nominalStart + d;
      let dot = 0;
      let candEnergy = 0;
      for (let k = 0; k < WSOLA_TEMPLATE_LEN; k += 4) {
        const rv = mono[(refBase + k) & WSOLA_RING_MASK];
        const cv = mono[(candBase + k) & WSOLA_RING_MASK];
        dot += rv * cv;
        candEnergy += cv * cv;
      }
      const denom = Math.sqrt(refEnergy * candEnergy + 1e-12);
      const score = dot / denom;
      if (score > fineBestScore) {
        prevScore = lastScore;
        fineBestScore = score;
        fineBestDelta = d;
        nextScore = -2;
      } else if (d === fineBestDelta + 1) {
        nextScore = score;
      }
      lastScore = score;
    }

    // Parabolic sub-sample refinement when both neighbors are known
    let subDelta = 0;
    if (prevScore > -1.5 && nextScore > -1.5) {
      const denom = prevScore - 2 * fineBestScore + nextScore;
      if (Math.abs(denom) > 1e-9) {
        const rawSub = 0.5 * (prevScore - nextScore) / denom;
        subDelta = rawSub < -0.5 ? -0.5 : rawSub > 0.5 ? 0.5 : rawSub;
      }
    }

    // Preserve exact fractional phase offset of the continuing grain
    let target = nominalStart + fineBestDelta + subDelta + refFrac;
    target %= WSOLA_RING_LENGTH;
    if (target < 0) target += WSOLA_RING_LENGTH;
    return target;
  }

  /**
   * Processes one stereo block strictly in-place/zero-allocation.
   */
  public processBlock(
    inL: Float32Array,
    inR: Float32Array,
    outL: Float32Array,
    outR: Float32Array,
    blockLen: number,
    tempoRatioRaw: number,
    wetMixRaw: number,
    latencyMixRaw: number
  ): void {
    const r = Number.isFinite(tempoRatioRaw)
      ? tempoRatioRaw < WSOLA_MIN_TEMPO_RATIO
        ? WSOLA_MIN_TEMPO_RATIO
        : tempoRatioRaw > WSOLA_MAX_TEMPO_RATIO
          ? WSOLA_MAX_TEMPO_RATIO
          : tempoRatioRaw
      : 1.0;

    // Auto-bypass wet path inside deadband |r - 1| < 0.004 (reads phase-matched dry tap!)
    const targetWet =
      Math.abs(r - 1.0) < WSOLA_DRY_DEADBAND
        ? 0.0
        : Number.isFinite(wetMixRaw)
          ? wetMixRaw < 0
            ? 0
            : wetMixRaw > 1
              ? 1
              : wetMixRaw
          : 0.0;

    const targetLat = Number.isFinite(latencyMixRaw)
      ? latencyMixRaw < 0
        ? 0
        : latencyMixRaw > 1
          ? 1
          : latencyMixRaw
      : 1.0;

    const pitchRate = 1.0 / r;
    const W = this.windowSize;
    const mask = WSOLA_RING_MASK;
    // Center each grain's Hann peak (phase = hopSize) at fixedLatency so dry tap and wet WSOLA
    // share 0.0 ms mean relative group delay across all tempo ratios (and halve ring excursion).
    const grainCenterOffset = Math.round(this.hopSize * (1.0 - pitchRate));
    const ringL = this.ringL;
    const ringR = this.ringR;
    const ringMono = this.ringMono;
    const hann = this.hann;
    const lat = this.fixedLatency;
    const alpha = this.smoothAlpha;
    const halfPi = Math.PI * 0.5;

    let writeIdx = this.writeIdx;
    let g0Pos = this.g0ReadPos;
    let g0Phase = this.g0Phase;
    let g1Pos = this.g1ReadPos;
    let g1Phase = this.g1Phase;
    let wetS = this.wetSmooth;
    let latS = this.latencySmooth;

    for (let i = 0; i < blockLen; i++) {
      const sL = inL[i];
      const sR = inR[i];
      const safeL = Number.isFinite(sL) ? sL : 0;
      const safeR = Number.isFinite(sR) ? sR : 0;

      // 1. Write incoming sample into stereo & mono ring buffers
      ringL[writeIdx] = safeL;
      ringR[writeIdx] = safeR;
      ringMono[writeIdx] = 0.5 * (safeL + safeR);

      // 2. Smooth dry/wet and phase-matched latency crossfades (~12 ms)
      wetS += (targetWet - wetS) * alpha;
      latS += (targetLat - latS) * alpha;
      if (wetS < 1e-4 && targetWet === 0) wetS = 0;
      else if (wetS > 0.9999 && targetWet === 1) wetS = 1;
      if (latS < 1e-4 && targetLat === 0) latS = 0;
      else if (latS > 0.9999 && targetLat === 1) latS = 1;

      // 3. Phase-matched dry tap (0.0 ms relative shift vs wet WSOLA) vs 0-delay bypass
      const delayedIdx = (writeIdx - lat) & mask;
      const dryL = latS >= 1 ? ringL[delayedIdx] : latS <= 0 ? safeL : ringL[delayedIdx] * latS + safeL * (1 - latS);
      const dryR = latS >= 1 ? ringR[delayedIdx] : latS <= 0 ? safeR : ringR[delayedIdx] * latS + safeR * (1 - latS);

      // 4. Advance & evaluate 2-voice ping-pong WSOLA OLA grains (skip Hermite math when fully dry)
      if (wetS > 0 && latS > 0.001) {
        const nominalStart = (delayedIdx + grainCenterOffset) & mask;
        if (g0Phase >= W) {
          g0Phase = 0;
          g0Pos = this.findBestGrainStart(g1Pos, nominalStart);
        }
        if (g1Phase >= W) {
          g1Phase = 0;
          g1Pos = this.findBestGrainStart(g0Pos, nominalStart);
        }

        const w0 = hann[g0Phase];
        const w1 = hann[g1Phase];

        const wetL =
          this.readHermite(ringL, g0Pos) * w0 + this.readHermite(ringL, g1Pos) * w1;
        const wetR =
          this.readHermite(ringR, g0Pos) * w0 + this.readHermite(ringR, g1Pos) * w1;

        g0Pos += pitchRate;
        if (g0Pos >= WSOLA_RING_LENGTH) g0Pos -= WSOLA_RING_LENGTH;
        g1Pos += pitchRate;
        if (g1Pos >= WSOLA_RING_LENGTH) g1Pos -= WSOLA_RING_LENGTH;
        g0Phase++;
        g1Phase++;

        // Equal-power dry <-> wet blend prevents any mid-crossfade dip or comb notch
        const effWet = wetS * latS;
        if (effWet >= 0.9999) {
          outL[i] = wetL;
          outR[i] = wetR;
        } else {
          const theta = effWet * halfPi;
          const gDry = Math.cos(theta);
          const gWet = Math.sin(theta);
          outL[i] = dryL * gDry + wetL * gWet;
          outR[i] = dryR * gDry + wetR * gWet;
        }
      } else {
        // Keep grain phase staggered and read cursor anchored while bypassed so re-entry is seamless
        g0Phase = (g0Phase + 1) % W;
        g1Phase = (g0Phase + this.hopSize) % W;
        g0Pos = delayedIdx;
        g1Pos = delayedIdx;
        outL[i] = dryL;
        outR[i] = dryR;
      }

      writeIdx = (writeIdx + 1) & mask;
    }

    this.writeIdx = writeIdx;
    this.g0ReadPos = g0Pos;
    this.g0Phase = g0Phase;
    this.g1ReadPos = g1Pos;
    this.g1Phase = g1Phase;
    this.wetSmooth = wetS;
    this.latencySmooth = latS;
  }
}
