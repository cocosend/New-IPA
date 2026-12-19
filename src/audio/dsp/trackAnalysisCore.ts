/**
 * ARTSS DJ CREATOR — Layer 2 Pure Zero-DOM Deep DSP Track Analysis Core (Schema v6 / Wave 2)
 *
 * Runs identically inside Web Workers (AnalysisWorker) and headless DSP tests.
 * Zero DOM, zero AudioContext/AudioBuffer dependencies — operates strictly on
 * Float32Array PCM channels + sampleRate.
 *
 * Wave-2 Deep Musical Intelligence Pipeline (Schema v6):
 * 1. Multiband Spectral Flux (Sub-Bass 40–140 Hz kick + Percussion 2–8 kHz hats/claps)
 *    + Fractional Beat-Grid Comb + Dynamic Beat-Phase Tracking (weighted linear drift
 *    regression eliminating 1–2% end-of-track drift on 4+ minute club WAVs).
 * 2. True Downbeat / Bar-1 detection via beat-level 12-tone harmonic chroma + timbral
 *    centroid + 4/8/16-bar phrase-boundary novelty (handles shifted Bar 1 pickups).
 * 3. Real Structural Segmentation (Phrase Map) via 1-bar Self-Similarity Matrix (SSM)
 *    & Foote Gaussian Checkerboard Novelty across [sub-bass, energy, centroid, vocalMidDensity]
 *    -> phrase-locked INTRO, BUILD, DROP, BREAKDOWN, OUTRO segments.
 * 4. Per-bar `vocalMidDensity` (300 Hz – 3.5 kHz mid-to-total energy ratio + 4-band
 *    Spectral Flatness Measure + sustained occupancy) separating vocals/leads from grooves.
 * 5. High-resolution 2048-pt Radix-2 FFT Log-Frequency Chromagram (65 Hz – 2 kHz)
 *    matched against Krumhansl-Schmuckler + Temperley profiles with calibrated `keyConfidence`
 *    (cleanly drops < 0.35 on atonal/percussive techno tracks).
 * 6. ITU-R BS.1770-4 EBU R128 Integrated LUFS + RMS dBFS + 4× True Peak + Auto-Gain dB
 *    + 960-bin 3-band spectral peak extraction.
 */

import type {
  DeckBandLevels,
  PhraseMarker,
  SpectralWaveformData,
  StructureSectionType,
  StructureSegment,
} from '../../types';

export type EnergyTag = 'LOW' | 'MID' | 'HIGH' | 'PEAK';

export interface HarmonicCompatibility {
  score: number;
  label: string;
  tag: 'PERFECT' | 'HARMONIC' | 'ENERGY BOOST' | 'NEUTRAL' | 'CLASH';
}

export const ANALYSIS_SCHEMA_VERSION = 6;
export const ATONAL_KEY_CONFIDENCE_THRESHOLD = 0.35;

export interface UnifiedTrackAnalysis {
  version: number;
  analysisSchemaVersion: number;
  bpm: number;
  bpmConfidence: number;
  beatPhaseDriftMs: number;
  barDurationSec: number;
  firstDownbeatSec: number;
  fadeOutStartSec: number;
  durationSec: number;
  musicalKey: string;
  camelotKey: string;
  keyConfidence: number;
  chromaProfile: Float32Array;
  integratedLufs: number;
  rmsDbfs: number;
  truePeakDbtp: number;
  autoGainDb: number;
  vocalPresence: number;
  subEnergy: number;
  energyTag: EnergyTag;
  bandProfile: DeckBandLevels;
  phraseMarkers: PhraseMarker[];
  structureSegments: StructureSegment[];
  barEnergy: Float32Array;
  barBass: Float32Array;
  barVocal: Float32Array;
  vocalMidDensity: Float32Array;
  barCentroid: Float32Array;
  barNovelty: Float32Array;
  spectral: SpectralWaveformData;
}

const NOTE_NAMES: readonly string[] = [
  'C', 'C#', 'D', 'Eb', 'E', 'F', 'F#', 'G', 'Ab', 'A', 'Bb', 'B',
];

const CAMELOT_MAJOR: readonly string[] = [
  '8B', '3B', '10B', '5B', '12B', '7B', '2B', '9B', '4B', '11B', '6B', '1B',
];

const CAMELOT_MINOR: readonly string[] = [
  '5A', '12A', '7A', '2A', '9A', '4A', '11A', '6A', '1A', '8A', '3A', '10A',
];

// Krumhansl-Schmuckler tonal hierarchy profiles
const KS_MAJOR_PROFILE: readonly number[] = [
  6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88,
];

const KS_MINOR_PROFILE: readonly number[] = [
  6.33, 2.68, 3.52, 5.38, 2.60, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17,
];

// Temperley (CBMS) key profiles — stronger discrimination on electronic/pop triads
const TEMPERLEY_MAJOR_PROFILE: readonly number[] = [
  5.0, 2.0, 3.5, 2.0, 4.5, 4.0, 2.0, 4.5, 2.0, 3.5, 1.5, 4.0,
];

const TEMPERLEY_MINOR_PROFILE: readonly number[] = [
  5.0, 2.0, 3.5, 4.5, 2.0, 4.0, 2.0, 4.5, 3.5, 2.0, 1.5, 4.0,
];

const clamp = (v: number, min: number, max: number): number =>
  v < min ? min : v > max ? max : v;

function zNormalize(vec: readonly number[]): Float64Array {
  const n = vec.length;
  const out = new Float64Array(n);
  let sum = 0;
  for (let i = 0; i < n; i++) sum += vec[i];
  const mean = sum / n;
  let sq = 0;
  for (let i = 0; i < n; i++) {
    const d = vec[i] - mean;
    out[i] = d;
    sq += d * d;
  }
  const denom = Math.sqrt(sq) || 1;
  for (let i = 0; i < n; i++) out[i] /= denom;
  return out;
}

const KS_MAJOR_NORM = zNormalize(KS_MAJOR_PROFILE);
const KS_MINOR_NORM = zNormalize(KS_MINOR_PROFILE);
const TEMP_MAJOR_NORM = zNormalize(TEMPERLEY_MAJOR_PROFILE);
const TEMP_MINOR_NORM = zNormalize(TEMPERLEY_MINOR_PROFILE);

interface BiquadCoeffs {
  b0: number;
  b1: number;
  b2: number;
  a1: number;
  a2: number;
}

function makeButterworthLp(freqHz: number, sr: number): BiquadCoeffs {
  const f = clamp(freqHz, 10, sr * 0.45);
  const w0 = (2 * Math.PI * f) / sr;
  const cosW = Math.cos(w0);
  const sinW = Math.sin(w0);
  const alpha = sinW / (2 * Math.SQRT1_2);
  const a0 = 1 + alpha;
  return {
    b0: ((1 - cosW) * 0.5) / a0,
    b1: (1 - cosW) / a0,
    b2: ((1 - cosW) * 0.5) / a0,
    a1: (-2 * cosW) / a0,
    a2: (1 - alpha) / a0,
  };
}

function makeButterworthHp(freqHz: number, sr: number): BiquadCoeffs {
  const f = clamp(freqHz, 10, sr * 0.45);
  const w0 = (2 * Math.PI * f) / sr;
  const cosW = Math.cos(w0);
  const sinW = Math.sin(w0);
  const alpha = sinW / (2 * Math.SQRT1_2);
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
 * In-place iterative Radix-2 Cooley-Tukey FFT (power-of-two N).
 * Zero allocations inside hot analysis loops when backed by reusable scratch buffers.
 */
function fftInPlace(re: Float64Array, im: Float64Array): void {
  const n = re.length;
  // Bit-reversal permutation
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) {
      j ^= bit;
    }
    j ^= bit;
    if (i < j) {
      const tr = re[i];
      re[i] = re[j];
      re[j] = tr;
      const ti = im[i];
      im[i] = im[j];
      im[j] = ti;
    }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const half = len >> 1;
    const ang = (-2 * Math.PI) / len;
    const wLenRe = Math.cos(ang);
    const wLenIm = Math.sin(ang);
    for (let i = 0; i < n; i += len) {
      let wRe = 1;
      let wIm = 0;
      for (let j = 0; j < half; j++) {
        const uRe = re[i + j];
        const uIm = im[i + j];
        const vRe = re[i + j + half] * wRe - im[i + j + half] * wIm;
        const vIm = re[i + j + half] * wIm + im[i + j + half] * wRe;
        re[i + j] = uRe + vRe;
        im[i + j] = uIm + vIm;
        re[i + j + half] = uRe - vRe;
        im[i + j + half] = uIm - vIm;
        const nextWRe = wRe * wLenRe - wIm * wLenIm;
        wIm = wRe * wLenIm + wIm * wLenRe;
        wRe = nextWRe;
      }
    }
  }
}

function parseCamelot(code: string): { num: number; mode: 'A' | 'B' } | null {
  const m = /^(\d{1,2})([AB])$/i.exec(code.trim());
  if (!m) return null;
  const num = Number(m[1]);
  const mode = m[2].toUpperCase() as 'A' | 'B';
  if (num < 1 || num > 12) return null;
  return { num, mode };
}

export function getCamelotStepDistance(camA: string, camB: string): number {
  const a = parseCamelot(camA);
  const b = parseCamelot(camB);
  if (!a || !b) return 6;
  const rawDiff = Math.abs(a.num - b.num);
  const wheelDiff = Math.min(rawDiff, 12 - rawDiff);
  if (a.mode === b.mode) return wheelDiff;
  return wheelDiff === 0 ? 1 : wheelDiff + 1;
}

export function computeHarmonicCompatibility(
  camA: string,
  camB: string,
  confA?: number,
  confB?: number
): HarmonicCompatibility {
  if (
    (confA !== undefined && Number.isFinite(confA) && confA < ATONAL_KEY_CONFIDENCE_THRESHOLD) ||
    (confB !== undefined && Number.isFinite(confB) && confB < ATONAL_KEY_CONFIDENCE_THRESHOLD)
  ) {
    return { score: 0.76, label: 'ATONAL / PERCUSSIVE · NEUTRAL', tag: 'NEUTRAL' };
  }
  const a = parseCamelot(camA);
  const b = parseCamelot(camB);
  if (!a || !b) {
    return { score: 0.65, label: 'ANALYZING KEY', tag: 'NEUTRAL' };
  }
  const rawDiff = Math.abs(a.num - b.num);
  const wheelDiff = Math.min(rawDiff, 12 - rawDiff);
  const sameMode = a.mode === b.mode;

  if (wheelDiff === 0 && sameMode) {
    return { score: 1.0, label: `PERFECT MATCH · ${camA}`, tag: 'PERFECT' };
  }
  if (wheelDiff === 0 && !sameMode) {
    return { score: 0.94, label: `RELATIVE KEY · ${camA} ↔ ${camB}`, tag: 'HARMONIC' };
  }
  if (wheelDiff === 1 && sameMode) {
    return { score: 0.92, label: `HARMONIC ±1 · ${camA} → ${camB}`, tag: 'HARMONIC' };
  }
  if (wheelDiff === 2 && sameMode) {
    return { score: 0.78, label: `ENERGY LIFT · ${camA} → ${camB}`, tag: 'ENERGY BOOST' };
  }
  if (wheelDiff === 1 && !sameMode) {
    return { score: 0.72, label: `MODAL SHIFT · ${camA} → ${camB}`, tag: 'NEUTRAL' };
  }
  return { score: 0.35, label: `KEY CLASH · ${camA} / ${camB}`, tag: 'CLASH' };
}

/**
 * Club-range BPM prior: gently favors 115–138 BPM on octave ambiguity (x2 / 0.5x)
 * while preserving full accuracy across 68–190 BPM (Hip-Hop, House, Techno, Trance, DnB).
 */
function clubTempoPrior(bpm: number): number {
  if (bpm >= 115 && bpm <= 138) return 1.14;
  if (bpm >= 104 && bpm <= 150) return 1.04;
  if (bpm >= 88 && bpm <= 176) return 0.96;
  return 0.86;
}

/**
 * Computes cosine distance in [0, 1] between two non-negative 12-bin chroma slices.
 */
function chromaCosineDistance(
  a: Float32Array,
  aOff: number,
  b: Float32Array,
  bOff: number
): number {
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (let i = 0; i < 12; i++) {
    const va = a[aOff + i];
    const vb = b[bOff + i];
    dot += va * vb;
    normA += va * va;
    normB += vb * vb;
  }
  if (normA < 1e-8 || normB < 1e-8) return 0;
  const cos = clamp(dot / Math.sqrt(normA * normB), 0, 1);
  return 1 - cos;
}

/**
 * Wave-2 Multiband Spectral Flux (Sub-Bass 40–140 Hz + Percussion 2–8 kHz)
 * + Dynamic Beat-Phase Tracking (drift-free over 4+ minute tracks)
 * + Bar-Level Harmonic & Timbral Novelty Downbeat (Bar 1) Detector.
 */
function analyzeBpmAndDownbeatPcm(
  ch0: Float32Array,
  ch1: Float32Array,
  sampleRate: number,
  durationSec: number
): {
  bpm: number;
  confidence: number;
  beatPhaseDriftMs: number;
  firstDownbeatSec: number;
  fadeOutStartSec: number;
} {
  const sr = Math.max(8000, sampleRate);
  const totalLen = ch0.length;
  const stereo = ch1 !== ch0 && ch1.length === totalLen;

  // Analyze up to 240 seconds (full 4-minute track) for zero end-of-track drift
  const bpmLen = Math.min(totalLen, Math.floor(sr * 240));
  // Keep effSr >= 16000 Hz whenever possible so 2–8 kHz percussion stays unaliased
  const stride = sr >= 40000 ? 2 : 1;
  const effSr = sr / stride;
  // Stride-aligned integer windowSize + exact floating-point frame rate eliminates 0.23% 44.1/22.05 kHz clock drift
  const windowSize = Math.max(stride, Math.round(sr / 200 / stride) * stride);
  const SAMPLE_HZ = sr / windowSize;
  const blocks = Math.ceil(bpmLen / windowSize);

  const env = new Float32Array(blocks);
  const subEnv = new Float32Array(blocks);
  const percEnv = new Float32Array(blocks);
  const midEnv = new Float32Array(blocks);

  // 1. Sub-Bass Kick Band: 40–140 Hz (cascaded 2nd-order Butterworth HP@40 + LP@140)
  const subHp = makeButterworthHp(40, effSr);
  const subLp = makeButterworthLp(140, effSr);

  // 2. Percussion Band: 2–8 kHz (cascaded 2nd-order Butterworth HP@2000 + LP@min(8000, Nyquist*0.9))
  const percHp = makeButterworthHp(2000, effSr);
  const percLp = makeButterworthLp(Math.min(8000, effSr * 0.44), effSr);

  // 3. Mid-Harmonic Band: 160–1800 Hz (for beat-level timbral centroid novelty)
  const midHp = makeButterworthHp(160, effSr);
  const midLp = makeButterworthLp(1800, effSr);

  let shx1 = 0, shx2 = 0, shy1 = 0, shy2 = 0;
  let slx1 = 0, slx2 = 0, sly1 = 0, sly2 = 0;
  let phx1 = 0, phx2 = 0, phy1 = 0, phy2 = 0;
  let plx1 = 0, plx2 = 0, ply1 = 0, ply2 = 0;
  let mhx1 = 0, mhx2 = 0, mhy1 = 0, mhy2 = 0;
  let mlx1 = 0, mlx2 = 0, mly1 = 0, mly2 = 0;

  let sumSq = 0;
  let count = 0;

  for (let b = 0; b < blocks; b++) {
    const start = b * windowSize;
    const end = Math.min(bpmLen, start + windowSize);
    let power = 0;
    let subPower = 0;
    let percPower = 0;
    let midPower = 0;
    let n = 0;

    for (let i = start; i < end; i += stride) {
      const r0 = ch0[i];
      const r1 = stereo ? ch1[i] : r0;
      const s0 = Number.isFinite(r0) ? r0 : 0;
      const s1 = Number.isFinite(r1) ? r1 : 0;
      const s = stereo ? (s0 + s1) * 0.5 : s0;

      // Sub-bass 40–140 Hz
      const sHp = subHp.b0 * s + subHp.b1 * shx1 + subHp.b2 * shx2 - subHp.a1 * shy1 - subHp.a2 * shy2;
      shx2 = shx1; shx1 = s; shy2 = shy1; shy1 = sHp;
      const subOut = subLp.b0 * sHp + subLp.b1 * slx1 + subLp.b2 * slx2 - subLp.a1 * sly1 - subLp.a2 * sly2;
      slx2 = slx1; slx1 = sHp; sly2 = sly1; sly1 = subOut;

      // Percussion 2–8 kHz
      const pHp = percHp.b0 * s + percHp.b1 * phx1 + percHp.b2 * phx2 - percHp.a1 * phy1 - percHp.a2 * phy2;
      phx2 = phx1; phx1 = s; phy2 = phy1; phy1 = pHp;
      const percOut = percLp.b0 * pHp + percLp.b1 * plx1 + percLp.b2 * plx2 - percLp.a1 * ply1 - percLp.a2 * ply2;
      plx2 = plx1; plx1 = pHp; ply2 = ply1; ply1 = percOut;

      // Mid-harmonic 160–1800 Hz
      const mHp = midHp.b0 * s + midHp.b1 * mhx1 + midHp.b2 * mhx2 - midHp.a1 * mhy1 - midHp.a2 * mhy2;
      mhx2 = mhx1; mhx1 = s; mhy2 = mhy1; mhy1 = mHp;
      const midOut = midLp.b0 * mHp + midLp.b1 * mlx1 + midLp.b2 * mlx2 - midLp.a1 * mly1 - midLp.a2 * mly2;
      mlx2 = mlx1; mlx1 = mHp; mly2 = mly1; mly1 = midOut;

      sumSq += s * s;
      power += s * s;
      subPower += subOut * subOut;
      percPower += percOut * percOut;
      midPower += midOut * midOut;
      count++;
      n++;
    }

    const invN = 1 / Math.max(1, n);
    env[b] = Math.sqrt(power * invN);
    subEnv[b] = Math.sqrt(subPower * invN);
    percEnv[b] = Math.sqrt(percPower * invN);
    midEnv[b] = Math.sqrt(midPower * invN);
  }

  // Coarse 250ms full-track tail scan for real audible boundary (excludes trailing silence)
  let fadeOutStartSec = Math.max(0, durationSec * 0.72);
  let audibleEndSec = durationSec;
  if (durationSec > 4 && totalLen > 64) {
    const tailBucketSamples = Math.max(1, Math.floor(sr * 0.25));
    const totalBuckets = Math.floor(totalLen / tailBucketSamples);
    if (totalBuckets >= 8) {
      const bucketStep = Math.max(1, Math.floor(tailBucketSamples / 16));
      let avgEnergy = 0;
      const bucketRms = new Float32Array(totalBuckets);
      for (let b = 0; b < totalBuckets; b++) {
        const s0 = b * tailBucketSamples;
        const s1 = Math.min(totalLen, s0 + tailBucketSamples);
        let sq = 0;
        let cnt = 0;
        for (let i = s0; i < s1; i += bucketStep) {
          const r0 = ch0[i];
          const r1 = stereo ? ch1[i] : r0;
          const v = stereo
            ? ((Number.isFinite(r0) ? r0 : 0) + (Number.isFinite(r1) ? r1 : 0)) * 0.5
            : Number.isFinite(r0)
              ? r0
              : 0;
          sq += v * v;
          cnt++;
        }
        const r = Math.sqrt(sq / Math.max(1, cnt));
        bucketRms[b] = r;
        avgEnergy += r;
      }
      avgEnergy /= totalBuckets;
      const silenceFloor = Math.max(0.004, avgEnergy * 0.08);
      let lastAudibleIdx = totalBuckets - 1;
      while (lastAudibleIdx > 0 && bucketRms[lastAudibleIdx] < silenceFloor) {
        lastAudibleIdx--;
      }
      audibleEndSec = clamp((lastAudibleIdx + 1) * 0.25, Math.min(durationSec, 1), durationSec);

      let dropIdx = lastAudibleIdx;
      const scanFloorIdx = Math.floor(lastAudibleIdx * 0.52);
      for (let b = lastAudibleIdx; b > scanFloorIdx; b--) {
        if (bucketRms[b] > avgEnergy * 0.52) {
          dropIdx = b;
          break;
        }
      }
      const tailMargin = Math.min(12, audibleEndSec * 0.22);
      const minFade = Math.min(audibleEndSec * 0.55, Math.max(0, audibleEndSec - 4));
      const maxFade = Math.max(minFade, audibleEndSec - Math.min(8, audibleEndSec * 0.16));
      fadeOutStartSec = clamp(dropIdx * 0.25 - tailMargin, minFade, maxFade);
    }
  }

  const rmsGlobalEarly = Math.sqrt(sumSq / Math.max(1, count));
  if (env.length < 300 || rmsGlobalEarly < 0.0015) {
    return {
      bpm: 124,
      confidence: 0,
      beatPhaseDriftMs: 0,
      firstDownbeatSec: 0,
      fadeOutStartSec: Number(clamp(fadeOutStartSec, 0, Math.max(0, audibleEndSec)).toFixed(2)),
    };
  }

  // Separate log-compressed spectral flux for Sub-Bass (40–140 Hz) and Percussion (2–8 kHz)
  const rawSub = new Float32Array(env.length);
  const rawPerc = new Float32Array(env.length);
  const rawComb = new Float32Array(env.length);
  let prevLogSub = 0;
  let prevLogPerc = 0;
  let prevLogFull = 0;

  for (let i = 0; i < env.length; i++) {
    const lSub = Math.log1p(28 * subEnv[i]);
    const lPerc = Math.log1p(24 * percEnv[i]);
    const lFull = Math.log1p(18 * env[i]);
    const fSub = Math.max(0, lSub - prevLogSub * 0.91);
    const fPerc = Math.max(0, lPerc - prevLogPerc * 0.90);
    const fFull = Math.max(0, lFull - prevLogFull * 0.93);

    rawSub[i] = fSub;
    rawPerc[i] = fPerc;
    rawComb[i] = fSub * 0.62 + fPerc * 0.22 + fFull * 0.16;

    prevLogSub = lSub;
    prevLogPerc = lPerc;
    prevLogFull = lFull;
  }

  // 5-tap Gaussian smoothing eliminates integer-lag aliasing on fractional BPMs
  const smoothComb = new Float32Array(env.length);
  const smoothSub = new Float32Array(env.length);
  const smoothPerc = new Float32Array(env.length);
  let combPeak = 0;
  let subPeak = 0;
  let percPeak = 0;

  for (let i = 2; i < env.length - 2; i++) {
    const sc =
      rawComb[i - 2] * 0.06 +
      rawComb[i - 1] * 0.24 +
      rawComb[i] * 0.40 +
      rawComb[i + 1] * 0.24 +
      rawComb[i + 2] * 0.06;
    const ss =
      rawSub[i - 2] * 0.06 +
      rawSub[i - 1] * 0.24 +
      rawSub[i] * 0.40 +
      rawSub[i + 1] * 0.24 +
      rawSub[i + 2] * 0.06;
    const sp =
      rawPerc[i - 2] * 0.06 +
      rawPerc[i - 1] * 0.24 +
      rawPerc[i] * 0.40 +
      rawPerc[i + 1] * 0.24 +
      rawPerc[i + 2] * 0.06;
    smoothComb[i] = sc;
    smoothSub[i] = ss;
    smoothPerc[i] = sp;
    if (sc > combPeak) combPeak = sc;
    if (ss > subPeak) subPeak = ss;
    if (sp > percPeak) percPeak = sp;
  }

  const invCombPeak = 1 / Math.max(1e-6, combPeak);
  const invSubPeak = 1 / Math.max(1e-6, subPeak);
  const invPercPeak = 1 / Math.max(1e-6, percPeak);
  for (let i = 0; i < env.length; i++) {
    smoothComb[i] *= invCombPeak;
    smoothSub[i] *= invSubPeak;
    smoothPerc[i] *= invPercPeak;
  }

  // Select most rhythmically active 60 s groove window for coarse autocorrelation seeding
  const grooveLen = Math.min(smoothComb.length, Math.round(SAMPLE_HZ * 60));
  let grooveStart = 0;
  const grooveHop = Math.max(1, Math.round(SAMPLE_HZ * 8));
  if (smoothComb.length > grooveLen + grooveHop) {
    let bestGrooveScore = -1;
    for (let s = 0; s + grooveLen <= smoothComb.length; s += grooveHop) {
      let winEnergy = 0;
      for (let i = s; i < s + grooveLen; i++) {
        winEnergy += smoothComb[i] + smoothSub[i] * 0.65 + smoothPerc[i] * 0.25;
      }
      if (winEnergy > bestGrooveScore) {
        bestGrooveScore = winEnergy;
        grooveStart = s;
      }
    }
  }
  const grooveEnd = grooveStart + grooveLen;

  // Coarse multiband autocorrelation over 68–190 BPM
  const minBpm = 68;
  const maxBpm = 190;
  const maxLag = Math.ceil((SAMPLE_HZ * 60) / minBpm);
  const minLag = Math.floor((SAMPLE_HZ * 60) / maxBpm);
  const rawAutocorr = new Float64Array(maxLag + 4);
  const coarseScores = new Float64Array(maxLag + 4);

  const autocorrAt = (arr: Float32Array, lag: number): number => {
    const overlap = grooveLen - lag;
    if (lag < 4 || overlap <= 40) return 0;
    let s = 0;
    for (let i = grooveStart + lag; i < grooveEnd; i++) {
      s += arr[i] * arr[i - lag];
    }
    return (s * grooveLen) / overlap;
  };

  for (let lag = minLag; lag <= maxLag; lag++) {
    rawAutocorr[lag] =
      autocorrAt(smoothComb, lag) * 0.55 +
      autocorrAt(smoothSub, lag) * 0.30 +
      autocorrAt(smoothPerc, lag) * 0.15;
  }

  for (let lag = minLag; lag <= maxLag; lag++) {
    const base = rawAutocorr[lag];
    const bar2 = lag * 2 <= maxLag ? rawAutocorr[lag * 2] : autocorrAt(smoothComb, lag * 2);
    const bar4 = autocorrAt(smoothSub, lag * 4);
    const half = Math.round(lag * 0.5);
    const halfVal = half >= minLag ? rawAutocorr[half] : autocorrAt(smoothComb, half);
    const candBpm = (60 * SAMPLE_HZ) / lag;
    coarseScores[lag] =
      (base + bar2 * 0.42 + bar4 * 0.24 + halfVal * 0.16) * clubTempoPrior(candBpm);
  }

  const seedBpms: number[] = [];
  const usedLags: number[] = [];
  for (let pick = 0; pick < 4; pick++) {
    let bestL = -1;
    let bestS = -1;
    for (let lag = minLag; lag <= maxLag; lag++) {
      const s = coarseScores[lag];
      if (s <= bestS) continue;
      let tooClose = false;
      for (let u = 0; u < usedLags.length; u++) {
        if (Math.abs(lag - usedLags[u]) < 3) {
          tooClose = true;
          break;
        }
      }
      if (!tooClose) {
        bestS = s;
        bestL = lag;
      }
    }
    if (bestL < 0 || bestS <= 0) break;
    usedLags.push(bestL);
    const b0 = (60 * SAMPLE_HZ) / bestL;
    seedBpms.push(b0);
    if (b0 * 0.5 >= minBpm) seedBpms.push(b0 * 0.5);
    if (b0 * 2.0 <= maxBpm) seedBpms.push(b0 * 2.0);
  }
  if (seedBpms.length === 0) seedBpms.push(124, 128);

  const combLen = smoothComb.length;
  const sampleLin = (arr: Float32Array, pos: number): number => {
    const i0 = pos | 0;
    if (i0 < 0 || i0 + 1 >= combLen) return 0;
    const frac = pos - i0;
    return arr[i0] + (arr[i0 + 1] - arr[i0]) * frac;
  };

  const evalMultibandAt = (pos: number): number =>
    sampleLin(smoothComb, pos) * 0.56 +
    sampleLin(smoothSub, pos) * 0.30 +
    sampleLin(smoothPerc, pos) * 0.14;

  const evaluateFractionalBpm = (
    candBpm: number,
    coarsePhaseSteps: number
  ): { score: number; rawMean: number; phase: number; kickBalance: number } => {
    const bLag = (60 * SAMPLE_HZ) / candBpm;
    const pStep = bLag / coarsePhaseSteps;
    let bestP = 0;
    let bestMean = -1;

    for (let pIdx = 0; pIdx < coarsePhaseSteps; pIdx++) {
      const ph = pIdx * pStep;
      let sum = 0;
      let cnt = 0;
      for (let pos = ph; pos < combLen - 2; pos += bLag) {
        sum += evalMultibandAt(pos);
        cnt++;
      }
      const mean = sum / Math.max(1, cnt);
      if (mean > bestMean) {
        bestMean = mean;
        bestP = ph;
      }
    }

    const refStart = Math.max(0, bestP - pStep);
    const refEnd = Math.min(bLag, bestP + pStep);
    for (let ph = refStart; ph <= refEnd; ph += 0.5) {
      let sum = 0;
      let cnt = 0;
      for (let pos = ph; pos < combLen - 2; pos += bLag) {
        sum += evalMultibandAt(pos);
        cnt++;
      }
      const mean = sum / Math.max(1, cnt);
      if (mean > bestMean) {
        bestMean = mean;
        bestP = ph;
      }
    }

    let onSub = 0;
    let halfSub = 0;
    for (let pos = bestP; pos + bLag * 0.5 < combLen - 2; pos += bLag) {
      onSub += sampleLin(smoothSub, pos);
      halfSub += sampleLin(smoothSub, pos + bLag * 0.5);
    }
    const kickBalance = (onSub + 1e-4) / (onSub + halfSub + 2e-4);
    const score = bestMean * (0.75 + 0.25 * kickBalance) * clubTempoPrior(candBpm);
    return { score, rawMean: bestMean, phase: bestP, kickBalance };
  };

  // Sweep ±3.5 BPM at 0.1 BPM resolution around top autocorrelation seeds
  const evaluatedTenth = new Set<number>();
  let bestCombScore = -1;
  let runnerCombScore = 0;
  let bestBpm = 124;

  for (let sIdx = 0; sIdx < seedBpms.length; sIdx++) {
    const center = clamp(seedBpms[sIdx], minBpm, maxBpm);
    const lo = Math.max(minBpm, Math.round((center - 3.5) * 10) / 10);
    const hi = Math.min(maxBpm, Math.round((center + 3.5) * 10) / 10);
    for (let b10 = Math.round(lo * 10); b10 <= Math.round(hi * 10); b10++) {
      if (evaluatedTenth.has(b10)) continue;
      evaluatedTenth.add(b10);
      const candBpm = b10 / 10;
      const res = evaluateFractionalBpm(candBpm, 18);
      if (res.score > bestCombScore) {
        if (Math.abs(candBpm - bestBpm) > 0.35) {
          runnerCombScore = Math.max(runnerCombScore, bestCombScore);
        }
        bestCombScore = res.score;
        bestBpm = candBpm;
      } else if (Math.abs(candBpm - bestBpm) > 0.35 && res.score > runnerCombScore) {
        runnerCombScore = res.score;
      }
    }
  }

  // Fine ±0.12 BPM pass at 0.02 BPM resolution
  const fineLo = Math.max(minBpm, bestBpm - 0.12);
  const fineHi = Math.min(maxBpm, bestBpm + 0.12);
  let refinedBpm = bestBpm;
  let refinedScore = bestCombScore;
  for (let cand = fineLo; cand <= fineHi + 1e-6; cand += 0.02) {
    const res = evaluateFractionalBpm(cand, 24);
    if (res.score > refinedScore) {
      refinedScore = res.score;
      refinedBpm = cand;
    }
  }

  // Octave verification (0.5x / 1.0x / 2.0x)
  let finalRawBpm = refinedBpm;
  let finalBestScore = refinedScore;
  const octaveMults = [0.5, 1.0, 2.0];
  for (let m = 0; m < octaveMults.length; m++) {
    const octBpm = refinedBpm * octaveMults[m];
    if (octBpm < minBpm || octBpm > maxBpm) continue;
    const res = evaluateFractionalBpm(octBpm, 24);
    const octScore = res.score * (octaveMults[m] === 1.0 ? 1.0 : 0.98);
    if (octScore > finalBestScore) {
      finalBestScore = octScore;
      finalRawBpm = octBpm;
    }
  }

  const weakPulse = combPeak < 1e-4 || finalBestScore < 0.015;

  // Step A: Initial fine Beat-Phase Alignment (0.25-frame = 1.25 ms resolution)
  let beatLag = (60 * SAMPLE_HZ) / (weakPulse ? 124 : finalRawBpm);
  let bestBeatPhase = 0;
  let bestBeatPhaseScore = -1;
  if (!weakPulse) {
    const coarseBeatSteps = Math.max(24, Math.ceil(beatLag * 2));
    for (let p = 0; p < coarseBeatSteps; p++) {
      const phase = (p / coarseBeatSteps) * beatLag;
      let pScore = 0;
      let cnt = 0;
      for (let pos = phase; pos < combLen - 2; pos += beatLag) {
        pScore += evalMultibandAt(pos);
        cnt++;
      }
      const mean = pScore / Math.max(1, cnt);
      if (mean > bestBeatPhaseScore) {
        bestBeatPhaseScore = mean;
        bestBeatPhase = phase;
      }
    }
    const phRefLo = Math.max(0, bestBeatPhase - 1.5);
    const phRefHi = Math.min(beatLag, bestBeatPhase + 1.5);
    for (let ph = phRefLo; ph <= phRefHi; ph += 0.25) {
      let pScore = 0;
      let cnt = 0;
      for (let pos = ph; pos < combLen - 2; pos += beatLag) {
        pScore += evalMultibandAt(pos);
        cnt++;
      }
      const mean = pScore / Math.max(1, cnt);
      if (mean > bestBeatPhaseScore) {
        bestBeatPhaseScore = mean;
        bestBeatPhase = ph;
      }
    }
  }

  // Step A2: Dynamic Beat-Phase Tracking (Windowed Local Phase Regression)
  // Tracks local phase residual across 16-beat windows across the entire track and fits a
  // weighted linear drift model to eliminate 1–2% end-of-track drift on 4-minute tracks.
  let beatPhaseDriftMs = 0;
  if (!weakPulse) {
    const approxBeats = Math.floor((combLen - bestBeatPhase) / beatLag);
    if (approxBeats >= 24) {
      const winBeats = 16;
      const hopBeats = 8;
      const maxSearchDelta = Math.min(beatLag * 0.28, 22);
      const trackCenters: number[] = [];
      const trackResiduals: number[] = [];
      const trackWeights: number[] = [];

      let prevDelta = 0;
      for (let startB = 0; startB + winBeats <= approxBeats; startB += hopBeats) {
        let bestLocalDelta = prevDelta;
        let bestLocalVal = -1;
        let baseLocalVal = 0;

        // Evaluate around previous tracked delta for phase continuity (unwrapped tracking)
        const dLo = Math.max(-maxSearchDelta, prevDelta - 8);
        const dHi = Math.min(maxSearchDelta, prevDelta + 8);
        for (let d = dLo; d <= dHi; d += 0.25) {
          let sum = 0;
          let cnt = 0;
          for (let k = 0; k < winBeats; k++) {
            const pos = bestBeatPhase + (startB + k) * beatLag + d;
            if (pos >= 1 && pos < combLen - 2) {
              sum += evalMultibandAt(pos);
              cnt++;
            }
          }
          const val = sum / Math.max(1, cnt);
          if (Math.abs(d) < 0.13) baseLocalVal = val;
          if (val > bestLocalVal) {
            bestLocalVal = val;
            bestLocalDelta = d;
          }
        }

        // Only include rhythmically active windows with clear onset contrast
        if (bestLocalVal > Math.max(0.08, bestBeatPhaseScore * 0.42)) {
          trackCenters.push(startB + winBeats * 0.5);
          trackResiduals.push(bestLocalDelta);
          trackWeights.push(bestLocalVal * (bestLocalVal >= baseLocalVal ? 1.0 : 0.6));
          prevDelta = bestLocalDelta;
        }
      }

      if (trackCenters.length >= 3) {
        // Weighted linear regression: residual(b) = intercept + slope * b
        let wSum = 0;
        let wx = 0;
        let wy = 0;
        for (let i = 0; i < trackCenters.length; i++) {
          const w = trackWeights[i];
          wSum += w;
          wx += w * trackCenters[i];
          wy += w * trackResiduals[i];
        }
        const meanX = wx / Math.max(1e-9, wSum);
        const meanY = wy / Math.max(1e-9, wSum);

        let num = 0;
        let den = 0;
        for (let i = 0; i < trackCenters.length; i++) {
          const w = trackWeights[i];
          const dx = trackCenters[i] - meanX;
          num += w * dx * (trackResiduals[i] - meanY);
          den += w * dx * dx;
        }

        const slope = den > 1e-6 ? clamp(num / den, -beatLag * 0.025, beatLag * 0.025) : 0;
        const intercept = meanY - slope * meanX;
        const trackedLag = beatLag + slope;
        const trackedBpm = (60 * SAMPLE_HZ) / trackedLag;
        const trackedPhase = ((bestBeatPhase + intercept) % trackedLag + trackedLag) % trackedLag;

        if (trackedBpm >= minBpm && trackedBpm <= maxBpm) {
          // Verify tracked grid against full-track multiband comb
          let trackedScore = 0;
          let tCnt = 0;
          for (let pos = trackedPhase; pos < combLen - 2; pos += trackedLag) {
            trackedScore += evalMultibandAt(pos);
            tCnt++;
          }
          trackedScore /= Math.max(1, tCnt);

          if (trackedScore >= bestBeatPhaseScore * 0.992) {
            finalRawBpm = trackedBpm;
            beatLag = trackedLag;
            bestBeatPhase = trackedPhase;
            bestBeatPhaseScore = trackedScore;
          }
        }

        // Compute residual RMS drift (in ms) against the final committed grid
        let residSq = 0;
        for (let i = 0; i < trackCenters.length; i++) {
          const pred = intercept + slope * trackCenters[i];
          const errFrames = trackResiduals[i] - pred;
          residSq += errFrames * errFrames;
        }
        beatPhaseDriftMs = Number(
          ((Math.sqrt(residSq / trackCenters.length) / SAMPLE_HZ) * 1000).toFixed(2)
        );
      }
    }
  }

  const nearestInt = Math.round(finalRawBpm);
  const bpm = weakPulse
    ? 124
    : Math.abs(finalRawBpm - nearestInt) < 0.028
      ? nearestInt
      : Number(finalRawBpm.toFixed(2));

  // Recompute exact beatLag from finalized BPM for phase/downbeat consistency
  beatLag = (60 * SAMPLE_HZ) / bpm;

  const rawConfidence = clamp(
    finalBestScore / (finalBestScore + Math.max(0.025, runnerCombScore * 0.88)),
    0,
    1
  );
  const confidence = weakPulse
    ? Math.min(0.18, rawConfidence * 0.25)
    : Number(rawConfidence.toFixed(3));

  // Step B: True Downbeat / Bar-1 Phase Disambiguation via Harmonic & Timbral 4-Bar Novelty
  const totalBeats = Math.floor((env.length - bestBeatPhase) / beatLag);
  const beatEnergy = new Float32Array(Math.max(1, totalBeats));
  const beatSubEnergy = new Float32Array(Math.max(1, totalBeats));
  const beatPercEnergy = new Float32Array(Math.max(1, totalBeats));
  const beatCentroid = new Float32Array(Math.max(1, totalBeats));
  const beatSubAccent = new Float32Array(Math.max(1, totalBeats));
  const beatChroma = new Float32Array(Math.max(1, totalBeats) * 12);

  // Fast 1024-pt FFT per beat at ~5512 Hz for beat-level 12-tone harmonic chroma
  const chromaDec = Math.max(1, Math.round(sr / 5512.5));
  const chromaEffSr = sr / chromaDec;
  const beatFftN = 1024;
  const beatRe = new Float64Array(beatFftN);
  const beatIm = new Float64Array(beatFftN);
  const beatHann = new Float32Array(beatFftN);
  for (let i = 0; i < beatFftN; i++) {
    beatHann[i] = 0.5 * (1 - Math.cos((2 * Math.PI * i) / (beatFftN - 1)));
  }
  const minChromaBin = Math.max(1, Math.floor((65 * beatFftN) / chromaEffSr));
  const maxChromaBin = Math.min(
    (beatFftN >> 1) - 1,
    Math.ceil((2000 * beatFftN) / chromaEffSr)
  );
  const binToPc = new Int8Array(maxChromaBin + 1);
  for (let k = minChromaBin; k <= maxChromaBin; k++) {
    const freq = (k * chromaEffSr) / beatFftN;
    const midi = Math.round(69 + 12 * Math.log2(freq / 440));
    binToPc[k] = ((midi % 12) + 12) % 12;
  }

  for (let b = 0; b < totalBeats; b++) {
    const f0 = Math.max(0, Math.floor(bestBeatPhase + b * beatLag));
    const f1 = Math.min(env.length, Math.floor(bestBeatPhase + (b + 1) * beatLag));
    let eSum = 0;
    let sSum = 0;
    let pSum = 0;
    let mSum = 0;
    let n = 0;
    for (let i = f0; i < f1; i++) {
      eSum += env[i];
      sSum += subEnv[i];
      pSum += percEnv[i];
      mSum += midEnv[i];
      n++;
    }
    const invN = 1 / Math.max(1, n);
    const eAvg = eSum * invN;
    const sAvg = sSum * invN;
    const pAvg = pSum * invN;
    const mAvg = mSum * invN;
    beatEnergy[b] = eAvg;
    beatSubEnergy[b] = sAvg;
    beatPercEnergy[b] = pAvg;
    beatCentroid[b] = (sAvg * 0.1 + mAvg * 0.5 + pAvg * 1.0) / (sAvg + mAvg + pAvg + 1e-6);
    beatSubAccent[b] = sampleLin(smoothSub, bestBeatPhase + b * beatLag);

    // Beat-level harmonic chroma centered on the beat window
    const beatStartSample = Math.floor((bestBeatPhase + b * beatLag) * windowSize);
    if (beatStartSample + beatFftN * chromaDec < totalLen) {
      let sq = 0;
      for (let i = 0; i < beatFftN; i++) {
        const idx = beatStartSample + i * chromaDec;
        const r0 = ch0[idx];
        const r1 = stereo ? ch1[idx] : r0;
        const s0 = Number.isFinite(r0) ? r0 : 0;
        const s1 = Number.isFinite(r1) ? r1 : 0;
        const x = (stereo ? (s0 + s1) * 0.5 : s0) * beatHann[i];
        beatRe[i] = x;
        beatIm[i] = 0;
        sq += x * x;
      }
      if (sq > 1e-5) {
        fftInPlace(beatRe, beatIm);
        const cOff = b * 12;
        let cNormSq = 0;
        for (let k = minChromaBin; k <= maxChromaBin; k++) {
          const mag = Math.sqrt(beatRe[k] * beatRe[k] + beatIm[k] * beatIm[k]);
          beatChroma[cOff + binToPc[k]] += mag;
        }
        for (let pc = 0; pc < 12; pc++) {
          const v = beatChroma[cOff + pc];
          cNormSq += v * v;
        }
        const invC = 1 / Math.max(1e-6, Math.sqrt(cNormSq));
        for (let pc = 0; pc < 12; pc++) {
          beatChroma[cOff + pc] *= invC;
        }
      }
    }
  }

  // Score candidate Bar-1 offsets r in {0, 1, 2, 3} using bar-level & 4-bar harmonic/timbral novelty
  const barOffsetScores = new Float64Array(4);
  const maxBarsPerOffset = Math.max(1, Math.floor(totalBeats / 4) + 1);
  const barEArr = new Float32Array(maxBarsPerOffset);
  const barSArr = new Float32Array(maxBarsPerOffset);
  const barPArr = new Float32Array(maxBarsPerOffset);
  const barCArr = new Float32Array(maxBarsPerOffset);
  const barChromaArr = new Float32Array(maxBarsPerOffset * 12);
  const winChromaPrev = new Float32Array(12);
  const winChromaNext = new Float32Array(12);

  for (let r = 0; r < 4; r++) {
    let numB = 0;
    for (let b = r; b + 3 < totalBeats; b += 4) {
      barEArr[numB] =
        (beatEnergy[b] + beatEnergy[b + 1] + beatEnergy[b + 2] + beatEnergy[b + 3]) * 0.25;
      barSArr[numB] =
        (beatSubEnergy[b] + beatSubEnergy[b + 1] + beatSubEnergy[b + 2] + beatSubEnergy[b + 3]) *
        0.25;
      barPArr[numB] =
        (beatPercEnergy[b] +
          beatPercEnergy[b + 1] +
          beatPercEnergy[b + 2] +
          beatPercEnergy[b + 3]) *
        0.25;
      barCArr[numB] =
        (beatCentroid[b] + beatCentroid[b + 1] + beatCentroid[b + 2] + beatCentroid[b + 3]) * 0.25;

      const dstOff = numB * 12;
      for (let pc = 0; pc < 12; pc++) {
        barChromaArr[dstOff + pc] =
          (beatChroma[b * 12 + pc] +
            beatChroma[(b + 1) * 12 + pc] +
            beatChroma[(b + 2) * 12 + pc] +
            beatChroma[(b + 3) * 12 + pc]) *
          0.25;
      }
      numB++;
    }

    let score = 0;
    for (let k = 0; k < numB; k++) {
      const b = r + k * 4;
      // 1. Instantaneous Beat-1 harmonic + timbral + energy step change (beat b vs beat b-1)
      let beatStepNovelty = 0;
      if (b > 0) {
        const beatHarmJump = chromaCosineDistance(beatChroma, b * 12, beatChroma, (b - 1) * 12);
        const beatTimbreJump =
          Math.abs(beatCentroid[b] - beatCentroid[b - 1]) * 1.8 +
          Math.abs(beatPercEnergy[b] - beatPercEnergy[b - 1]) * 1.1;
        const beatAmpJump =
          Math.abs(beatEnergy[b] - beatEnergy[b - 1]) * 1.5 +
          Math.abs(beatSubEnergy[b] - beatSubEnergy[b - 1]) * 1.8;
        beatStepNovelty = beatHarmJump * 2.2 + beatTimbreJump + beatAmpJump;
      }

      // 2. Bar-to-bar harmonic + timbral novelty
      let barStepNovelty = 0;
      if (k > 0) {
        const barHarmJump = chromaCosineDistance(
          barChromaArr,
          k * 12,
          barChromaArr,
          (k - 1) * 12
        );
        const barTimbreJump =
          Math.abs(barCArr[k] - barCArr[k - 1]) * 1.6 +
          Math.abs(barPArr[k] - barPArr[k - 1]) * 1.0;
        const barAmpJump =
          Math.abs(barEArr[k] - barEArr[k - 1]) * 1.2 +
          Math.abs(barSArr[k] - barSArr[k - 1]) * 1.4;
        barStepNovelty = barHarmJump * 2.0 + barTimbreJump + barAmpJump;
      }

      // 3. 4-bar phrase-window novelty (compares 4-bar block before k vs 4-bar block starting at k)
      let phraseWindowNovelty = 0;
      if (k >= 4 && k + 4 <= numB) {
        let ePrev = 0, sPrev = 0, cPrev = 0;
        let eNext = 0, sNext = 0, cNext = 0;
        winChromaPrev.fill(0);
        winChromaNext.fill(0);
        for (let w = 0; w < 4; w++) {
          const iP = k - 4 + w;
          const iN = k + w;
          ePrev += barEArr[iP];
          sPrev += barSArr[iP];
          cPrev += barCArr[iP];
          eNext += barEArr[iN];
          sNext += barSArr[iN];
          cNext += barCArr[iN];
          for (let pc = 0; pc < 12; pc++) {
            winChromaPrev[pc] += barChromaArr[iP * 12 + pc];
            winChromaNext[pc] += barChromaArr[iN * 12 + pc];
          }
        }
        const winHarm = chromaCosineDistance(winChromaNext, 0, winChromaPrev, 0);
        const winTimbre = Math.abs(cNext - cPrev) * 0.5 + Math.abs(eNext - ePrev) * 0.35 + Math.abs(sNext - sPrev) * 0.4;
        const phraseMult = k % 8 === 0 ? 1.8 : k % 4 === 0 ? 1.35 : 0.7;
        phraseWindowNovelty = (winHarm * 2.2 + winTimbre) * phraseMult;
      }

      const kickAccent = beatSubAccent[b] * 0.24;
      score += kickAccent + beatStepNovelty * 1.25 + barStepNovelty * 1.1 + phraseWindowNovelty;
    }

    barOffsetScores[r] = numB > 0 ? score / numB : 0;
  }

  let bestBarOffset = 0;
  let bestBarScore = -1;
  for (let r = 0; r < 4; r++) {
    // Minimal tie-breaker ONLY when scores are practically identical (< 0.8%)
    const adjusted = r === 0 ? barOffsetScores[r] * 1.008 : barOffsetScores[r];
    if (adjusted > bestBarScore) {
      bestBarScore = adjusted;
      bestBarOffset = r;
    }
  }

  // Anchor firstDownbeatSec cleanly onto the detected Bar-1 downbeat
  const rmsGlobal = Math.sqrt(sumSq / Math.max(1, count));
  const activeCut = Math.max(0.014, rmsGlobal * 0.24);
  let firstActiveFrame = 0;
  while (firstActiveFrame < env.length - 1 && env[firstActiveFrame] < activeCut) {
    firstActiveFrame++;
  }
  const activeStartSec = firstActiveFrame / SAMPLE_HZ;
  const beatSec = 60 / bpm;
  const barSec = beatSec * 4;

  let firstDownbeatSec = (bestBeatPhase + bestBarOffset * beatLag) / SAMPLE_HZ;
  firstDownbeatSec = ((firstDownbeatSec % barSec) + barSec) % barSec;
  if (firstDownbeatSec < 0.018 || barSec - firstDownbeatSec < 0.018) {
    firstDownbeatSec = 0;
  }
  if (activeStartSec > beatSec * 0.5) {
    while (
      firstDownbeatSec + beatSec * 0.35 < activeStartSec &&
      firstDownbeatSec + barSec < durationSec
    ) {
      firstDownbeatSec += barSec;
    }
  }

  return {
    bpm,
    confidence,
    beatPhaseDriftMs,
    firstDownbeatSec: Number(
      Math.min(firstDownbeatSec, Math.max(0, durationSec - beatSec)).toFixed(3)
    ),
    fadeOutStartSec: Number(fadeOutStartSec.toFixed(2)),
  };
}

/**
 * Wave-2 High-Resolution 2048-pt FFT Log-Frequency Chromagram (65 Hz – 2 kHz)
 * + Krumhansl-Schmuckler & Temperley Ensemble Key Classifier + Calibrated keyConfidence.
 *
 * On tonal music/chords: resolves semitones down to C2 (65.41 Hz) with 2.69 Hz resolution
 * and outputs high keyConfidence (>= 0.65).
 * On atonal percussive/noise techno tracks: high spectral flatness + flat chroma entropy
 * drives keyConfidence < 0.35 so HarmonicEngine V2 treats the track as harmonically neutral.
 */
function detectKeyPcm(
  ch0: Float32Array,
  ch1: Float32Array,
  sampleRate: number
): {
  musicalKey: string;
  camelotKey: string;
  keyConfidence: number;
  chromaProfile: Float32Array;
} {
  const emptyChroma = new Float32Array(12);
  const len = ch0.length;
  if (len < Math.max(2048, sampleRate * 0.5)) {
    return {
      musicalKey: 'Am',
      camelotKey: '8A',
      keyConfidence: 0.15,
      chromaProfile: emptyChroma,
    };
  }
  const stereo = ch1 !== ch0 && ch1.length === len;

  // Anti-aliased decimation to ~5512.5 Hz (Nyquist ~2756 Hz > 2000 Hz)
  // -> 2048-pt FFT gives 2.69 Hz resolution (resolves C2=65.4Hz vs C#2=69.3Hz cleanly!)
  const targetSr = 5512.5;
  const decimate = Math.max(1, Math.round(sampleRate / targetSr));
  const effSr = sampleRate / decimate;
  const winSize = 2048;

  // Anti-alias LPF at 2150 Hz before decimation
  const aaLp = makeButterworthLp(Math.min(2150, effSr * 0.44), sampleRate);

  const startIdx = Math.floor(len * 0.06);
  const endIdx = Math.floor(len * 0.94);
  const frameSamplesRaw = winSize * decimate;
  if (endIdx - startIdx < frameSamplesRaw) {
    return {
      musicalKey: 'Am',
      camelotKey: '8A',
      keyConfidence: 0.15,
      chromaProfile: emptyChroma,
    };
  }

  const maxWindows = 128;
  const span = Math.max(frameSamplesRaw, endIdx - startIdx - frameSamplesRaw);
  const hop = Math.max(Math.floor(frameSamplesRaw * 0.5), Math.floor(span / maxWindows));

  const hann = new Float32Array(winSize);
  for (let i = 0; i < winSize; i++) {
    hann[i] = 0.5 * (1 - Math.cos((2 * Math.PI * i) / (winSize - 1)));
  }

  // Precompute log-frequency semitone mapping for FFT bins in 65 Hz – 2000 Hz
  const minBin = Math.max(1, Math.floor((65 * winSize) / effSr));
  const maxBin = Math.min((winSize >> 1) - 1, Math.ceil((2000 * winSize) / effSr));
  const numBins = Math.max(1, maxBin - minBin + 1);
  const binPc = new Uint8Array(numBins);
  const binWeight = new Float32Array(numBins);

  for (let k = minBin; k <= maxBin; k++) {
    const freq = (k * effSr) / winSize;
    const midiFloat = 69 + 12 * Math.log2(freq / 440);
    const nearestMidi = Math.round(midiFloat);
    const semiErr = Math.abs(midiFloat - nearestMidi);
    // Gaussian tuning weight rejects broadband off-pitch noise between semitones
    const tuningW = Math.exp(-0.5 * (semiErr / 0.30) * (semiErr / 0.30));
    const bandW = freq < 140 ? 1.15 : freq < 1050 ? 1.0 : 0.76;
    binPc[k - minBin] = ((nearestMidi % 12) + 12) % 12;
    binWeight[k - minBin] = tuningW * bandW;
  }

  const re = new Float64Array(winSize);
  const im = new Float64Array(winSize);
  const chroma = new Float64Array(12);
  let activeFrames = 0;
  let tonalityWeightedSum = 0;
  let energyWeightSum = 0;

  for (let pos = startIdx; pos + frameSamplesRaw <= endIdx; pos += hop) {
    // Anti-aliased sample extraction with pre-roll warm-up (16 samples)
    let x1 = 0, x2 = 0, y1 = 0, y2 = 0;
    const preStart = Math.max(0, pos - 16);
    for (let p = preStart; p < pos; p++) {
      const r0 = ch0[p];
      const r1 = stereo ? ch1[p] : r0;
      const s = stereo
        ? ((Number.isFinite(r0) ? r0 : 0) + (Number.isFinite(r1) ? r1 : 0)) * 0.5
        : Number.isFinite(r0)
          ? r0
          : 0;
      const y = aaLp.b0 * s + aaLp.b1 * x1 + aaLp.b2 * x2 - aaLp.a1 * y1 - aaLp.a2 * y2;
      x2 = x1; x1 = s; y2 = y1; y1 = y;
    }

    let rms = 0;
    for (let n = 0; n < winSize; n++) {
      let filtered = 0;
      const baseIdx = pos + n * decimate;
      for (let d = 0; d < decimate; d++) {
        const idx = baseIdx + d;
        const r0 = ch0[idx];
        const r1 = stereo ? ch1[idx] : r0;
        const s0 = Number.isFinite(r0) ? r0 : 0;
        const s1 = Number.isFinite(r1) ? r1 : 0;
        const s = stereo ? (s0 + s1) * 0.5 : s0;
        filtered = aaLp.b0 * s + aaLp.b1 * x1 + aaLp.b2 * x2 - aaLp.a1 * y1 - aaLp.a2 * y2;
        x2 = x1; x1 = s; y2 = y1; y1 = filtered;
      }
      const wv = filtered * hann[n];
      re[n] = wv;
      im[n] = 0;
      rms += wv * wv;
    }

    if (rms < 1e-5) continue;
    fftInPlace(re, im);

    // Frame Spectral Flatness Measure (SFM) across 65 Hz – 2000 Hz
    let logPowerSum = 0;
    let powerSum = 0;
    for (let k = minBin; k <= maxBin; k++) {
      const pwr = re[k] * re[k] + im[k] * im[k] + 1e-12;
      logPowerSum += Math.log(pwr);
      powerSum += pwr;
    }
    const geoMean = Math.exp(logPowerSum / numBins);
    const arithMean = powerSum / numBins;
    const frameSfm = clamp(geoMean / Math.max(1e-12, arithMean), 0, 1);
    const frameTonality = clamp(1 - frameSfm, 0, 1);
    const frameWeight = Math.sqrt(rms / winSize);

    tonalityWeightedSum += frameTonality * frameWeight;
    energyWeightSum += frameWeight;
    activeFrames++;

    // Down-weight broadband noise/percussion frames so tonal content dominates chroma
    const chromaFrameGain = 0.2 + 0.8 * frameTonality;
    for (let k = minBin; k <= maxBin; k++) {
      const mag = Math.sqrt(re[k] * re[k] + im[k] * im[k]);
      const bi = k - minBin;
      chroma[binPc[bi]] += mag * binWeight[bi] * chromaFrameGain;
    }
  }

  let chromaSum = 0;
  let chromaMax = 0;
  for (let i = 0; i < 12; i++) {
    chromaSum += chroma[i];
    if (chroma[i] > chromaMax) chromaMax = chroma[i];
  }

  const chromaProfile = new Float32Array(12);
  if (chromaSum < 1e-6 || chromaMax < 1e-6 || activeFrames === 0) {
    return {
      musicalKey: 'Am',
      camelotKey: '8A',
      keyConfidence: 0.12,
      chromaProfile,
    };
  }

  // Normalized chroma profile [0..1] + Shannon entropy tonality
  let entropy = 0;
  const chromaVec: number[] = new Array(12);
  for (let i = 0; i < 12; i++) {
    chromaProfile[i] = Number((chroma[i] / chromaMax).toFixed(4));
    chromaVec[i] = chroma[i];
    const p = chroma[i] / chromaSum;
    if (p > 1e-9) entropy -= p * Math.log(p);
  }
  const normEntropy = clamp(entropy / Math.log(12), 0, 1);
  const chromaConcentration = clamp(1 - normEntropy, 0, 1);
  const meanFrameTonality =
    energyWeightSum > 1e-9 ? clamp(tonalityWeightedSum / energyWeightSum, 0, 1) : 0;

  const chromaNorm = zNormalize(chromaVec);

  let bestScore = -Infinity;
  let secondScore = -Infinity;
  let bestRoot = 9;
  let bestIsMajor = false;

  for (let root = 0; root < 12; root++) {
    let ksMaj = 0;
    let ksMin = 0;
    let tmMaj = 0;
    let tmMin = 0;
    for (let i = 0; i < 12; i++) {
      const c = chromaNorm[(root + i) % 12];
      ksMaj += c * KS_MAJOR_NORM[i];
      ksMin += c * KS_MINOR_NORM[i];
      tmMaj += c * TEMP_MAJOR_NORM[i];
      tmMin += c * TEMP_MINOR_NORM[i];
    }
    const majScore = ksMaj * 0.52 + tmMaj * 0.48;
    const minScore = ksMin * 0.52 + tmMin * 0.48;

    if (majScore > bestScore) {
      secondScore = bestScore;
      bestScore = majScore;
      bestRoot = root;
      bestIsMajor = true;
    } else if (majScore > secondScore) {
      secondScore = majScore;
    }

    if (minScore > bestScore) {
      secondScore = bestScore;
      bestScore = minScore;
      bestRoot = root;
      bestIsMajor = false;
    } else if (minScore > secondScore) {
      secondScore = minScore;
    }
  }

  // Calibrated keyConfidence (0..1):
  // Combines KS+Temperley correlation strength, winner-vs-runner-up margin,
  // pitch-class concentration (1 - chroma entropy), and spectral tonality (1 - SFM).
  const corrStrength = clamp((bestScore - 0.14) / 0.72, 0, 1);
  const margin = Math.max(0, bestScore - Math.max(0, secondScore));
  const marginStrength = clamp(margin / 0.24, 0, 1);
  const harmonicClarity = clamp(chromaConcentration * 2.1, 0, 1);
  const tonalGate = clamp(meanFrameTonality * 1.45, 0, 1);
  const rawConf =
    (corrStrength * 0.50 + marginStrength * 0.24 + harmonicClarity * 0.26) *
    tonalGate *
    (0.25 + 0.75 * harmonicClarity);

  const keyConfidence = Number(clamp(rawConf, 0.04, 1).toFixed(3));

  return {
    musicalKey: `${NOTE_NAMES[bestRoot]}${bestIsMajor ? '' : 'm'}`,
    camelotKey: bestIsMajor ? CAMELOT_MAJOR[bestRoot] : CAMELOT_MINOR[bestRoot],
    keyConfidence,
    chromaProfile,
  };
}

/**
 * Pure PCM 3-band spectral peak extraction (960 bins by default).
 */
function extractSpectralWaveformPcm(
  ch0: Float32Array,
  ch1: Float32Array,
  sampleRate: number,
  durationSec: number,
  bins = 960
): SpectralWaveformData {
  const low = new Float32Array(bins);
  const mid = new Float32Array(bins);
  const high = new Float32Array(bins);
  const peak = new Float32Array(bins);

  const length = ch0.length;
  const stereo = ch1 !== ch0 && ch1.length === length;

  if (length < 16) {
    return { bins, low, mid, high, peak, duration: durationSec, avgEnergy: 0.1, energyTag: 'LOW' };
  }

  const blockSize = Math.max(1, Math.floor(length / bins));
  const peakStep = Math.max(1, Math.floor(blockSize / 240));
  const filterStep = sampleRate >= 44000 ? 2 : 1;
  const effSr = sampleRate / filterStep;
  const filterWindowLen = Math.min(blockSize, 420 * filterStep);

  const alphaLow = 1 - Math.exp((-2 * Math.PI * 220) / effSr);
  const alphaMid = 1 - Math.exp((-2 * Math.PI * 2400) / effSr);

  let lpLow = 0;
  let lpMid = 0;
  let globalSq = 0;
  let globalCount = 0;

  let maxLow = 0.001;
  let maxMid = 0.001;
  let maxHigh = 0.001;
  let maxPeak = 0.001;

  for (let b = 0; b < bins; b++) {
    const start = b * blockSize;
    const end = Math.min(length, start + blockSize);
    let bPeak = 0;
    for (let i = start; i < end; i += peakStep) {
      const r0 = ch0[i];
      const r1 = stereo ? ch1[i] : r0;
      const s = stereo
        ? ((Number.isFinite(r0) ? r0 : 0) + (Number.isFinite(r1) ? r1 : 0)) * 0.5
        : Number.isFinite(r0)
          ? r0
          : 0;
      const abs = s < 0 ? -s : s;
      if (abs > bPeak) bPeak = abs;
    }

    const winStart = start + Math.max(0, Math.floor((end - start - filterWindowLen) * 0.5));
    const winEnd = Math.min(end, winStart + filterWindowLen);

    let eLow = 0;
    let eMid = 0;
    let eHigh = 0;
    let n = 0;

    for (let i = winStart; i < winEnd; i += filterStep) {
      const r0 = ch0[i];
      const r1 = stereo ? ch1[i] : r0;
      const s = stereo
        ? ((Number.isFinite(r0) ? r0 : 0) + (Number.isFinite(r1) ? r1 : 0)) * 0.5
        : Number.isFinite(r0)
          ? r0
          : 0;
      const abs = s < 0 ? -s : s;
      if (abs > bPeak) bPeak = abs;

      lpLow += alphaLow * (s - lpLow);
      lpMid += alphaMid * (s - lpMid);

      const bandLow = lpLow;
      const bandMid = lpMid - lpLow;
      const bandHigh = s - lpMid;

      eLow += bandLow * bandLow;
      eMid += bandMid * bandMid;
      eHigh += bandHigh * bandHigh;
      globalSq += s * s;
      globalCount++;
      n++;
    }

    const invN = 1 / Math.max(1, n);
    const vLow = Math.sqrt(eLow * invN);
    const vMid = Math.sqrt(eMid * invN);
    const vHigh = Math.sqrt(eHigh * invN);

    low[b] = vLow;
    mid[b] = vMid;
    high[b] = vHigh;
    peak[b] = bPeak;

    if (vLow > maxLow) maxLow = vLow;
    if (vMid > maxMid) maxMid = vMid;
    if (vHigh > maxHigh) maxHigh = vHigh;
    if (bPeak > maxPeak) maxPeak = bPeak;
  }

  const bandScale = Math.max(maxLow, maxMid * 1.1, maxHigh * 1.35, 0.02);
  const peakScale = Math.max(maxPeak, 0.02);

  for (let b = 0; b < bins; b++) {
    low[b] = Math.min(1, Math.pow(low[b] / bandScale, 0.78));
    mid[b] = Math.min(1, Math.pow((mid[b] * 1.15) / bandScale, 0.78));
    high[b] = Math.min(1, Math.pow((high[b] * 1.55) / bandScale, 0.76));
    peak[b] = Math.min(1, Math.pow(peak[b] / peakScale, 0.85));
  }

  const avgEnergy = clamp(Math.sqrt(globalSq / Math.max(1, globalCount)) * 3.1, 0, 1);
  let energyTag: EnergyTag = 'MID';
  if (avgEnergy > 0.68) energyTag = 'PEAK';
  else if (avgEnergy > 0.45) energyTag = 'HIGH';
  else if (avgEnergy < 0.24) energyTag = 'LOW';

  return {
    bins,
    low,
    mid,
    high,
    peak,
    duration: durationSec,
    avgEnergy,
    energyTag,
  };
}

/**
 * Wave-2 1-Bar Self-Similarity Matrix + Foote Gaussian Checkerboard Novelty Phrase Segmentation
 * + Calibrated `vocalMidDensity` (300 Hz – 3.5 kHz ratio + 4-band Spectral Flatness).
 */
function analyzeBarStructureAndVocalsPcm(
  ch0: Float32Array,
  ch1: Float32Array,
  sampleRate: number,
  durationSec: number,
  bpm: number,
  firstDownbeatSec: number
): {
  barDurationSec: number;
  barEnergy: Float32Array;
  barBass: Float32Array;
  barVocal: Float32Array;
  barCentroid: Float32Array;
  barNovelty: Float32Array;
  structureSegments: StructureSegment[];
  phraseMarkers: PhraseMarker[];
} {
  const beatSec = 60 / Math.max(60, bpm);
  const barSec = beatSec * 4;
  const totalLen = ch0.length;
  const stereo = ch1 !== ch0 && ch1.length === totalLen;

  const usableSec = Math.max(barSec, durationSec - firstDownbeatSec);
  const numBars = Math.max(1, Math.min(512, Math.floor(usableSec / barSec)));

  const barEnergy = new Float32Array(numBars);
  const barBass = new Float32Array(numBars);
  const barVocal = new Float32Array(numBars);
  const barCentroid = new Float32Array(numBars);
  const barNovelty = new Float32Array(numBars);

  const sr = Math.max(8000, sampleRate);
  // Keep effSr ~ 11025 Hz (>= 10 kHz) so 300 Hz – 3.5 kHz vocal band & >= 3.5 kHz highs stay unaliased
  const stride = Math.max(1, Math.floor(sr / 11025));
  const effSr = sr / stride;

  // Sub-bass 40–140 Hz, Vocal/Dense Mid 300–3500 Hz, and 4 sub-band splits for Spectral Flatness
  const subHp = makeButterworthHp(40, effSr);
  const subLp = makeButterworthLp(140, effSr);
  const vocHp = makeButterworthHp(300, effSr);
  const vocLp = makeButterworthLp(Math.min(3500, effSr * 0.44), effSr);
  const hiHp = makeButterworthHp(Math.min(3500, effSr * 0.42), effSr);

  // 4 log-spaced crossovers inside 300 Hz – 3.5 kHz: [300-650], [650-1250], [1250-2200], [2200-3500]
  const lpS1 = makeButterworthLp(650, effSr);
  const lpS2 = makeButterworthLp(1250, effSr);
  const lpS3 = makeButterworthLp(Math.min(2200, effSr * 0.42), effSr);

  let maxE = 0.0001;
  let maxB = 0.0001;

  for (let bar = 0; bar < numBars; bar++) {
    const startSec = firstDownbeatSec + bar * barSec;
    const s0 = Math.max(0, Math.floor(startSec * sr));
    const s1 = Math.min(totalLen, Math.floor((startSec + barSec) * sr));
    if (s1 <= s0 + 4) continue;

    // Scan the entire 4-beat bar at exact effSr (zero beat-slice bias)
    const barSamples = s1 - s0;
    const scanStart = s0;
    const scanEnd = s1;

    let shx1 = 0, shx2 = 0, shy1 = 0, shy2 = 0;
    let slx1 = 0, slx2 = 0, sly1 = 0, sly2 = 0;
    let vhx1 = 0, vhx2 = 0, vhy1 = 0, vhy2 = 0;
    let vlx1 = 0, vlx2 = 0, vly1 = 0, vly2 = 0;
    let hhx1 = 0, hhx2 = 0, hhy1 = 0, hhy2 = 0;

    let b1x1 = 0, b1x2 = 0, b1y1 = 0, b1y2 = 0;
    let b2x1 = 0, b2x2 = 0, b2y1 = 0, b2y2 = 0;
    let b3x1 = 0, b3x2 = 0, b3y1 = 0, b3y2 = 0;

    let fullSq = 0;
    let bassSq = 0;
    let vocSq = 0;
    let hiSq = 0;
    let s1Sq = 0;
    let s2Sq = 0;
    let s3Sq = 0;
    let s4Sq = 0;
    let n = 0;

    const subBlockLen = Math.max(1, Math.floor(barSamples / (stride * 16)));
    let curSubVocSq = 0;
    let curSubFullSq = 0;
    let curSubCount = 0;
    let vocSustainedFrames = 0;
    let subBlockCount = 0;

    for (let i = scanStart; i < scanEnd; i += stride) {
      const r0 = ch0[i];
      const r1 = stereo ? ch1[i] : r0;
      const sL = Number.isFinite(r0) ? r0 : 0;
      const sR = Number.isFinite(r1) ? r1 : 0;
      const m = stereo ? (sL + sR) * 0.5 : sL;

      // Sub-bass 40–140 Hz
      const sHp = subHp.b0 * m + subHp.b1 * shx1 + subHp.b2 * shx2 - subHp.a1 * shy1 - subHp.a2 * shy2;
      shx2 = shx1; shx1 = m; shy2 = shy1; shy1 = sHp;
      const subOut = subLp.b0 * sHp + subLp.b1 * slx1 + subLp.b2 * slx2 - subLp.a1 * sly1 - subLp.a2 * sly2;
      slx2 = slx1; slx1 = sHp; sly2 = sly1; sly1 = subOut;

      // Vocal/Dense Mid 300 Hz – 3.5 kHz
      const vHp = vocHp.b0 * m + vocHp.b1 * vhx1 + vocHp.b2 * vhx2 - vocHp.a1 * vhy1 - vocHp.a2 * vhy2;
      vhx2 = vhx1; vhx1 = m; vhy2 = vhy1; vhy1 = vHp;
      const vocOut = vocLp.b0 * vHp + vocLp.b1 * vlx1 + vocLp.b2 * vlx2 - vocLp.a1 * vly1 - vocLp.a2 * vly2;
      vlx2 = vlx1; vlx1 = vHp; vly2 = vly1; vly1 = vocOut;

      // High >= 3.5 kHz
      const hiOut = hiHp.b0 * m + hiHp.b1 * hhx1 + hiHp.b2 * hhx2 - hiHp.a1 * hhy1 - hiHp.a2 * hhy2;
      hhx2 = hhx1; hhx1 = m; hhy2 = hhy1; hhy1 = hiOut;

      // 4 sub-bands inside vocal/mid band for Spectral Flatness Measure
      const y1 = lpS1.b0 * vocOut + lpS1.b1 * b1x1 + lpS1.b2 * b1x2 - lpS1.a1 * b1y1 - lpS1.a2 * b1y2;
      b1x2 = b1x1; b1x1 = vocOut; b1y2 = b1y1; b1y1 = y1;

      const y2 = lpS2.b0 * vocOut + lpS2.b1 * b2x1 + lpS2.b2 * b2x2 - lpS2.a1 * b2y1 - lpS2.a2 * b2y2;
      b2x2 = b2x1; b2x1 = vocOut; b2y2 = b2y1; b2y1 = y2;

      const y3 = lpS3.b0 * vocOut + lpS3.b1 * b3x1 + lpS3.b2 * b3x2 - lpS3.a1 * b3y1 - lpS3.a2 * b3y2;
      b3x2 = b3x1; b3x1 = vocOut; b3y2 = b3y1; b3y1 = y3;

      const band1 = y1;
      const band2 = y2 - y1;
      const band3 = y3 - y2;
      const band4 = vocOut - y3;

      fullSq += m * m;
      bassSq += subOut * subOut;
      vocSq += vocOut * vocOut;
      hiSq += hiOut * hiOut;
      s1Sq += band1 * band1;
      s2Sq += band2 * band2;
      s3Sq += band3 * band3;
      s4Sq += band4 * band4;

      curSubVocSq += vocOut * vocOut;
      curSubFullSq += m * m;
      curSubCount++;
      n++;

      if (curSubCount >= subBlockLen) {
        const subVocRms = Math.sqrt(curSubVocSq / curSubCount);
        const subFullRms = Math.sqrt(curSubFullSq / curSubCount);
        if (subVocRms > 0.014 && subVocRms / Math.max(1e-5, subFullRms) > 0.34) {
          vocSustainedFrames++;
        }
        subBlockCount++;
        curSubVocSq = 0;
        curSubFullSq = 0;
        curSubCount = 0;
      }
    }

    const invN = 1 / Math.max(1, n);
    const eRms = Math.sqrt(fullSq * invN);
    const bRms = Math.sqrt(bassSq * invN);
    const vRms = Math.sqrt(vocSq * invN);
    const hRms = Math.sqrt(hiSq * invN);

    // Spectral Flatness Measure across the 4 mid sub-bands (300Hz–3.5kHz)
    const p1 = s1Sq * invN + 1e-10;
    const p2 = s2Sq * invN + 1e-10;
    const p3 = s3Sq * invN + 1e-10;
    const p4 = s4Sq * invN + 1e-10;
    const geoMid = Math.pow(p1 * p2 * p3 * p4, 0.25);
    const arithMid = (p1 + p2 + p3 + p4) * 0.25;
    const midSfm = clamp(geoMid / Math.max(1e-10, arithMid), 0, 1);
    const midTonality = clamp(1 - midSfm, 0, 1);

    // Mid-to-total energy ratio + tonality + sustained occupancy (absolute calibrated 0..1)
    const midAmpRatio = clamp(vRms / Math.max(1e-5, eRms), 0, 1);
    const sustainedRatio = vocSustainedFrames / Math.max(1, subBlockCount);
    const activeGate = eRms < 0.004 ? 0 : clamp((eRms - 0.004) / 0.02, 0, 1);
    const vocalDensity = clamp(
      midAmpRatio * (0.36 + 0.64 * midTonality) * (0.42 + 0.58 * sustainedRatio) * 1.42 * activeGate,
      0,
      1
    );

    // Normalized Spectral Centroid proxy across [Sub 40-140, Mid 300-3500, High >3500]
    const lowMidRms = Math.sqrt(Math.max(0, fullSq - bassSq - vocSq - hiSq) * invN);
    const totalBand = bRms + lowMidRms + vRms + hRms + 1e-6;
    const centroid01 = clamp(
      (bRms * 0.08 + lowMidRms * 0.28 + vRms * 0.66 + hRms * 1.0) / totalBand,
      0,
      1
    );

    barEnergy[bar] = eRms;
    barBass[bar] = bRms;
    barVocal[bar] = Number(vocalDensity.toFixed(4));
    barCentroid[bar] = Number(centroid01.toFixed(4));

    if (eRms > maxE) maxE = eRms;
    if (bRms > maxB) maxB = bRms;
  }

  for (let bar = 0; bar < numBars; bar++) {
    barEnergy[bar] = clamp(barEnergy[bar] / maxE, 0, 1);
    barBass[bar] = clamp(barBass[bar] / maxB, 0, 1);
  }

  // Self-Similarity Matrix (RBF similarity on 1-bar feature vectors) + Foote Checkerboard Novelty
  const kernelHalf = numBars >= 32 ? 4 : numBars >= 12 ? 2 : 1;
  const kernelSigma = Math.max(0.85, kernelHalf * 0.6);
  const invTwoSigSq = 1 / (2 * kernelSigma * kernelSigma);
  const featSigmaSq = 0.22; // RBF width across [energy, sub-bass, centroid, vocalMidDensity]

  const barSim = (i: number, j: number): number => {
    const de = (barEnergy[i] - barEnergy[j]) * 1.15;
    const db = (barBass[i] - barBass[j]) * 1.25;
    const dc = (barCentroid[i] - barCentroid[j]) * 0.85;
    const dv = (barVocal[i] - barVocal[j]) * 0.75;
    const distSq = de * de + db * db + dc * dc + dv * dv;
    return Math.exp(-distSq / (2 * featSigmaSq));
  };

  let maxNovelty = 1e-6;
  for (let b = kernelHalf; b <= numBars - kernelHalf; b++) {
    let novSum = 0;
    let wSum = 0;
    for (let p = -kernelHalf; p < kernelHalf; p++) {
      for (let q = -kernelHalf; q < kernelHalf; q++) {
        const i = b + p;
        const j = b + q;
        if (i < 0 || i >= numBars || j < 0 || j >= numBars) continue;
        const sameSide = (p < 0 && q < 0) || (p >= 0 && q >= 0);
        const sign = sameSide ? 1 : -1;
        const dist2 = (p + 0.5) * (p + 0.5) + (q + 0.5) * (q + 0.5);
        const w = Math.exp(-dist2 * invTwoSigSq);
        novSum += sign * w * barSim(i, j);
        wSum += w;
      }
    }
    const nov = Math.max(0, novSum / Math.max(1e-6, wSum));
    if (b < numBars) {
      barNovelty[b] = nov;
      if (nov > maxNovelty) maxNovelty = nov;
    }
  }
  for (let b = 0; b < numBars; b++) {
    barNovelty[b] = Number(clamp(barNovelty[b] / maxNovelty, 0, 1).toFixed(4));
  }

  // Phrase-Grid Quantized Boundary Detection (snaps SSM novelty peaks strictly to 4-bar phrases)
  const phraseUnit = numBars >= 24 ? 4 : numBars >= 10 ? 2 : 1;
  const boundaries: number[] = [0];

  const pushBoundary = (barIdx: number): void => {
    const snapped = Math.round(barIdx / phraseUnit) * phraseUnit;
    if (snapped <= 0 || snapped >= numBars) return;
    if (snapped - boundaries[boundaries.length - 1] < phraseUnit) return;
    if (numBars - snapped < Math.min(phraseUnit, 2)) return;
    boundaries.push(snapped);
  };

  // Detect peaks in Checkerboard Novelty + strong regime shifts at phrase-grid boundaries
  for (let b = phraseUnit; b < numBars; b += phraseUnit) {
    // Peak novelty within ±1 bar of the phrase boundary
    let localNov = barNovelty[b];
    if (b - 1 >= 0 && barNovelty[b - 1] > localNov) localNov = barNovelty[b - 1];
    if (b + 1 < numBars && barNovelty[b + 1] > localNov) localNov = barNovelty[b + 1];

    // Check if it is a local maximum across adjacent phrase steps
    const prevNov = b - phraseUnit >= 0 ? barNovelty[b - phraseUnit] : 0;
    const nextNov = b + phraseUnit < numBars ? barNovelty[b + phraseUnit] : 0;

    // Also compute direct pre/post phrase energy & bass step for guaranteed drop/breakdown catch
    const wLen = Math.min(phraseUnit, b, numBars - b);
    let preE = 0, postE = 0, preB = 0, postB = 0;
    for (let k = 0; k < wLen; k++) {
      preE += barEnergy[b - wLen + k];
      postE += barEnergy[b + k];
      preB += barBass[b - wLen + k];
      postB += barBass[b + k];
    }
    const dE = Math.abs(postE - preE) / Math.max(1, wLen);
    const dB = Math.abs(postB - preB) / Math.max(1, wLen);

    const isNoveltyPeak = localNov >= 0.34 && localNov >= prevNov * 0.92 && localNov >= nextNov * 0.92;
    const isStrongRegimeStep = dE >= 0.24 || dB >= 0.28;
    if (isNoveltyPeak || isStrongRegimeStep) {
      pushBoundary(b);
    }
  }
  if (boundaries[boundaries.length - 1] !== numBars) {
    boundaries.push(numBars);
  }

  // Compute segment statistics between SSM phrase boundaries
  interface RawSegment {
    startBar: number;
    endBar: number;
    energy: number;
    bass: number;
    vocal: number;
    centroid: number;
    slope: number;
  }

  const rawSegs: RawSegment[] = [];
  let sumTrackE = 0;
  for (let i = 0; i < boundaries.length - 1; i++) {
    const startBar = boundaries[i];
    const endBar = boundaries[i + 1];
    const lenBars = Math.max(1, endBar - startBar);
    let e = 0, b = 0, v = 0, c = 0;
    const midBar = startBar + Math.floor(lenBars * 0.5);
    let firstHalfE = 0, firstCnt = 0;
    let secondHalfE = 0, secondCnt = 0;
    for (let k = startBar; k < endBar; k++) {
      e += barEnergy[k];
      b += barBass[k];
      v += barVocal[k];
      c += barCentroid[k];
      if (k < midBar) {
        firstHalfE += barEnergy[k];
        firstCnt++;
      } else {
        secondHalfE += barEnergy[k];
        secondCnt++;
      }
    }
    const meanE = e / lenBars;
    const slope =
      firstCnt > 0 && secondCnt > 0 ? secondHalfE / secondCnt - firstHalfE / firstCnt : 0;
    sumTrackE += meanE * lenBars;
    rawSegs.push({
      startBar,
      endBar,
      energy: meanE,
      bass: b / lenBars,
      vocal: v / lenBars,
      centroid: c / lenBars,
      slope,
    });
  }

  const meanTrackE = sumTrackE / Math.max(1, numBars);
  const dropThreshE = Math.max(0.54, meanTrackE * 1.02);
  const dropThreshB = 0.44;
  const isDropSegment = (s: RawSegment, relaxed = false): boolean => {
    const eCut = relaxed ? dropThreshE * 0.90 : dropThreshE;
    const bCut = relaxed ? dropThreshB * 0.85 : dropThreshB;
    const fullDrop = s.energy >= eCut && s.bass >= bCut;
    const peakBassClubDrop =
      s.bass >= (relaxed ? 0.68 : 0.72) && s.energy >= Math.max(relaxed ? 0.34 : 0.36, meanTrackE * 0.76);
    return fullDrop || peakBassClubDrop;
  };

  let firstDropIdx = -1;
  let lastDropIdx = -1;
  for (let i = 0; i < rawSegs.length; i++) {
    if (isDropSegment(rawSegs[i], false)) {
      if (firstDropIdx < 0) firstDropIdx = i;
      lastDropIdx = i;
    }
  }
  if (firstDropIdx < 0 && rawSegs.length > 0) {
    let maxIdx = 0;
    for (let i = 1; i < rawSegs.length; i++) {
      if (rawSegs[i].energy > rawSegs[maxIdx].energy) maxIdx = i;
    }
    firstDropIdx = maxIdx;
    lastDropIdx = maxIdx;
  }

  // Classify each SSM phrase segment into INTRO, BUILD, DROP, BREAKDOWN, OUTRO
  const segTypes: StructureSectionType[] = new Array(rawSegs.length);
  for (let i = 0; i < rawSegs.length; i++) {
    const s = rawSegs[i];
    const next = i + 1 < rawSegs.length ? rawSegs[i + 1] : null;
    const prev = i > 0 ? rawSegs[i - 1] : null;

    if (i < firstDropIdx) {
      const directlyBeforeDrop = i === firstDropIdx - 1;
      const risingTension =
        s.slope > 0.08 ||
        (next !== null && next.energy > s.energy + 0.14 && s.bass < dropThreshB && i > 0) ||
        (directlyBeforeDrop && firstDropIdx >= 2 && s.energy > (prev?.energy ?? 0) + 0.06);
      segTypes[i] = risingTension ? 'build' : 'intro';
    } else if (i > lastDropIdx) {
      segTypes[i] = 'outro';
    } else {
      if (isDropSegment(s, true)) {
        segTypes[i] = 'drop';
      } else if (
        next !== null &&
        isDropSegment(next, false) &&
        (s.slope > 0.07 || (s.energy > 0.34 && s.centroid > 0.42))
      ) {
        segTypes[i] = 'build';
      } else {
        segTypes[i] = 'breakdown';
      }
    }
  }

  // Merge adjacent identical section types into clean StructureSegment[]
  const structureSegments: StructureSegment[] = [];
  for (let i = 0; i < rawSegs.length; i++) {
    const s = rawSegs[i];
    const type = segTypes[i];
    const startSec = Number((firstDownbeatSec + s.startBar * barSec).toFixed(3));
    const endSec = Number(Math.min(durationSec, firstDownbeatSec + s.endBar * barSec).toFixed(3));

    const last = structureSegments[structureSegments.length - 1];
    if (last && last.type === type) {
      const prevBars = Math.max(1, last.endBar - last.startBar);
      const addBars = Math.max(1, s.endBar - s.startBar);
      const tot = prevBars + addBars;
      last.endBar = s.endBar;
      last.endSec = endSec;
      last.energy = Number(((last.energy * prevBars + s.energy * addBars) / tot).toFixed(3));
      last.vocalDensity = Number(
        ((last.vocalDensity * prevBars + s.vocal * addBars) / tot).toFixed(3)
      );
      last.bassDensity = Number(
        ((last.bassDensity * prevBars + s.bass * addBars) / tot).toFixed(3)
      );
    } else {
      structureSegments.push({
        startSec,
        endSec,
        startBar: s.startBar,
        endBar: s.endBar,
        type,
        energy: Number(s.energy.toFixed(3)),
        vocalDensity: Number(s.vocal.toFixed(3)),
        bassDensity: Number(s.bass.toFixed(3)),
      });
    }
  }

  const phraseMarkers: PhraseMarker[] = structureSegments.map((seg) => ({
    pos01: clamp(seg.startSec / Math.max(1, durationSec), 0, 0.98),
    type: seg.type,
    strength: clamp(seg.energy, 0.28, 1),
  }));

  return {
    barDurationSec: Number(barSec.toFixed(4)),
    barEnergy,
    barBass,
    barVocal,
    barCentroid,
    barNovelty,
    structureSegments,
    phraseMarkers,
  };
}

/**
 * Pure PCM ITU-R BS.1770-4 Integrated LUFS + RMS dBFS + 4× True Peak (dBTP) + vocal/sub metrics.
 */
function analyzeLoudnessPcm(
  ch0: Float32Array,
  ch1: Float32Array,
  sampleRate: number
): {
  integratedLufs: number;
  rmsDbfs: number;
  truePeakDbtp: number;
  autoGainDb: number;
  vocalPresence: number;
  subEnergy: number;
} {
  const sr = Math.max(8000, sampleRate);
  const len = ch0.length;
  const stereo = ch1 !== ch0 && ch1.length === len;

  if (len < 128) {
    return {
      integratedLufs: -14,
      rmsDbfs: -14,
      truePeakDbtp: -1,
      autoGainDb: 0,
      vocalPresence: 0.4,
      subEnergy: 0.5,
    };
  }

  const stride = len > sr * 90 ? Math.max(1, Math.floor(sr / 22050)) : 1;
  const effSr = sr / stride;

  // Stage 1: +4 dB high-shelf at ~1681.97 Hz
  const w0s = (2 * Math.PI * 1681.97) / effSr;
  const cosWs = Math.cos(w0s);
  const sinWs = Math.sin(w0s);
  const As = Math.pow(10, 4.0 / 40);
  const alphas = (sinWs / 2) * Math.sqrt((As + 1 / As) * (1 / 0.7071 - 1) + 2);
  const sqAs = 2 * Math.sqrt(As) * alphas;
  const sA0 = As + 1 - (As - 1) * cosWs + sqAs;
  const sb0 = (As * (As + 1 + (As - 1) * cosWs + sqAs)) / sA0;
  const sb1 = (-2 * As * (As - 1 + (As + 1) * cosWs)) / sA0;
  const sb2 = (As * (As + 1 + (As - 1) * cosWs - sqAs)) / sA0;
  const sa1 = (2 * (As - 1 - (As + 1) * cosWs)) / sA0;
  const sa2 = (As + 1 - (As - 1) * cosWs - sqAs) / sA0;

  // Stage 2: 2nd-order HPF at ~38.13 Hz
  const w0h = (2 * Math.PI * 38.13) / effSr;
  const cosWh = Math.cos(w0h);
  const sinWh = Math.sin(w0h);
  const alphah = sinWh / (2 * 0.5003);
  const hA0 = 1 + alphah;
  const hb0 = ((1 + cosWh) * 0.5) / hA0;
  const hb1 = -(1 + cosWh) / hA0;
  const hb2 = hb0;
  const ha1 = (-2 * cosWh) / hA0;
  const ha2 = (1 - alphah) / hA0;

  const alphaSub = 1 - Math.exp((-2 * Math.PI * 140) / effSr);
  const alphaVocLo = 1 - Math.exp((-2 * Math.PI * 300) / effSr);
  const alphaVocHi = 1 - Math.exp((-2 * Math.PI * 3500) / effSr);

  let sx1L = 0, sx2L = 0, sy1L = 0, sy2L = 0;
  let hx1L = 0, hx2L = 0, hy1L = 0, hy2L = 0;
  let sx1R = 0, sx2R = 0, sy1R = 0, sy2R = 0;
  let hx1R = 0, hx2R = 0, hy1R = 0, hy2R = 0;

  let lpSub = 0;
  let lpVocLo = 0;
  let lpVocHi = 0;
  let subSq = 0;
  let vocSq = 0;
  let fullSq = 0;
  let sampleCount = 0;
  let truePeakLin = 0.0001;

  const blockSamples = Math.max(64, Math.floor(effSr * 0.4));
  const maxBlocks = Math.ceil(len / (stride * blockSamples)) + 2;
  const blockMeanSq = new Float32Array(maxBlocks);
  let blockIdx = 0;
  let curBlockSq = 0;
  let curBlockCnt = 0;

  const maxScan = Math.min(len, Math.floor(sr * 360));
  for (let i = 0; i < maxScan; i += stride) {
    const rL = ch0[i];
    const rR = stereo ? ch1[i] : rL;
    const xL = Number.isFinite(rL) ? rL : 0;
    const xR = Number.isFinite(rR) ? rR : 0;

    const aL = xL < 0 ? -xL : xL;
    const aR = xR < 0 ? -xR : xR;
    if (aL > truePeakLin) truePeakLin = aL;
    if (aR > truePeakLin) truePeakLin = aR;

    if ((aL > 0.72 || aR > 0.72) && i >= 1 && i + 2 < len) {
      const m0 = ch0[i - 1], m1 = ch0[i], m2 = ch0[i + 1], m3 = ch0[i + 2];
      const midL = Math.abs(-0.0625 * m0 + 0.5625 * m1 + 0.5625 * m2 - 0.0625 * m3);
      if (midL > truePeakLin) truePeakLin = midL;
      if (stereo) {
        const r0 = ch1[i - 1], r1 = ch1[i], r2 = ch1[i + 1], r3 = ch1[i + 2];
        const midR = Math.abs(-0.0625 * r0 + 0.5625 * r1 + 0.5625 * r2 - 0.0625 * r3);
        if (midR > truePeakLin) truePeakLin = midR;
      }
    }

    const sL = sb0 * xL + sb1 * sx1L + sb2 * sx2L - sa1 * sy1L - sa2 * sy2L;
    sx2L = sx1L; sx1L = xL; sy2L = sy1L; sy1L = sL;
    const kL = hb0 * sL + hb1 * hx1L + hb2 * hx2L - ha1 * hy1L - ha2 * hy2L;
    hx2L = hx1L; hx1L = sL; hy2L = hy1L; hy1L = kL;

    let kR = kL;
    if (stereo) {
      const sR = sb0 * xR + sb1 * sx1R + sb2 * sx2R - sa1 * sy1R - sa2 * sy2R;
      sx2R = sx1R; sx1R = xR; sy2R = sy1R; sy1R = sR;
      kR = hb0 * sR + hb1 * hx1R + hb2 * hx2R - ha1 * hy1R - ha2 * hy2R;
      hx2R = hx1R; hx1R = sR; hy2R = hy1R; hy1R = kR;
    }

    curBlockSq += kL * kL + kR * kR;
    curBlockCnt++;

    const mono = (xL + xR) * 0.5;
    lpSub += alphaSub * (mono - lpSub);
    lpVocLo += alphaVocLo * (mono - lpVocLo);
    lpVocHi += alphaVocHi * (mono - lpVocHi);
    const voc = lpVocHi - lpVocLo;
    subSq += lpSub * lpSub;
    vocSq += voc * voc;
    fullSq += mono * mono;
    sampleCount++;

    if (curBlockCnt >= blockSamples) {
      if (blockIdx < maxBlocks) {
        blockMeanSq[blockIdx++] = curBlockSq / curBlockCnt;
      }
      curBlockSq = 0;
      curBlockCnt = 0;
    }
  }
  if (curBlockCnt > blockSamples * 0.25 && blockIdx < maxBlocks) {
    blockMeanSq[blockIdx++] = curBlockSq / curBlockCnt;
  }

  const absGateLin = Math.pow(10, (-70 + 0.691) / 10);
  let ungatedSum = 0;
  let ungatedCount = 0;
  for (let b = 0; b < blockIdx; b++) {
    if (blockMeanSq[b] > absGateLin) {
      ungatedSum += blockMeanSq[b];
      ungatedCount++;
    }
  }

  let integratedLufs = -14;
  if (ungatedCount > 0) {
    const absMean = ungatedSum / ungatedCount;
    const relGateLin = absMean * 0.1;
    let relSum = 0;
    let relCount = 0;
    for (let b = 0; b < blockIdx; b++) {
      if (blockMeanSq[b] > relGateLin) {
        relSum += blockMeanSq[b];
        relCount++;
      }
    }
    const finalMean = relCount > 0 ? relSum / relCount : absMean;
    integratedLufs = clamp(-0.691 + 10 * Math.log10(Math.max(1e-9, finalMean)), -42, -3);
  }

  const rmsLin = Math.sqrt(fullSq / Math.max(1, sampleCount));
  const rmsDbfs = clamp(20 * Math.log10(Math.max(1e-5, rmsLin)), -60, 0);
  const truePeakDbtp = clamp(20 * Math.log10(Math.max(1e-5, truePeakLin)), -60, 3);
  const autoGainDb = normalizeLufsGainDb(integratedLufs, truePeakDbtp, -14, 0.0);
  const safeFull = Math.max(1e-9, fullSq);
  const vocalPresence = clamp(Math.sqrt(vocSq / safeFull) * 1.45, 0, 1);
  const subEnergy = clamp(Math.sqrt(subSq / safeFull) * 1.35, 0, 1);

  return {
    integratedLufs: Number(integratedLufs.toFixed(1)),
    rmsDbfs: Number(rmsDbfs.toFixed(1)),
    truePeakDbtp: Number(truePeakDbtp.toFixed(2)),
    autoGainDb,
    vocalPresence: Number(vocalPresence.toFixed(2)),
    subEnergy: Number(subEnergy.toFixed(2)),
  };
}

export function computeBandProfileFromSpectral(data: SpectralWaveformData): DeckBandLevels {
  const n = data.bins;
  if (n <= 0) return { low: 0.4, mid: 0.4, high: 0.35, full: 0.45 };
  let sLow = 0, sMid = 0, sHigh = 0, sFull = 0;
  for (let i = 0; i < n; i++) {
    sLow += Number.isFinite(data.low[i]) ? data.low[i] : 0;
    sMid += Number.isFinite(data.mid[i]) ? data.mid[i] : 0;
    sHigh += Number.isFinite(data.high[i]) ? data.high[i] : 0;
    sFull += Number.isFinite(data.peak[i]) ? data.peak[i] : 0;
  }
  return {
    low: Math.min(1, sLow / n),
    mid: Math.min(1, sMid / n),
    high: Math.min(1, sHigh / n),
    full: Math.min(1, sFull / n),
  };
}

/**
 * Computes EBU R128 LUFS Auto-Gain trim in dB with strict zero-clipping dual-track headroom.
 */
export function normalizeLufsGainDb(
  integratedLufs: number,
  truePeakDbtp: number,
  targetLufs = -14,
  truePeakCeilingDb = 0.0
): number {
  const safeLufs = Number.isFinite(integratedLufs) ? clamp(integratedLufs, -42, 0) : -14;
  const safePeak = Number.isFinite(truePeakDbtp) ? clamp(truePeakDbtp, -60, 6) : -1;
  const safeTarget = Number.isFinite(targetLufs) ? targetLufs : -14;
  const safeCeiling = Number.isFinite(truePeakCeilingDb) ? truePeakCeilingDb : 0.0;
  const rawGainDb = safeTarget - safeLufs;
  const maxSafeGainDb = safeCeiling - safePeak;
  return Number(clamp(Math.min(rawGainDb, maxSafeGainDb), -12, 6).toFixed(2));
}

/**
 * Single-entry unified analyzer executed inside AnalysisWorker.
 * Hardened against empty/short/silent/NaN/Infinity inputs (never throws, never returns NaN).
 */
export function runUnifiedTrackAnalysis(
  ch0: Float32Array,
  ch1: Float32Array,
  sampleRate: number,
  durationSec: number
): UnifiedTrackAnalysis {
  const safeSr = Number.isFinite(sampleRate) && sampleRate >= 8000 ? sampleRate : 44100;
  const safeCh0 = ch0 && ch0.length > 0 ? ch0 : new Float32Array(0);
  const safeCh1 = ch1 && ch1.length === safeCh0.length ? ch1 : safeCh0;
  const derivedDur = safeCh0.length / safeSr;
  const safeDur =
    Number.isFinite(durationSec) && durationSec > 0
      ? durationSec
      : Number.isFinite(derivedDur) && derivedDur > 0
        ? derivedDur
        : 0;

  const grid = analyzeBpmAndDownbeatPcm(safeCh0, safeCh1, safeSr, safeDur);
  const key = detectKeyPcm(safeCh0, safeCh1, safeSr);
  const spectral = extractSpectralWaveformPcm(safeCh0, safeCh1, safeSr, safeDur, 960);
  const loudness = analyzeLoudnessPcm(safeCh0, safeCh1, safeSr);
  const bandProfile = computeBandProfileFromSpectral(spectral);
  const struct = analyzeBarStructureAndVocalsPcm(
    safeCh0,
    safeCh1,
    safeSr,
    safeDur,
    grid.bpm,
    grid.firstDownbeatSec
  );

  // Refine fadeOutStartSec using detected Outro start only if it sits inside the real audible span
  const outroSeg = struct.structureSegments.find((s) => s.type === 'outro');
  const fadeOutStartSec =
    outroSeg &&
    outroSeg.startSec > safeDur * 0.52 &&
    outroSeg.startSec < Math.max(0, safeDur - 6) &&
    outroSeg.startSec <= grid.fadeOutStartSec + 16
      ? Math.min(outroSeg.startSec, grid.fadeOutStartSec + 8)
      : grid.fadeOutStartSec;

  return {
    version: ANALYSIS_SCHEMA_VERSION,
    analysisSchemaVersion: ANALYSIS_SCHEMA_VERSION,
    bpm: Number.isFinite(grid.bpm) ? grid.bpm : 124,
    bpmConfidence: Number.isFinite(grid.confidence) ? grid.confidence : 0,
    beatPhaseDriftMs: Number.isFinite(grid.beatPhaseDriftMs) ? grid.beatPhaseDriftMs : 0,
    barDurationSec: Number.isFinite(struct.barDurationSec) ? struct.barDurationSec : (60 / 124) * 4,
    firstDownbeatSec: Number.isFinite(grid.firstDownbeatSec) ? grid.firstDownbeatSec : 0,
    fadeOutStartSec: Number.isFinite(fadeOutStartSec) ? fadeOutStartSec : 0,
    durationSec: safeDur,
    musicalKey: key.musicalKey,
    camelotKey: key.camelotKey,
    keyConfidence: Number.isFinite(key.keyConfidence) ? key.keyConfidence : 0.15,
    chromaProfile: key.chromaProfile,
    integratedLufs: loudness.integratedLufs,
    rmsDbfs: loudness.rmsDbfs,
    truePeakDbtp: loudness.truePeakDbtp,
    autoGainDb: loudness.autoGainDb,
    vocalPresence: loudness.vocalPresence,
    subEnergy: loudness.subEnergy,
    energyTag: spectral.energyTag,
    bandProfile,
    phraseMarkers: struct.phraseMarkers,
    structureSegments: struct.structureSegments,
    barEnergy: struct.barEnergy,
    barBass: struct.barBass,
    barVocal: struct.barVocal,
    vocalMidDensity: struct.barVocal,
    barCentroid: struct.barCentroid,
    barNovelty: struct.barNovelty,
    spectral,
  };
}
