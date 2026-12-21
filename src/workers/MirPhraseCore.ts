/**
 * ARTSS DJ CREATOR — Pure Client-Side MIR DSP Engine for 4 DJ Phrases (Step 8 of 15)
 *
 * 100% pure TypeScript + TypedArrays:
 * - 0 DOM / Web Audio / UI / platform / Capacitor / IndexedDB imports.
 * - Deterministic bit-for-bit across Web Worker and headless Node execution.
 * - Zero external ML/DSP dependencies.
 *
 * Pipeline:
 * 1. Chunked `copyFromChannel()` anti-aliased decimation to 11,025 Hz Mid/Side (0 `getChannelData()`).
 * 2. Cached Radix-2 1024-pt FFT (hop 512 -> 21.533 Hz frame rate) with zero per-frame allocations.
 * 3. Single-pass frame features: Sub/Formant/HighPerc energies, spectral flux, centroid,
 *    Mid/Side dominance, spectral flatness -> tonality, 12-bin chromagram, 6-band log timbre,
 *    and zero-phase 2nd-order Butterworth `filtfilt` 2.5–6.5 Hz syllabic vocal modulation.
 * 4. Multi-harmonic interpolated autocorrelation BPM (70–175 BPM) & beat-phase estimator.
 * 5. Bar-synchronous aggregation: Foote Gaussian Checkerboard Novelty (9x9, sigma = 2 bars),
 *    Bartsch & Wakefield centered Chroma Audio Thumbnailing (with noise-sweep contrast gate),
 *    4-archetype scoring (ВОКАЛ, ХУК, РАЗГОН, ГРУВ) + deduplicated alternatives pool.
 * 6. Compact 3-band Uint8Array waveform mipmap (1200–2400 columns, 3.6–7.2 KiB).
 */

import type { AudioBufferLike } from '../audio/AudioMemoryManager';
import {
  MIR_ANALYSIS_SCHEMA_VERSION,
  PHRASE_ARCHETYPE_LABELS,
  type PhraseArchetype,
  type PhraseCandidate,
  type PhraseSlot,
  type TrackAnalysisResult,
  type WaveformMipmap3Band,
} from '../contracts';

export const TARGET_ANALYSIS_SR = 11_025;
export const FFT_SIZE = 1024;
export const HOP_SIZE = 512;
export const FOOTE_KERNEL_HALF_BARS = 4;
export const DEFAULT_PHRASE_BARS = 4;
export const MIN_PHRASE_SEPARATION_BARS = 8;
export const MIN_RISER_SEPARATION_BARS = 4;
export const MAX_ALTERNATIVES_PER_SLOT = 4;

const HALF_FFT = FFT_SIZE >> 1; // 512
const SPECTRUM_BINS = HALF_FFT + 1; // 513
const DOWNSAMPLE_CHUNK_FRAMES = 16_384; // 64 KiB scratch per channel
const EPS = 1e-9;

const ARCHETYPE_ORDER: readonly [PhraseArchetype, PhraseArchetype, PhraseArchetype, PhraseArchetype] = [
  'vocal',
  'hook',
  'riser',
  'groove',
];

const CAMELOT_MAJOR: readonly string[] = [
  '8B', '3B', '10B', '5B', '12B', '7B', '2B', '9B', '4B', '11B', '6B', '1B',
];
const CAMELOT_MINOR: readonly string[] = [
  '5A', '12A', '7A', '2A', '9A', '4A', '11A', '6A', '1A', '8A', '3A', '10A',
];
const KS_MAJOR_PROFILE: readonly number[] = [
  6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88,
];
const KS_MINOR_PROFILE: readonly number[] = [
  6.33, 2.68, 3.52, 5.38, 2.6, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17,
];

const TIMBRE_EDGES_HZ: readonly number[] = [40, 150, 400, 1000, 2200, 3600, 5400];

// ---------------------------------------------------------------------------
// Module-Cached FFT Tables (N = 1024) — Zero Per-Frame Allocations
// ---------------------------------------------------------------------------

const BIT_REV_1024 = new Uint16Array(FFT_SIZE);
const TWIDDLE_COS_1024 = new Float32Array(HALF_FFT);
const TWIDDLE_SIN_1024 = new Float32Array(HALF_FFT);
const HANN_1024 = new Float32Array(FFT_SIZE);

(function initFftTables(): void {
  const bits = 10; // log2(1024)
  for (let i = 0; i < FFT_SIZE; i++) {
    let rev = 0;
    let x = i;
    for (let b = 0; b < bits; b++) {
      rev = (rev << 1) | (x & 1);
      x >>= 1;
    }
    BIT_REV_1024[i] = rev;
    HANN_1024[i] = 0.5 * (1 - Math.cos((2 * Math.PI * i) / (FFT_SIZE - 1)));
  }
  for (let k = 0; k < HALF_FFT; k++) {
    const angle = (-2 * Math.PI * k) / FFT_SIZE;
    TWIDDLE_COS_1024[k] = Math.cos(angle);
    TWIDDLE_SIN_1024[k] = Math.sin(angle);
  }
})();

function zNormalize12(profile: readonly number[]): Float64Array {
  const out = new Float64Array(12);
  let sum = 0;
  for (let i = 0; i < 12; i++) sum += profile[i] ?? 0;
  const mean = sum / 12;
  let sq = 0;
  for (let i = 0; i < 12; i++) {
    const d = (profile[i] ?? 0) - mean;
    out[i] = d;
    sq += d * d;
  }
  const inv = sq > 0 ? 1 / Math.sqrt(sq) : 1;
  for (let i = 0; i < 12; i++) out[i] *= inv;
  return out;
}

const KS_MAJOR_NORM = zNormalize12(KS_MAJOR_PROFILE);
const KS_MINOR_NORM = zNormalize12(KS_MINOR_PROFILE);

function clamp(v: number, lo: number, hi: number): number {
  if (!Number.isFinite(v)) return lo;
  return v < lo ? lo : v > hi ? hi : v;
}

function nowMs(): number {
  if (typeof performance !== 'undefined' && typeof performance.now === 'function') {
    return performance.now();
  }
  return Date.now();
}

// ---------------------------------------------------------------------------
// Public Types
// ---------------------------------------------------------------------------

export interface DownsampledMidSideResult {
  readonly mid: Float32Array<ArrayBuffer>;
  readonly side: Float32Array<ArrayBuffer> | null;
  readonly sampleRate: number;
  readonly durationSec: number;
  readonly totalBytes: number;
}

export interface AnalyzeMirPhrasesInput {
  readonly trackId: string;
  readonly signature?: string;
  readonly mid: Float32Array;
  readonly side: Float32Array | null;
  readonly sampleRate: number;
  readonly durationSec: number;
  readonly knownBpm?: number;
  readonly knownBeatOffsetSec?: number;
}

export interface BpmBeatEstimate {
  readonly bpm: number;
  readonly bpmConfidence: number;
  readonly beatOffsetSec: number;
}

// ---------------------------------------------------------------------------
// 1. Chunked copyFromChannel() Mid/Side Downsampling (Zero getChannelData)
// ---------------------------------------------------------------------------

/**
 * Extracts anti-aliased Mid (`0.5 * (L + R)`) and optional Side (`0.5 * (L - R)`)
 * buffers at `targetSampleRate` (default 11,025 Hz) strictly via chunked
 * `copyFromChannel()` (16,384 frames = 64 KiB scratch).
 *
 * Guarantees zero `getChannelData()` calls and <= 17 MiB total RAM for a 3-min stereo track.
 */
export function extractDownsampledMidSide(
  buffer: AudioBufferLike,
  targetSampleRate = TARGET_ANALYSIS_SR
): DownsampledMidSideResult {
  const srcSr = Number.isFinite(buffer.sampleRate) && buffer.sampleRate > 0 ? buffer.sampleRate : 44_100;
  const srcLen = Number.isFinite(buffer.length) && buffer.length > 0 ? Math.floor(buffer.length) : 0;
  const channels = Number.isFinite(buffer.numberOfChannels) && buffer.numberOfChannels > 0
    ? Math.floor(buffer.numberOfChannels)
    : 0;
  const durationSec = Number.isFinite(buffer.duration) && buffer.duration > 0
    ? buffer.duration
    : srcLen > 0
      ? srcLen / srcSr
      : 0;

  const safeTargetSr =
    Number.isFinite(targetSampleRate) && targetSampleRate >= 2000
      ? Math.round(targetSampleRate)
      : TARGET_ANALYSIS_SR;

  if (srcLen <= 0 || channels <= 0) {
    return {
      mid: new Float32Array(0),
      side: null,
      sampleRate: safeTargetSr,
      durationSec: 0,
      totalBytes: 0,
    };
  }

  const outSr = srcSr <= safeTargetSr ? srcSr : safeTargetSr;
  const ratio = srcSr / outSr;
  const outLen = Math.max(1, Math.floor(srcLen / ratio));
  const isStereo = channels >= 2;

  const mid = new Float32Array(outLen);
  const side = isStereo ? new Float32Array(outLen) : null;

  const chunkCap = Math.min(DOWNSAMPLE_CHUNK_FRAMES, srcLen);
  const scratchL = new Float32Array(chunkCap);
  const scratchR = isStereo ? new Float32Array(chunkCap) : null;

  let loadedStart = -1;
  let loadedEnd = 0;

  const ensureLoaded = (frameIndex: number): void => {
    if (frameIndex >= loadedStart && frameIndex < loadedEnd) return;
    const len = Math.min(chunkCap, srcLen - frameIndex);
    const viewL = len === chunkCap ? scratchL : scratchL.subarray(0, len);
    buffer.copyFromChannel(viewL, 0, frameIndex);
    if (scratchR !== null) {
      const viewR = len === chunkCap ? scratchR : scratchR.subarray(0, len);
      buffer.copyFromChannel(viewR, 1, frameIndex);
    }
    loadedStart = frameIndex;
    loadedEnd = frameIndex + len;
  };

  for (let k = 0; k < outLen; k++) {
    const startF = Math.floor(k * ratio);
    const endF = Math.max(startF + 1, Math.min(srcLen, Math.floor((k + 1) * ratio)));
    const count = endF - startF;

    let sumM = 0;
    let sumS = 0;
    let cursor = startF;

    while (cursor < endF) {
      ensureLoaded(cursor);
      const segEnd = endF < loadedEnd ? endF : loadedEnd;
      let idx = cursor - loadedStart;
      const segLen = segEnd - cursor;

      if (scratchR !== null) {
        for (let s = 0; s < segLen; s++) {
          const l = scratchL[idx] ?? 0;
          const r = scratchR[idx] ?? 0;
          sumM += 0.5 * (l + r);
          sumS += 0.5 * (l - r);
          idx++;
        }
      } else {
        for (let s = 0; s < segLen; s++) {
          sumM += scratchL[idx] ?? 0;
          idx++;
        }
      }
      cursor = segEnd;
    }

    const invCount = 1 / count;
    mid[k] = sumM * invCount;
    if (side !== null) {
      side[k] = sumS * invCount;
    }
  }

  const totalBytes = mid.byteLength + (side !== null ? side.byteLength : 0);
  return {
    mid,
    side,
    sampleRate: outSr,
    durationSec,
    totalBytes,
  };
}

// ---------------------------------------------------------------------------
// 2. Cached Real Radix-2 FFT (N = 1024)
// ---------------------------------------------------------------------------

/**
 * Core iterative Radix-2 Cooley-Tukey FFT on bit-reversed `outRe`/`outIm` (N = 1024).
 * Zero allocations; branch-free TypedArray inner loop.
 */
function runRadix2Butterflies(outRe: Float32Array, outIm: Float32Array): void {
  for (let len = 2; len <= FFT_SIZE; len <<= 1) {
    const half = len >> 1;
    const tableStep = FFT_SIZE / len;
    for (let i = 0; i < FFT_SIZE; i += len) {
      for (let j = 0; j < half; j++) {
        const twIdx = j * tableStep;
        const wRe = TWIDDLE_COS_1024[twIdx];
        const wIm = TWIDDLE_SIN_1024[twIdx];

        const evenIdx = i + j;
        const oddIdx = evenIdx + half;
        const oRe = outRe[oddIdx];
        const oIm = outIm[oddIdx];

        const tRe = wRe * oRe - wIm * oIm;
        const tIm = wRe * oIm + wIm * oRe;

        const eRe = outRe[evenIdx];
        const eIm = outIm[evenIdx];

        outRe[oddIdx] = eRe - tRe;
        outIm[oddIdx] = eIm - tIm;
        outRe[evenIdx] = eRe + tRe;
        outIm[evenIdx] = eIm + tIm;
      }
    }
  }
}

/**
 * Computes 1024-pt real Hann-windowed Radix-2 FFT into reusable `outRe`/`outIm` buffers
 * and populates one-sided power spectrum `outPower[0..512]`. Zero allocations.
 */
export function fftRealRadix2(
  samples: Float32Array,
  offset: number,
  outRe: Float32Array,
  outIm: Float32Array,
  outPower: Float32Array
): void {
  const sampleLen = samples.length;
  for (let i = 0; i < FFT_SIZE; i++) {
    const rev = BIT_REV_1024[i];
    const srcIdx = offset + i;
    outRe[rev] = (srcIdx < sampleLen ? samples[srcIdx] : 0) * HANN_1024[i];
    outIm[rev] = 0;
  }

  runRadix2Butterflies(outRe, outIm);

  for (let k = 0; k < SPECTRUM_BINS; k++) {
    const re = outRe[k];
    const im = outIm[k];
    outPower[k] = re * re + im * im;
  }
}

/**
 * Computes TWO 1024-pt real FFTs (`mid` + `side`) in a SINGLE complex FFT pass using
 * exact Hermitian symmetry (`z[n] = m[n] + j*s[n]`), cutting stereo FFT CPU in half.
 */
function fftDualRealRadix2(
  midSamples: Float32Array,
  sideSamples: Float32Array,
  offset: number,
  outRe: Float32Array,
  outIm: Float32Array,
  outMidPower: Float32Array,
  outSidePower: Float32Array
): void {
  const sampleLen = midSamples.length;
  for (let i = 0; i < FFT_SIZE; i++) {
    const rev = BIT_REV_1024[i];
    const srcIdx = offset + i;
    const h = HANN_1024[i];
    if (srcIdx < sampleLen) {
      outRe[rev] = midSamples[srcIdx] * h;
      outIm[rev] = sideSamples[srcIdx] * h;
    } else {
      outRe[rev] = 0;
      outIm[rev] = 0;
    }
  }

  runRadix2Butterflies(outRe, outIm);

  // DC (k = 0) and Nyquist (k = N/2) bins
  const dcM = outRe[0];
  const dcS = outIm[0];
  outMidPower[0] = dcM * dcM;
  outSidePower[0] = dcS * dcS;

  const nyqM = outRe[HALF_FFT];
  const nyqS = outIm[HALF_FFT];
  outMidPower[HALF_FFT] = nyqM * nyqM;
  outSidePower[HALF_FFT] = nyqS * nyqS;

  for (let k = 1; k < HALF_FFT; k++) {
    const nk = FFT_SIZE - k;
    const zr = outRe[k];
    const zi = outIm[k];
    const znr = outRe[nk];
    const zni = outIm[nk];

    const mRe = 0.5 * (zr + znr);
    const mIm = 0.5 * (zi - zni);
    const sRe = 0.5 * (zi + zni);
    const sIm = 0.5 * (znr - zr);

    outMidPower[k] = mRe * mRe + mIm * mIm;
    outSidePower[k] = sRe * sRe + sIm * sIm;
  }
}

// ---------------------------------------------------------------------------
// 3. Zero-Phase 2.5–6.5 Hz Syllabic Vocal Modulation (`filtfilt`)
// ---------------------------------------------------------------------------

/**
 * Applies a 2nd-order Butterworth bandpass filter (2.5–6.5 Hz) forward and backward
 * (`filtfilt`, zero phase shift) to the formant amplitude envelope and normalizes by mean envelope.
 */
export function computeZeroPhaseBandpass4Hz(
  formEnv: Float32Array,
  frameRateHz: number
): Float32Array {
  const n = formEnv.length;
  const mod4Hz = new Float32Array(n);
  if (n < 8 || !Number.isFinite(frameRateHz) || frameRateHz <= 14) {
    return mod4Hz;
  }

  let envSum = 0;
  for (let i = 0; i < n; i++) envSum += formEnv[i] ?? 0;
  const meanEnv = envSum / n;
  if (meanEnv <= 1e-12) {
    return mod4Hz;
  }

  // 2nd-order constant-0dB-peak Butterworth-Q bandpass covering [2.5 .. 6.5 Hz]
  const fLow = 2.5;
  const fHigh = Math.min(6.5, frameRateHz * 0.44);
  const f0 = Math.sqrt(fLow * fHigh);
  const bw = Math.max(0.5, fHigh - fLow);
  const q = f0 / bw;
  const w0 = (2 * Math.PI * f0) / frameRateHz;
  const sinW = Math.sin(w0);
  const cosW = Math.cos(w0);
  const alpha = sinW / (2 * q);
  const a0 = 1 + alpha;

  const b0 = alpha / a0;
  const b1 = 0;
  const b2 = -alpha / a0;
  const a1 = (-2 * cosW) / a0;
  const a2 = (1 - alpha) / a0;

  // Forward pass (DC-centered envelope prevents edge transient spike)
  const fwd = new Float32Array(n);
  let x1 = 0;
  let x2 = 0;
  let y1 = 0;
  let y2 = 0;
  for (let i = 0; i < n; i++) {
    const x0 = (formEnv[i] ?? 0) - meanEnv;
    const y0 = b0 * x0 + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2;
    fwd[i] = y0;
    x2 = x1;
    x1 = x0;
    y2 = y1;
    y1 = y0;
  }

  // Backward pass (zero-phase filtfilt)
  x1 = 0;
  x2 = 0;
  y1 = 0;
  y2 = 0;
  const invMean = 1 / (meanEnv + EPS);
  for (let i = n - 1; i >= 0; i--) {
    const x0 = fwd[i] ?? 0;
    const y0 = b0 * x0 + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2;
    x2 = x1;
    x1 = x0;
    y2 = y1;
    y1 = y0;
    mod4Hz[i] = Math.min(3.0, Math.abs(y0) * invMean);
  }

  return mod4Hz;
}

// ---------------------------------------------------------------------------
// 4. Multi-Harmonic BPM & Beat-Offset Estimator (70–175 BPM)
// ---------------------------------------------------------------------------

export function estimateBpmAndBeatOffset(
  flux: Float32Array,
  subFlux: Float32Array,
  frameRateHz: number,
  sampleRate: number
): BpmBeatEstimate {
  const n = flux.length;
  if (n < 32 || !Number.isFinite(frameRateHz) || frameRateHz <= 0) {
    return { bpm: 124, bpmConfidence: 0, beatOffsetSec: 0 };
  }

  let maxFlux = 0;
  let maxSubFlux = 0;
  for (let i = 0; i < n; i++) {
    const f = flux[i] ?? 0;
    const sf = subFlux[i] ?? 0;
    if (f > maxFlux) maxFlux = f;
    if (sf > maxSubFlux) maxSubFlux = sf;
  }

  if (maxFlux <= 1e-12 && maxSubFlux <= 1e-12) {
    return { bpm: 124, bpmConfidence: 0, beatOffsetSec: 0 };
  }

  const invFlux = maxFlux > 1e-12 ? 1 / maxFlux : 0;
  const invSub = maxSubFlux > 1e-12 ? 1 / maxSubFlux : 0;

  // Build combined onset curve emphasizing kick/sub transients
  const rawOnset = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    rawOnset[i] = 0.65 * (subFlux[i] ?? 0) * invSub + 0.35 * (flux[i] ?? 0) * invFlux;
  }

  // Subtract local moving average + half-wave rectify
  const radius = Math.max(3, Math.round(0.35 * frameRateHz));
  const prefix = new Float64Array(n + 1);
  for (let i = 0; i < n; i++) {
    prefix[i + 1] = (prefix[i] ?? 0) + (rawOnset[i] ?? 0);
  }

  const onset = new Float32Array(n);
  let onsetEnergy = 0;
  for (let i = 0; i < n; i++) {
    const lo = i - radius > 0 ? i - radius : 0;
    const hi = i + radius + 1 < n ? i + radius + 1 : n;
    const localMean = ((prefix[hi] ?? 0) - (prefix[lo] ?? 0)) / Math.max(1, hi - lo);
    const v = (rawOnset[i] ?? 0) - localMean;
    if (v > 0) {
      onset[i] = v;
      onsetEnergy += v * v;
    }
  }

  if (onsetEnergy <= 1e-12) {
    return { bpm: 124, bpmConfidence: 0, beatOffsetSec: 0 };
  }

  // Autocorrelation up to 16 beats at 70 BPM for sub-0.2 BPM fractional precision
  const maxLag = Math.min(n - 2, Math.ceil((16 * frameRateHz * 60) / 70) + 2);
  const acf = new Float32Array(maxLag + 1);
  const invEnergy = 1 / onsetEnergy;

  for (let lag = 1; lag <= maxLag; lag++) {
    const limit = n - lag;
    let sum = 0;
    for (let i = 0; i < limit; i++) {
      sum += (onset[i] ?? 0) * (onset[i + lag] ?? 0);
    }
    acf[lag] = (sum * invEnergy) * (n / Math.max(1, limit));
  }

  const sampleAcf = (lagF: number): number => {
    if (lagF < 1 || lagF >= maxLag) return 0;
    const i0 = Math.floor(lagF);
    const frac = lagF - i0;
    return (acf[i0] ?? 0) * (1 - frac) + (acf[i0 + 1] ?? 0) * frac;
  };

  // Evaluate 70..175 BPM at 0.5 BPM resolution with multi-beat harmonic comb
  const minBpm = 70;
  const maxBpm = 175;
  const stepBpm = 0.5;
  const numCandidates = Math.floor((maxBpm - minBpm) / stepBpm) + 1;
  const scores = new Float32Array(numCandidates);
  const harmonicMults: readonly number[] = [1, 2, 3, 4, 8, 12, 16];
  const harmonicWeights: readonly number[] = [0.24, 0.24, 0.1, 0.2, 0.12, 0.05, 0.05];

  let bestIdx = 0;
  let bestScore = -1;

  for (let c = 0; c < numCandidates; c++) {
    const bpm = minBpm + c * stepBpm;
    const beatFrames = (frameRateHz * 60) / bpm;

    let comb = 0;
    let wSum = 0;
    for (let h = 0; h < harmonicMults.length; h++) {
      const lagF = beatFrames * (harmonicMults[h] ?? 1);
      if (lagF < maxLag) {
        const w = harmonicWeights[h] ?? 0;
        comb += w * sampleAcf(lagF);
        wSum += w;
      }
    }
    const baseScore = wSum > 0 ? comb / wSum : 0;

    // Gentle octave-disambiguation prior centered around 124 BPM
    const logDist = Math.log2(bpm / 124);
    const prior = 0.88 + 0.12 * Math.exp(-0.5 * (logDist / 0.55) * (logDist / 0.55));
    const total = baseScore * prior;
    scores[c] = total;

    if (total > bestScore) {
      bestScore = total;
      bestIdx = c;
    }
  }

  // Parabolic interpolation around peak for fractional BPM precision
  let refinedBpm = minBpm + bestIdx * stepBpm;
  if (bestIdx > 0 && bestIdx < numCandidates - 1) {
    const yL = scores[bestIdx - 1] ?? 0;
    const yC = scores[bestIdx] ?? 0;
    const yR = scores[bestIdx + 1] ?? 0;
    const denom = yL - 2 * yC + yR;
    if (Math.abs(denom) > 1e-12) {
      const delta = clamp(0.5 * (yL - yR) / denom, -0.5, 0.5);
      refinedBpm += delta * stepBpm;
    }
  }
  refinedBpm = Math.round(clamp(refinedBpm, minBpm, maxBpm) * 100) / 100;

  // Confidence from peak vs median score
  const sortedScores = Array.from(scores).sort((a, b) => a - b);
  const medianScore = sortedScores[Math.floor(sortedScores.length * 0.5)] ?? 0;
  const bpmConfidence =
    bestScore > 1e-6 ? clamp((bestScore - medianScore) / (bestScore + EPS), 0, 1) : 0;

  // Beat phase offset in [0, 60 / bpm) by maximizing beat comb energy
  const beatSec = 60 / refinedBpm;
  const beatFrames = (frameRateHz * 60) / refinedBpm;
  const phaseSteps = 64;
  let bestPhaseFrames = 0;
  let bestPhaseScore = -1;

  for (let p = 0; p < phaseSteps; p++) {
    const phi = (p / phaseSteps) * beatFrames;
    let sum = 0;
    let count = 0;
    for (let pos = phi; pos < n - 1; pos += beatFrames) {
      const i0 = Math.floor(pos);
      const frac = pos - i0;
      sum += (onset[i0] ?? 0) * (1 - frac) + (onset[i0 + 1] ?? 0) * frac;
      count++;
    }
    const mean = count > 0 ? sum / count : 0;
    if (mean > bestPhaseScore) {
      bestPhaseScore = mean;
      bestPhaseFrames = phi;
    }
  }

  // Frame index 0 corresponds to center of first FFT hop; clamp cleanly into [0, beatSec)
  const rawOffsetSec = (bestPhaseFrames * HOP_SIZE) / Math.max(1, sampleRate);
  const beatOffsetSec = Math.round(clamp(rawOffsetSec % beatSec, 0, beatSec - 1e-4) * 10000) / 10000;

  return {
    bpm: refinedBpm,
    bpmConfidence: Math.round(bpmConfidence * 1000) / 1000,
    beatOffsetSec,
  };
}

// ---------------------------------------------------------------------------
// 5. Compact 3-Band Waveform Mipmap (Uint8Array, 3.6–7.2 KiB)
// ---------------------------------------------------------------------------

function computePercentileFloat(arr: Float32Array, len: number, pct: number): number {
  if (len <= 0) return 0;
  const copy = new Float32Array(len);
  for (let i = 0; i < len; i++) {
    const v = arr[i] ?? 0;
    copy[i] = Number.isFinite(v) && v >= 0 ? v : 0;
  }
  copy.sort();
  const idx = Math.min(len - 1, Math.max(0, Math.floor((len - 1) * pct)));
  return copy[idx] ?? 0;
}

export function buildWaveformMipmap3Band(
  subE: Float32Array,
  midFormE: Float32Array,
  sideFormE: Float32Array,
  hiE: Float32Array,
  durationSec: number
): WaveformMipmap3Band {
  const safeDur = Number.isFinite(durationSec) && durationSec > 0 ? durationSec : 0;
  const columns =
    safeDur <= 300 ? 1200 : Math.min(2400, Math.max(1200, Math.round(safeDur * 4)));
  const bands = new Uint8Array(columns * 3);
  const numFrames = subE.length;

  if (numFrames <= 0 || safeDur <= 0) {
    return { columns, durationSec: safeDur, bands };
  }

  const lowCol = new Float32Array(columns);
  const midCol = new Float32Array(columns);
  const hiCol = new Float32Array(columns);

  for (let c = 0; c < columns; c++) {
    const f0 = Math.floor((c * numFrames) / columns);
    const f1 = Math.max(f0 + 1, Math.min(numFrames, Math.floor(((c + 1) * numFrames) / columns)));
    let peakL = 0;
    let peakM = 0;
    let peakH = 0;
    for (let t = f0; t < f1; t++) {
      const l = Math.sqrt(Math.max(0, subE[t] ?? 0));
      const m = Math.sqrt(Math.max(0, (midFormE[t] ?? 0) + (sideFormE[t] ?? 0)));
      const h = Math.sqrt(Math.max(0, hiE[t] ?? 0));
      if (l > peakL) peakL = l;
      if (m > peakM) peakM = m;
      if (h > peakH) peakH = h;
    }
    lowCol[c] = peakL;
    midCol[c] = peakM;
    hiCol[c] = peakH;
  }

  const p98L = computePercentileFloat(lowCol, columns, 0.98);
  const p98M = computePercentileFloat(midCol, columns, 0.98);
  const p98H = computePercentileFloat(hiCol, columns, 0.98);

  const quantize = (val: number, p98: number): number => {
    if (p98 <= 1e-12 || !Number.isFinite(val) || val <= 0) return 0;
    const norm = val / p98;
    // Soft compression preserving transient punch into [0..255]
    const compressed = Math.tanh(norm * 0.92) / Math.tanh(0.92);
    return Math.round(clamp(compressed, 0, 1) * 255);
  };

  for (let c = 0; c < columns; c++) {
    const base = c * 3;
    bands[base] = quantize(lowCol[c] ?? 0, p98L);
    bands[base + 1] = quantize(midCol[c] ?? 0, p98M);
    bands[base + 2] = quantize(hiCol[c] ?? 0, p98H);
  }

  return { columns, durationSec: safeDur, bands };
}

// ---------------------------------------------------------------------------
// 6. Camelot Key Estimation (Krumhansl-Schmuckler)
// ---------------------------------------------------------------------------

function estimateCamelotKey(chromaSum: Float64Array): { camelotKey: string; keyConfidence: number } {
  let total = 0;
  for (let i = 0; i < 12; i++) total += chromaSum[i] ?? 0;
  if (total <= 1e-12) {
    return { camelotKey: '8A', keyConfidence: 0 };
  }

  const mean = total / 12;
  const centered = new Float64Array(12);
  let sq = 0;
  for (let i = 0; i < 12; i++) {
    const d = (chromaSum[i] ?? 0) - mean;
    centered[i] = d;
    sq += d * d;
  }
  if (sq <= 1e-12) {
    return { camelotKey: '8A', keyConfidence: 0 };
  }
  const invNorm = 1 / Math.sqrt(sq);
  for (let i = 0; i < 12; i++) centered[i] *= invNorm;

  let bestCorr = -2;
  let secondCorr = -2;
  let bestKey = '8A';

  for (let tonic = 0; tonic < 12; tonic++) {
    let majDot = 0;
    let minDot = 0;
    for (let i = 0; i < 12; i++) {
      const c = centered[(tonic + i) % 12] ?? 0;
      majDot += c * (KS_MAJOR_NORM[i] ?? 0);
      minDot += c * (KS_MINOR_NORM[i] ?? 0);
    }

    if (majDot > bestCorr) {
      secondCorr = bestCorr;
      bestCorr = majDot;
      bestKey = CAMELOT_MAJOR[tonic] ?? '8B';
    } else if (majDot > secondCorr) {
      secondCorr = majDot;
    }

    if (minDot > bestCorr) {
      secondCorr = bestCorr;
      bestCorr = minDot;
      bestKey = CAMELOT_MINOR[tonic] ?? '8A';
    } else if (minDot > secondCorr) {
      secondCorr = minDot;
    }
  }

  const margin = Math.max(0, bestCorr - secondCorr);
  const confidence = clamp(bestCorr * 0.7 + margin * 1.2, 0, 1);
  return {
    camelotKey: bestKey,
    keyConfidence: Math.round(confidence * 1000) / 1000,
  };
}

// ---------------------------------------------------------------------------
// 7. Foote Gaussian Checkerboard Novelty & Bar-Synchronous Phrase Selection
// ---------------------------------------------------------------------------

function buildFooteKernel(halfSize: number): Float32Array {
  const size = halfSize * 2 + 1;
  const kernel = new Float32Array(size * size);
  const sigma = halfSize / 2;
  const twoSigmaSq = 2 * sigma * sigma;
  let absSum = 0;

  for (let dr = -halfSize; dr <= halfSize; dr++) {
    for (let dc = -halfSize; dc <= halfSize; dc++) {
      let sign = 0;
      if ((dr < 0 && dc < 0) || (dr > 0 && dc > 0)) {
        sign = 1;
      } else if (dr !== 0 && dc !== 0) {
        sign = -1;
      }
      const g = Math.exp(-(dr * dr + dc * dc) / twoSigmaSq);
      const val = sign * g;
      kernel[(dr + halfSize) * size + (dc + halfSize)] = val;
      absSum += Math.abs(val);
    }
  }

  if (absSum > 0) {
    const inv = 1 / absSum;
    for (let i = 0; i < kernel.length; i++) kernel[i] *= inv;
  }
  return kernel;
}

const FOOTE_KERNEL_9X9 = buildFooteKernel(FOOTE_KERNEL_HALF_BARS);

function meanRange(arr: Float32Array, start: number, count: number): number {
  const s = Math.max(0, start);
  const e = Math.min(arr.length, start + count);
  if (e <= s) return 0;
  let sum = 0;
  for (let i = s; i < e; i++) sum += arr[i] ?? 0;
  return sum / (e - s);
}

/**
 * Computes linear regression slope across `count` consecutive bars (`count >= 2`),
 * multiplied by `(count - 1)` to yield net rise across the segment.
 */
function segmentRise(arr: Float32Array, start: number, count: number): number {
  const s = Math.max(0, start);
  const e = Math.min(arr.length, start + count);
  const n = e - s;
  if (n < 2) return 0;
  const xMean = (n - 1) * 0.5;
  let ySum = 0;
  for (let i = 0; i < n; i++) ySum += arr[s + i] ?? 0;
  const yMean = ySum / n;

  let num = 0;
  let den = 0;
  for (let i = 0; i < n; i++) {
    const dx = i - xMean;
    num += dx * ((arr[s + i] ?? 0) - yMean);
    den += dx * dx;
  }
  if (den <= 1e-12) return 0;
  const slopePerBar = num / den;
  return slopePerBar * (n - 1);
}

function buildFallbackShortSlots(
  durationSec: number,
  barSec: number,
  beatOffsetSec: number
): readonly [PhraseSlot, PhraseSlot, PhraseSlot, PhraseSlot] {
  const safeDur = Number.isFinite(durationSec) && durationSec > 0 ? durationSec : 0;
  const safeBar = Number.isFinite(barSec) && barSec > 0.1 ? barSec : 2.0;
  const segDur = safeDur > 0 ? safeDur / 4 : 0;

  const makeSlot = (slotIndex: 0 | 1 | 2 | 3, archetype: PhraseArchetype): PhraseSlot => {
    const startSec = Math.round(clamp(slotIndex * segDur, 0, safeDur) * 1000) / 1000;
    const endSec = Math.round(clamp((slotIndex + 1) * segDur, startSec, safeDur) * 1000) / 1000;
    const startBar = Math.max(0, Math.floor(Math.max(0, startSec - beatOffsetSec) / safeBar));
    const bars = Math.max(1, Math.min(DEFAULT_PHRASE_BARS, Math.round((endSec - startSec) / safeBar) || 1));
    const endBar = startBar + bars;
    const label = PHRASE_ARCHETYPE_LABELS[archetype];
    const candidate: PhraseCandidate = {
      id: `${archetype}-b${startBar}`,
      archetype,
      label,
      startSec,
      endSec,
      startBar,
      endBar,
      bars,
      score: 0,
      vocalModulation4Hz: 0,
      noveltyPeak: 0,
      chromaRepeatScore: 0,
    };
    return {
      slotIndex,
      archetype,
      label,
      startSec,
      endSec,
      startBar,
      endBar,
      bars,
      score: 0,
      isPinned: false,
      pinnedId: null,
      pinnedBytes: 0,
      triggerMode: 'latch',
      state: 'ready',
      alternatives: [candidate],
    };
  };

  return [
    makeSlot(0, 'vocal'),
    makeSlot(1, 'hook'),
    makeSlot(2, 'riser'),
    makeSlot(3, 'groove'),
  ];
}

// ---------------------------------------------------------------------------
// 8. Main Pure MIR Analysis Entrypoint (`analyzeMirPhrases`)
// ---------------------------------------------------------------------------

export function analyzeMirPhrases(input: AnalyzeMirPhrasesInput): TrackAnalysisResult {
  const t0 = nowMs();
  const sampleRate =
    Number.isFinite(input.sampleRate) && input.sampleRate > 0 ? input.sampleRate : TARGET_ANALYSIS_SR;
  const mid = input.mid;
  const side = input.side && input.side.length === mid.length ? input.side : null;
  const durationSec =
    Number.isFinite(input.durationSec) && input.durationSec > 0
      ? input.durationSec
      : mid.length / sampleRate;

  const numFrames = mid.length >= FFT_SIZE ? Math.floor((mid.length - FFT_SIZE) / HOP_SIZE) + 1 : 0;
  const frameRateHz = sampleRate / HOP_SIZE;

  // Handle empty / degenerate audio gracefully
  if (numFrames < 4 || durationSec <= 0) {
    const fallbackBpm =
      typeof input.knownBpm === 'number' && Number.isFinite(input.knownBpm) && input.knownBpm > 0
        ? input.knownBpm
        : 124;
    const barDurationSec = (4 * 60) / fallbackBpm;
    const beatOffsetSec =
      typeof input.knownBeatOffsetSec === 'number' && Number.isFinite(input.knownBeatOffsetSec)
        ? Math.max(0, input.knownBeatOffsetSec)
        : 0;
    const waveform = buildWaveformMipmap3Band(
      new Float32Array(0),
      new Float32Array(0),
      new Float32Array(0),
      new Float32Array(0),
      durationSec
    );
    return {
      trackId: input.trackId,
      signature: input.signature,
      schemaVersion: MIR_ANALYSIS_SCHEMA_VERSION,
      durationSec,
      sampleRate,
      bpm: fallbackBpm,
      bpmConfidence: 0,
      beatOffsetSec,
      firstDownbeatSec: beatOffsetSec,
      barDurationSec,
      numBars: 0,
      camelotKey: '8A',
      keyConfidence: 0,
      integratedLufs: -60,
      autoGainDb: 0,
      truePeakDbfs: -96,
      phraseSlots: buildFallbackShortSlots(durationSec, barDurationSec, beatOffsetSec),
      waveform,
      analysisTimeMs: Math.max(0, nowMs() - t0),
      ssmBytes: 0,
    };
  }

  // Precompute frequency masks and bin -> pitch-class lookup table
  const binHz = sampleRate / FFT_SIZE;
  const binFreqs = new Float32Array(SPECTRUM_BINS);
  const chromaBinMap = new Int8Array(SPECTRUM_BINS);
  const timbreBinMap = new Int8Array(SPECTRUM_BINS);
  chromaBinMap.fill(-1);
  timbreBinMap.fill(-1);

  const subBinStart = Math.max(1, Math.floor(40 / binHz));
  const subBinEnd = Math.min(HALF_FFT, Math.ceil(200 / binHz));
  const formBinStart = Math.max(1, Math.floor(300 / binHz));
  const formBinEnd = Math.min(HALF_FFT, Math.ceil(3400 / binHz));
  const hiBinStart = Math.max(1, Math.floor(3400 / binHz));
  const hiBinEnd = Math.min(HALF_FFT, Math.ceil(5400 / binHz));

  for (let k = 0; k < SPECTRUM_BINS; k++) {
    const f = k * binHz;
    binFreqs[k] = f;
    if (f >= 110 && f <= 2000) {
      const midi = Math.round(69 + 12 * Math.log2(f / 440));
      chromaBinMap[k] = ((midi % 12) + 12) % 12;
    }
    for (let band = 0; band < 6; band++) {
      const lo = TIMBRE_EDGES_HZ[band] ?? 0;
      const hi = TIMBRE_EDGES_HZ[band + 1] ?? 0;
      if (f >= lo && f < hi) {
        timbreBinMap[k] = band;
        break;
      }
    }
  }

  // Single-pass per-frame feature buffers
  const rms = new Float32Array(numFrames);
  const centroid = new Float32Array(numFrames);
  const flux = new Float32Array(numFrames);
  const subFlux = new Float32Array(numFrames);
  const subE = new Float32Array(numFrames);
  const hiE = new Float32Array(numFrames);
  const midFormE = new Float32Array(numFrames);
  const sideFormE = new Float32Array(numFrames);
  const totE = new Float32Array(numFrames);
  const midDom = new Float32Array(numFrames);
  const formShare = new Float32Array(numFrames);
  const tonality = new Float32Array(numFrames);
  const formEnv = new Float32Array(numFrames);
  const chroma = new Float32Array(numFrames * 12);
  const timbre = new Float32Array(numFrames * 6);

  // Reusable per-frame FFT scratch (zero allocations inside loop)
  const fftRe = new Float32Array(FFT_SIZE);
  const fftIm = new Float32Array(FFT_SIZE);
  const pMid = new Float32Array(SPECTRUM_BINS);
  const pSide = new Float32Array(SPECTRUM_BINS);
  const prevMag = new Float32Array(SPECTRUM_BINS);
  const bandPowerScratch = new Float64Array(6);
  const chromaSumGlobal = new Float64Array(12);

  // Power normalization factor so full-scale sine yields ~1.0 band power before log1p(100 * p)
  const invPowerScale = 1 / (FFT_SIZE * FFT_SIZE * 0.0625);
  const formantCount = Math.max(1, formBinEnd - formBinStart + 1);

  let globalPowerSum = 0;
  let globalPeakAbs = 0;

  for (let t = 0; t < numFrames; t++) {
    const offset = t * HOP_SIZE;

    // Time-domain frame RMS & peak
    let sqSum = 0;
    if (side !== null) {
      for (let i = 0; i < FFT_SIZE; i++) {
        const m = mid[offset + i];
        const s = side[offset + i];
        sqSum += m * m + s * s;
        const aL = Math.abs(m + s);
        const aR = Math.abs(m - s);
        if (aL > globalPeakAbs) globalPeakAbs = aL;
        if (aR > globalPeakAbs) globalPeakAbs = aR;
      }
    } else {
      for (let i = 0; i < FFT_SIZE; i++) {
        const m = mid[offset + i];
        sqSum += m * m;
        const a = Math.abs(m);
        if (a > globalPeakAbs) globalPeakAbs = a;
      }
    }
    const frameMeanSq = sqSum / FFT_SIZE;
    globalPowerSum += frameMeanSq;
    rms[t] = Math.sqrt(frameMeanSq);

    // Single complex FFT computes both Mid and Side spectra simultaneously when stereo
    if (side !== null) {
      fftDualRealRadix2(mid, side, offset, fftRe, fftIm, pMid, pSide);
    } else {
      fftRealRadix2(mid, offset, fftRe, fftIm, pMid);
    }

    bandPowerScratch[0] = 0;
    bandPowerScratch[1] = 0;
    bandPowerScratch[2] = 0;
    bandPowerScratch[3] = 0;
    bandPowerScratch[4] = 0;
    bandPowerScratch[5] = 0;
    let fSubE = 0;
    let fHiE = 0;
    let fMidFormE = 0;
    let fSideFormE = 0;
    let fTotE = 0;
    let fFlux = 0;
    let fSubFlux = 0;
    let magSum = 0;
    let weightedFreqSum = 0;
    let formLogSum = 0;

    const chromaBase = t * 12;

    for (let k = 1; k < SPECTRUM_BINS; k++) {
      const pm = pMid[k];
      const ps = side !== null ? pSide[k] : 0;
      const pt = pm + ps;
      const mag = Math.sqrt(pt);

      fTotE += pt;
      magSum += mag;
      weightedFreqSum += mag * binFreqs[k];

      const diff = mag - prevMag[k];
      if (diff > 0) {
        fFlux += diff;
        if (k >= subBinStart && k <= subBinEnd) {
          fSubFlux += diff;
        }
      }
      prevMag[k] = mag;

      if (k >= subBinStart && k <= subBinEnd) {
        fSubE += pt;
      }
      if (k >= formBinStart && k <= formBinEnd) {
        fMidFormE += pm;
        fSideFormE += ps;
        formLogSum += Math.log(pm + 1e-12);
      }
      if (k >= hiBinStart && k <= hiBinEnd) {
        fHiE += pt;
      }

      const pc = chromaBinMap[k];
      if (pc >= 0) {
        chroma[chromaBase + pc] += pt;
      }

      const tb = timbreBinMap[k];
      if (tb >= 0) {
        bandPowerScratch[tb] += pt;
      }
    }

    subE[t] = fSubE;
    hiE[t] = fHiE;
    midFormE[t] = fMidFormE;
    sideFormE[t] = fSideFormE;
    totE[t] = fTotE;
    flux[t] = t > 0 ? fFlux : 0;
    subFlux[t] = t > 0 ? fSubFlux : 0;
    centroid[t] = magSum > EPS ? weightedFreqSum / magSum : 0;
    midDom[t] = side !== null ? fMidFormE / (fMidFormE + fSideFormE + EPS) : 0.75;
    formShare[t] = (fMidFormE + fSideFormE) / (fTotE + EPS);
    formEnv[t] = Math.sqrt(fMidFormE);

    const arithFormMean = fMidFormE / formantCount;
    if (arithFormMean <= 1e-12) {
      tonality[t] = 0;
    } else {
      const geoMean = Math.exp(formLogSum / formantCount);
      const flatness = clamp(geoMean / (arithFormMean + EPS), 0, 1);
      tonality[t] = 1 - flatness;
    }

    const timbreBase = t * 6;
    for (let b = 0; b < 6; b++) {
      timbre[timbreBase + b] = Math.log1p(100 * (bandPowerScratch[b] ?? 0) * invPowerScale);
    }

    for (let pc = 0; pc < 12; pc++) {
      chromaSumGlobal[pc] = (chromaSumGlobal[pc] ?? 0) + (chroma[chromaBase + pc] ?? 0);
    }
  }

  // Zero-phase 4 Hz syllabic vocal modulation
  const mod4Hz = computeZeroPhaseBandpass4Hz(formEnv, frameRateHz);

  // BPM & Beat offset (use knownBpm when supplied, otherwise auto-estimate)
  const hasKnownBpm =
    typeof input.knownBpm === 'number' && Number.isFinite(input.knownBpm) && input.knownBpm >= 50 && input.knownBpm <= 220;
  const hasKnownOffset =
    typeof input.knownBeatOffsetSec === 'number' &&
    Number.isFinite(input.knownBeatOffsetSec) &&
    input.knownBeatOffsetSec >= 0;

  let bpm: number;
  let bpmConfidence: number;
  let beatOffsetSec: number;

  if (hasKnownBpm && hasKnownOffset) {
    bpm = input.knownBpm as number;
    bpmConfidence = 1;
    beatOffsetSec = input.knownBeatOffsetSec as number;
  } else {
    const est = estimateBpmAndBeatOffset(flux, subFlux, frameRateHz, sampleRate);
    bpm = hasKnownBpm ? (input.knownBpm as number) : est.bpm;
    bpmConfidence = hasKnownBpm ? 1 : est.bpmConfidence;
    beatOffsetSec = hasKnownOffset ? (input.knownBeatOffsetSec as number) : est.beatOffsetSec;
  }

  const barDurationSec = (4 * 60) / bpm;
  const numBars = Math.max(0, Math.floor((durationSec - beatOffsetSec + 1e-6) / barDurationSec));

  // Loudness / True-Peak / Key summaries
  const globalRms = Math.sqrt(globalPowerSum / Math.max(1, numFrames));
  const integratedLufs =
    globalRms > 1e-6 ? Math.round(clamp(20 * Math.log10(globalRms) - 0.691, -60, 0) * 100) / 100 : -60;
  const autoGainDb =
    globalRms > 1e-6 ? Math.round(clamp(-14 - integratedLufs, -12, 12) * 100) / 100 : 0;
  const truePeakDbfs =
    globalPeakAbs > 1e-6 ? Math.round(clamp(20 * Math.log10(globalPeakAbs), -96, 6) * 100) / 100 : -96;
  const { camelotKey, keyConfidence } = estimateCamelotKey(chromaSumGlobal);

  // Compact 3-band waveform mipmap (3.6–7.2 KiB)
  const waveform = buildWaveformMipmap3Band(subE, midFormE, sideFormE, hiE, durationSec);

  // Short-track graceful fallback (< 8 bars)
  if (numBars < 8) {
    return {
      trackId: input.trackId,
      signature: input.signature,
      schemaVersion: MIR_ANALYSIS_SCHEMA_VERSION,
      durationSec,
      sampleRate,
      bpm,
      bpmConfidence,
      beatOffsetSec,
      firstDownbeatSec: beatOffsetSec,
      barDurationSec,
      numBars,
      camelotKey,
      keyConfidence,
      integratedLufs,
      autoGainDb,
      truePeakDbfs,
      phraseSlots: buildFallbackShortSlots(durationSec, barDurationSec, beatOffsetSec),
      waveform,
      analysisTimeMs: Math.max(0, nowMs() - t0),
      ssmBytes: 0,
    };
  }

  // -------------------------------------------------------------------------
  // Bar-Synchronous Aggregation (1 vector = 1 bar in 4/4)
  // -------------------------------------------------------------------------
  const barChromaCentered = new Float32Array(numBars * 12);
  const barChromaContrast = new Float32Array(numBars);
  const barTimbre = new Float32Array(numBars * 6);
  const barRms = new Float32Array(numBars);
  const barCentroid = new Float32Array(numBars);
  const barFluxMean = new Float32Array(numBars);
  const barSubE = new Float32Array(numBars);
  const barHiE = new Float32Array(numBars);
  const barVocal = new Float32Array(numBars);
  const barMod4Hz = new Float32Array(numBars);

  const chromaScratch = new Float64Array(12);
  const timbreScratch = new Float64Array(6);

  for (let b = 0; b < numBars; b++) {
    const startSec = beatOffsetSec + b * barDurationSec;
    const endSec = startSec + barDurationSec;
    const f0 = Math.max(0, Math.min(numFrames - 1, Math.floor((startSec * sampleRate) / HOP_SIZE)));
    const f1 = Math.max(f0 + 1, Math.min(numFrames, Math.ceil((endSec * sampleRate) / HOP_SIZE)));
    const count = f1 - f0;
    const invCount = 1 / count;

    chromaScratch.fill(0);
    timbreScratch.fill(0);
    let sRms = 0;
    let sCent = 0;
    let sFlux = 0;
    let sSub = 0;
    let sHi = 0;
    let sMidDom = 0;
    let sTon = 0;
    let sFormShare = 0;
    let sMod4 = 0;

    for (let t = f0; t < f1; t++) {
      sRms += rms[t] ?? 0;
      sCent += centroid[t] ?? 0;
      sFlux += flux[t] ?? 0;
      sSub += subE[t] ?? 0;
      sHi += hiE[t] ?? 0;
      sMidDom += midDom[t] ?? 0;
      sTon += tonality[t] ?? 0;
      sFormShare += formShare[t] ?? 0;
      sMod4 += mod4Hz[t] ?? 0;

      const cBase = t * 12;
      for (let pc = 0; pc < 12; pc++) {
        chromaScratch[pc] = (chromaScratch[pc] ?? 0) + (chroma[cBase + pc] ?? 0);
      }
      const tBase = t * 6;
      for (let k = 0; k < 6; k++) {
        timbreScratch[k] = (timbreScratch[k] ?? 0) + (timbre[tBase + k] ?? 0);
      }
    }

    barRms[b] = sRms * invCount;
    barCentroid[b] = sCent * invCount;
    barFluxMean[b] = sFlux * invCount;
    barSubE[b] = sSub * invCount;
    barHiE[b] = sHi * invCount;

    const meanMidDom = sMidDom * invCount;
    const meanTon = sTon * invCount;
    const meanFormShare = sFormShare * invCount;
    const meanMod4 = sMod4 * invCount;
    barMod4Hz[b] = meanMod4;
    barVocal[b] = meanMidDom * meanTon * meanFormShare * meanMod4;

    // Bartsch & Wakefield centered L2-normalized chromagram + chroma contrast gate
    let cMean = 0;
    for (let pc = 0; pc < 12; pc++) {
      const avg = (chromaScratch[pc] ?? 0) * invCount;
      chromaScratch[pc] = avg;
      cMean += avg;
    }
    cMean /= 12;

    let varSum = 0;
    for (let pc = 0; pc < 12; pc++) {
      const d = (chromaScratch[pc] ?? 0) - cMean;
      varSum += d * d;
    }
    const cStd = Math.sqrt(varSum / 12);
    barChromaContrast[b] = cMean > 1e-12 ? cStd / (cMean + EPS) : 0;

    const cNorm = Math.sqrt(varSum);
    const outCBase = b * 12;
    if (cNorm > 1e-12) {
      const invCNorm = 1 / cNorm;
      for (let pc = 0; pc < 12; pc++) {
        barChromaCentered[outCBase + pc] = ((chromaScratch[pc] ?? 0) - cMean) * invCNorm;
      }
    }

    // L2-normalized 6-band timbre vector
    let tSq = 0;
    for (let k = 0; k < 6; k++) {
      const avg = (timbreScratch[k] ?? 0) * invCount;
      timbreScratch[k] = avg;
      tSq += avg * avg;
    }
    const tNorm = Math.sqrt(tSq);
    const outTBase = b * 6;
    if (tNorm > 1e-12) {
      const invTNorm = 1 / tNorm;
      for (let k = 0; k < 6; k++) {
        barTimbre[outTBase + k] = (timbreScratch[k] ?? 0) * invTNorm;
      }
    }
  }

  // -------------------------------------------------------------------------
  // Foote Gaussian Checkerboard Novelty on Bar-Synchronous Timbre SSM
  // -------------------------------------------------------------------------
  const ssmTimbre = new Float32Array(numBars * numBars);
  const ssmBytes = ssmTimbre.byteLength;

  for (let i = 0; i < numBars; i++) {
    const iBase = i * 6;
    ssmTimbre[i * numBars + i] = 1;
    for (let j = i + 1; j < numBars; j++) {
      const jBase = j * 6;
      let dot = 0;
      for (let k = 0; k < 6; k++) {
        dot += (barTimbre[iBase + k] ?? 0) * (barTimbre[jBase + k] ?? 0);
      }
      const sim = clamp(dot, 0, 1);
      ssmTimbre[i * numBars + j] = sim;
      ssmTimbre[j * numBars + i] = sim;
    }
  }

  const novelty = new Float32Array(numBars);
  const kHalf = FOOTE_KERNEL_HALF_BARS;
  const kSize = kHalf * 2 + 1;
  let maxNov = 0;

  for (let n = 0; n < numBars; n++) {
    let acc = 0;
    for (let dr = -kHalf; dr <= kHalf; dr++) {
      const r = n + dr;
      if (r < 0 || r >= numBars) continue;
      const rowOffset = r * numBars;
      const kRowOffset = (dr + kHalf) * kSize;
      for (let dc = -kHalf; dc <= kHalf; dc++) {
        const c = n + dc;
        if (c < 0 || c >= numBars) continue;
        acc += (ssmTimbre[rowOffset + c] ?? 0) * (FOOTE_KERNEL_9X9[kRowOffset + (dc + kHalf)] ?? 0);
      }
    }
    const v = acc > 0 ? acc : 0;
    novelty[n] = v;
    if (v > maxNov) maxNov = v;
  }

  if (maxNov > 1e-12) {
    const invMaxNov = 1 / maxNov;
    for (let n = 0; n < numBars; n++) {
      novelty[n] = (novelty[n] ?? 0) * invMaxNov;
    }
  }

  // -------------------------------------------------------------------------
  // Chroma Audio Thumbnailing (Müller) on Centered Chroma SSM
  // -------------------------------------------------------------------------
  const ssmChroma = new Float32Array(numBars * numBars);
  for (let i = 0; i < numBars; i++) {
    const iBase = i * 12;
    ssmChroma[i * numBars + i] = 1;
    for (let j = i + 1; j < numBars; j++) {
      const jBase = j * 12;
      let dot = 0;
      for (let pc = 0; pc < 12; pc++) {
        dot += (barChromaCentered[iBase + pc] ?? 0) * (barChromaCentered[jBase + pc] ?? 0);
      }
      const sim = clamp(dot, 0, 1);
      ssmChroma[i * numBars + j] = sim;
      ssmChroma[j * numBars + i] = sim;
    }
  }

  const maxPhraseStart = Math.max(0, numBars - DEFAULT_PHRASE_BARS);
  const repScore = new Float32Array(maxPhraseStart + 1);
  let maxRepScore = 0;

  for (let i = 0; i <= maxPhraseStart; i++) {
    const hc = meanRange(barChromaContrast, i, DEFAULT_PHRASE_BARS);
    if (hc < 0.25) {
      repScore[i] = 0;
      continue;
    }
    let matchCount = 0;
    let maxSim = 0;
    for (let j = 0; j <= maxPhraseStart; j++) {
      if (Math.abs(i - j) < MIN_PHRASE_SEPARATION_BARS) continue;
      let diagSum = 0;
      for (let step = 0; step < DEFAULT_PHRASE_BARS; step++) {
        diagSum += ssmChroma[(i + step) * numBars + (j + step)] ?? 0;
      }
      const diagSim = diagSum / DEFAULT_PHRASE_BARS;
      if (diagSim > 0.65) {
        matchCount++;
        if (diagSim > maxSim) maxSim = diagSim;
      }
    }
    if (matchCount > 0) {
      const val = maxSim * (1 + 0.15 * Math.log1p(matchCount)) * Math.min(1.5, hc);
      repScore[i] = val;
      if (val > maxRepScore) maxRepScore = val;
    }
  }

  // -------------------------------------------------------------------------
  // Percentile Normalization & 4-Archetype Scoring on 4-Bar Grid
  // -------------------------------------------------------------------------
  const p80Rms = Math.max(EPS, computePercentileFloat(barRms, numBars, 0.8));
  const p80Sub = Math.max(EPS, computePercentileFloat(barSubE, numBars, 0.8));
  const p80Hi = Math.max(EPS, computePercentileFloat(barHiE, numBars, 0.8));
  const p80Flux = Math.max(EPS, computePercentileFloat(barFluxMean, numBars, 0.8));
  const p90Voc = Math.max(EPS, computePercentileFloat(barVocal, numBars, 0.9));
  const meanCent = Math.max(100, meanRange(barCentroid, 0, numBars));

  const barGroove = new Float32Array(numBars);
  for (let b = 0; b < numBars; b++) {
    const subN = Math.min(1.5, (barSubE[b] ?? 0) / p80Sub);
    const hiN = Math.min(1.5, (barHiE[b] ?? 0) / p80Hi);
    const fluxN = Math.min(1.5, (barFluxMean[b] ?? 0) / p80Flux);
    const vocN = Math.min(1.5, (barVocal[b] ?? 0) / p90Voc);
    const vocPenalty = 1 / (1 + 2.5 * vocN);
    // Strong harmonic penalty separates clean percussive groove from harmonic chord choruses
    const harmExcess = Math.max(0, (barChromaContrast[b] ?? 0) - 0.35);
    const harmPenalty = 1 / (1 + 2.0 * harmExcess);
    barGroove[b] = Math.sqrt(Math.max(0, subN * hiN)) * fluxN * vocPenalty * harmPenalty;
  }

  // Skip extreme intro (b < 8) and outro (b > numBars - 8) when track has >= 24 bars
  const minCandidateBar = numBars >= 24 ? 8 : 0;
  const maxCandidateBar =
    numBars >= 24
      ? Math.min(maxPhraseStart, numBars - 8)
      : maxPhraseStart;

  interface ScoredBar {
    readonly startBar: number;
    readonly score: number;
    readonly vocalModulation4Hz: number;
    readonly noveltyPeak: number;
    readonly chromaRepeatScore: number;
  }

  const candidateLists: Record<PhraseArchetype, ScoredBar[]> = {
    vocal: [],
    hook: [],
    riser: [],
    groove: [],
  };

  const gridStep = numBars >= 16 ? DEFAULT_PHRASE_BARS : 2;
  for (let b = minCandidateBar; b <= maxCandidateBar; b += gridStep) {
    if (b + DEFAULT_PHRASE_BARS > numBars) break;

    const rmsMean = meanRange(barRms, b, DEFAULT_PHRASE_BARS);
    const rmsN = rmsMean / p80Rms;
    const novStart = novelty[b] ?? 0;
    const novEnd = b + DEFAULT_PHRASE_BARS < numBars ? (novelty[b + DEFAULT_PHRASE_BARS] ?? 0) : 0;
    const mod4Mean = meanRange(barMod4Hz, b, DEFAULT_PHRASE_BARS);
    const vocMean = meanRange(barVocal, b, DEFAULT_PHRASE_BARS);
    const hcMean = meanRange(barChromaContrast, b, DEFAULT_PHRASE_BARS);
    const repVal = repScore[b] ?? 0;

    // 1. ВОКАЛ
    const vocalScore = (vocMean / p90Voc) * (0.7 + 0.3 * novStart);

    // 2. ХУК (with graceful fallback for non-repeating tracks)
    const effectiveRep = maxRepScore > 1e-6 ? repVal : Math.min(1.5, hcMean);
    const hookScore = effectiveRep * rmsN * (0.6 + 0.4 * novStart);

    // 3. РАЗГОН (rising RMS + rising centroid + energy/sub drop impact + Foote novelty at drop)
    // Upward tension gate ensures flat quiet intros before a verse never outscore real filter/noise risers.
    const rmsRise = Math.max(0, segmentRise(barRms, b, DEFAULT_PHRASE_BARS) / p80Rms);
    const centRise = Math.max(0, segmentRise(barCentroid, b, DEFAULT_PHRASE_BARS) / meanCent);
    const riseTension = rmsRise + centRise;
    const nextBars = Math.min(DEFAULT_PHRASE_BARS, Math.max(0, numBars - (b + DEFAULT_PHRASE_BARS)));
    const nextRmsMean =
      nextBars > 0 ? meanRange(barRms, b + DEFAULT_PHRASE_BARS, nextBars) : rmsMean;
    const dropEnergyJump = Math.max(0, (nextRmsMean - rmsMean) / p80Rms);
    const curSubMean = meanRange(barSubE, b, DEFAULT_PHRASE_BARS);
    const nextSubMean =
      nextBars > 0 ? meanRange(barSubE, b + DEFAULT_PHRASE_BARS, nextBars) : curSubMean;
    const subDropJump = Math.max(0, (nextSubMean - curSubMean) / p80Sub);
    const riseGate = 0.2 + 0.8 * Math.min(1, riseTension / 0.25);
    const riserScore =
      (rmsRise + centRise + 1.5 * Math.max(dropEnergyJump, 0.75 * subDropJump) + 0.5 * novEnd) *
      riseGate;

    // 4. ГРУВ
    const grooveScore = meanRange(barGroove, b, DEFAULT_PHRASE_BARS);

    candidateLists.vocal.push({
      startBar: b,
      score: Number.isFinite(vocalScore) ? vocalScore : 0,
      vocalModulation4Hz: mod4Mean,
      noveltyPeak: novStart,
      chromaRepeatScore: repVal,
    });
    candidateLists.hook.push({
      startBar: b,
      score: Number.isFinite(hookScore) ? hookScore : 0,
      vocalModulation4Hz: mod4Mean,
      noveltyPeak: novStart,
      chromaRepeatScore: repVal,
    });
    candidateLists.riser.push({
      startBar: b,
      score: Number.isFinite(riserScore) ? riserScore : 0,
      vocalModulation4Hz: mod4Mean,
      noveltyPeak: novEnd,
      chromaRepeatScore: repVal,
    });
    candidateLists.groove.push({
      startBar: b,
      score: Number.isFinite(grooveScore) ? grooveScore : 0,
      vocalModulation4Hz: mod4Mean,
      noveltyPeak: novStart,
      chromaRepeatScore: repVal,
    });
  }

  for (const arch of ARCHETYPE_ORDER) {
    candidateLists[arch].sort((a, b) =>
      b.score !== a.score ? b.score - a.score : a.startBar - b.startBar
    );
  }

  // Deduplicated selection of 4 primary non-overlapping slots
  // Prioritize structurally anchored Hook -> Vocal -> Riser -> Groove
  const selectionPriority: readonly PhraseArchetype[] = ['hook', 'vocal', 'riser', 'groove'];
  const chosenPrimary = new Map<PhraseArchetype, ScoredBar>();

  const isSeparated = (
    bar: number,
    arch: PhraseArchetype,
    relaxToNonOverlap: boolean
  ): boolean => {
    for (const [otherArch, other] of chosenPrimary.entries()) {
      const dist = Math.abs(other.startBar - bar);
      if (dist < DEFAULT_PHRASE_BARS) return false; // Never overlap!
      if (!relaxToNonOverlap) {
        const minSep =
          arch === 'riser' || otherArch === 'riser'
            ? MIN_RISER_SEPARATION_BARS
            : MIN_PHRASE_SEPARATION_BARS;
        if (dist < minSep) return false;
      }
    }
    return true;
  };

  for (const arch of selectionPriority) {
    const list = candidateLists[arch];
    let picked: ScoredBar | undefined;

    for (let i = 0; i < list.length; i++) {
      const cand = list[i];
      if (cand && isSeparated(cand.startBar, arch, false)) {
        picked = cand;
        break;
      }
    }
    if (!picked) {
      for (let i = 0; i < list.length; i++) {
        const cand = list[i];
        if (cand && isSeparated(cand.startBar, arch, true)) {
          picked = cand;
          break;
        }
      }
    }
    if (!picked) {
      // Last-resort deterministic placement for very short tracks (< 16 bars)
      const fallbackIdx = ARCHETYPE_ORDER.indexOf(arch);
      const fallbackBar = Math.min(
        maxPhraseStart,
        Math.floor((fallbackIdx * maxPhraseStart) / 3)
      );
      picked = {
        startBar: fallbackBar,
        score: 0,
        vocalModulation4Hz: 0,
        noveltyPeak: 0,
        chromaRepeatScore: 0,
      };
    }
    chosenPrimary.set(arch, picked);
  }

  const toCandidate = (arch: PhraseArchetype, item: ScoredBar): PhraseCandidate => {
    const startBar = Math.max(0, item.startBar);
    const endBar = Math.min(numBars, startBar + DEFAULT_PHRASE_BARS);
    const bars = Math.max(1, endBar - startBar);
    const startSec = Math.round(clamp(beatOffsetSec + startBar * barDurationSec, 0, durationSec) * 1000) / 1000;
    const endSec = Math.round(clamp(beatOffsetSec + endBar * barDurationSec, startSec, durationSec) * 1000) / 1000;
    return {
      id: `${arch}-b${startBar}`,
      archetype: arch,
      label: PHRASE_ARCHETYPE_LABELS[arch],
      startSec,
      endSec,
      startBar,
      endBar,
      bars,
      score: Math.round(Math.max(0, item.score) * 10000) / 10000,
      vocalModulation4Hz: Math.round(Math.max(0, item.vocalModulation4Hz) * 10000) / 10000,
      noveltyPeak: Math.round(clamp(item.noveltyPeak, 0, 1) * 10000) / 10000,
      chromaRepeatScore: Math.round(Math.max(0, item.chromaRepeatScore) * 10000) / 10000,
    };
  };

  const buildSlot = (slotIndex: 0 | 1 | 2 | 3, arch: PhraseArchetype): PhraseSlot => {
    const primary = chosenPrimary.get(arch) ?? {
      startBar: 0,
      score: 0,
      vocalModulation4Hz: 0,
      noveltyPeak: 0,
      chromaRepeatScore: 0,
    };
    const primaryCand = toCandidate(arch, primary);

    // Build sorted pool of up to MAX_ALTERNATIVES_PER_SLOT non-overlapping alternative candidates
    const list = candidateLists[arch];
    const alternatives: PhraseCandidate[] = [];
    const usedBars: number[] = [primary.startBar];

    const collectAlts = (minGap: number): void => {
      for (let i = 0; i < list.length && alternatives.length < MAX_ALTERNATIVES_PER_SLOT; i++) {
        const cand = list[i];
        if (!cand) continue;
        let ok = true;
        for (let u = 0; u < usedBars.length; u++) {
          if (Math.abs((usedBars[u] ?? 0) - cand.startBar) < minGap) {
            ok = false;
            break;
          }
        }
        if (ok) {
          usedBars.push(cand.startBar);
          alternatives.push(toCandidate(arch, cand));
        }
      }
    };

    collectAlts(MIN_PHRASE_SEPARATION_BARS);
    if (alternatives.length < MAX_ALTERNATIVES_PER_SLOT) {
      collectAlts(DEFAULT_PHRASE_BARS);
    }
    if (alternatives.length === 0) {
      alternatives.push(primaryCand);
    }

    return {
      slotIndex,
      archetype: arch,
      label: PHRASE_ARCHETYPE_LABELS[arch],
      startSec: primaryCand.startSec,
      endSec: primaryCand.endSec,
      startBar: primaryCand.startBar,
      endBar: primaryCand.endBar,
      bars: primaryCand.bars,
      score: primaryCand.score,
      isPinned: false,
      pinnedId: null,
      pinnedBytes: 0,
      triggerMode: 'latch',
      state: 'ready',
      alternatives,
    };
  };

  const phraseSlots: readonly [PhraseSlot, PhraseSlot, PhraseSlot, PhraseSlot] = [
    buildSlot(0, 'vocal'),
    buildSlot(1, 'hook'),
    buildSlot(2, 'riser'),
    buildSlot(3, 'groove'),
  ];

  return {
    trackId: input.trackId,
    signature: input.signature,
    schemaVersion: MIR_ANALYSIS_SCHEMA_VERSION,
    durationSec,
    sampleRate,
    bpm,
    bpmConfidence,
    beatOffsetSec,
    firstDownbeatSec: beatOffsetSec,
    barDurationSec,
    numBars,
    camelotKey,
    keyConfidence,
    integratedLufs,
    autoGainDb,
    truePeakDbfs,
    phraseSlots,
    waveform,
    analysisTimeMs: Math.max(0, Math.round((nowMs() - t0) * 100) / 100),
    ssmBytes,
  };
}
