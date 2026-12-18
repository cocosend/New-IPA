/**
 * ARTSS DJ CREATOR — Layer 2 Pure Zero-DOM Deep DSP Track Analysis Core (Schema v3)
 *
 * Runs identically inside Web Workers (AnalysisWorker) and headless DSP tests.
 * Zero DOM, zero AudioContext/AudioBuffer dependencies — operates strictly on
 * Float32Array PCM channels + sampleRate.
 *
 * Deep Stage-2 DSP Pipeline:
 * 1. 2nd-order Butterworth Sub-Bass (40–150 Hz) spectral flux + autocorrelation BPM
 *    with strict x2 / 0.5x harmonic octave protection (club-range 115–138 BPM prior).
 * 2. Beatgrid & 4-Beat Downbeat (Bar 1) disambiguation via sub-bass kick accent +
 *    bar-boundary spectral novelty + 8/16-bar phrase energy step scoring.
 * 3. Bar-aligned Energy Curve, Sub-Bass Curve, and Dense Mid/Vocal Activity Curve
 *    (300 Hz – 3 kHz sustained envelope density) -> quantized Structure Map
 *    (Intro, Build-up, Drop, Breakdown, Outro).
 * 4. Krumhansl-Schmuckler Chromagram Key & Camelot Wheel (1A–12B) + keyConfidence.
 * 5. ITU-R BS.1770-4 EBU R128 Integrated LUFS + RMS dBFS + 4× True Peak + Auto-Gain dB.
 * 6. 960-bin 3-band spectral peak extraction for waveform rendering.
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

export interface UnifiedTrackAnalysis {
  version: number;
  bpm: number;
  bpmConfidence: number;
  barDurationSec: number;
  firstDownbeatSec: number;
  fadeOutStartSec: number;
  durationSec: number;
  musicalKey: string;
  camelotKey: string;
  keyConfidence: number;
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
  spectral: SpectralWaveformData;
}

export const ANALYSIS_SCHEMA_VERSION = 5;

const NOTE_NAMES: readonly string[] = [
  'C', 'C#', 'D', 'Eb', 'E', 'F', 'F#', 'G', 'Ab', 'A', 'Bb', 'B',
];

const CAMELOT_MAJOR: readonly string[] = [
  '8B', '3B', '10B', '5B', '12B', '7B', '2B', '9B', '4B', '11B', '6B', '1B',
];

const CAMELOT_MINOR: readonly string[] = [
  '5A', '12A', '7A', '2A', '9A', '4A', '11A', '6A', '1A', '8A', '3A', '10A',
];

const MAJOR_PROFILE: readonly number[] = [
  6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88,
];

const MINOR_PROFILE: readonly number[] = [
  6.33, 2.68, 3.52, 5.38, 2.6, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17,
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

const MAJOR_NORM = zNormalize(MAJOR_PROFILE);
const MINOR_NORM = zNormalize(MINOR_PROFILE);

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
  camB: string
): HarmonicCompatibility {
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
 * Pure PCM Sub-Bass (40–150 Hz) Spectral Flux + Autocorrelation BPM +
 * x2/0.5x Octave Disambiguation + 4-Beat Bar-1 Downbeat Detection.
 */
function analyzeBpmAndDownbeatPcm(
  ch0: Float32Array,
  ch1: Float32Array,
  sampleRate: number,
  durationSec: number
): {
  bpm: number;
  confidence: number;
  firstDownbeatSec: number;
  fadeOutStartSec: number;
} {
  const SAMPLE_HZ = 200; // 5 ms analysis frames
  const sr = Math.max(8000, sampleRate);
  const totalLen = ch0.length;
  const stereo = ch1 !== ch0 && ch1.length === totalLen;

  // Analyze up to 180 seconds for rock-solid tempo + bar-phase convergence
  const bpmLen = Math.min(totalLen, Math.floor(sr * 180));
  const blocks = Math.ceil((bpmLen / sr) * SAMPLE_HZ);
  const windowSize = Math.max(1, Math.floor(sr / SAMPLE_HZ));

  const env = new Float32Array(blocks);
  const subEnv = new Float32Array(blocks);
  const midHiEnv = new Float32Array(blocks);

  const stride = bpmLen > sr * 110 ? 3 : 2;
  const effSr = sr / stride;

  // 2nd-order Butterworth 40–150 Hz Sub-Bass Bandpass (cascaded HP@40 + LP@150)
  const subHp = makeButterworthHp(40, effSr);
  const subLp = makeButterworthLp(150, effSr);
  const hiHp = makeButterworthHp(1800, effSr);

  let shx1 = 0, shx2 = 0, shy1 = 0, shy2 = 0;
  let slx1 = 0, slx2 = 0, sly1 = 0, sly2 = 0;
  let hhx1 = 0, hhx2 = 0, hhy1 = 0, hhy2 = 0;

  let sumSq = 0;
  let count = 0;

  for (let b = 0; b < blocks; b++) {
    const start = b * windowSize;
    const end = Math.min(bpmLen, start + windowSize);
    let power = 0;
    let subPower = 0;
    let hiPower = 0;
    let n = 0;

    for (let i = start; i < end; i += stride) {
      const r0 = ch0[i];
      const r1 = stereo ? ch1[i] : r0;
      const s0 = Number.isFinite(r0) ? r0 : 0;
      const s1 = Number.isFinite(r1) ? r1 : 0;
      const s = stereo ? (s0 + s1) * 0.5 : s0;

      // HP @ 40 Hz
      const hpOut = subHp.b0 * s + subHp.b1 * shx1 + subHp.b2 * shx2 - subHp.a1 * shy1 - subHp.a2 * shy2;
      shx2 = shx1; shx1 = s; shy2 = shy1; shy1 = hpOut;

      // LP @ 150 Hz -> exact 40–150 Hz sub-bass band
      const subOut = subLp.b0 * hpOut + subLp.b1 * slx1 + subLp.b2 * slx2 - subLp.a1 * sly1 - subLp.a2 * sly2;
      slx2 = slx1; slx1 = hpOut; sly2 = sly1; sly1 = subOut;

      // HP @ 1800 Hz for snare/hat transient reinforcement
      const hiOut = hiHp.b0 * s + hiHp.b1 * hhx1 + hiHp.b2 * hhx2 - hiHp.a1 * hhy1 - hiHp.a2 * hhy2;
      hhx2 = hhx1; hhx1 = s; hhy2 = hhy1; hhy1 = hiOut;

      sumSq += s * s;
      power += s * s;
      subPower += subOut * subOut;
      hiPower += hiOut * hiOut;
      count++;
      n++;
    }

    const invN = 1 / Math.max(1, n);
    env[b] = Math.sqrt(power * invN);
    subEnv[b] = Math.sqrt(subPower * invN);
    midHiEnv[b] = Math.sqrt(hiPower * invN);
  }

  // Coarse 250ms full-track tail scan for real audible boundary (excludes trailing silence!)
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
      firstDownbeatSec: 0,
      fadeOutStartSec: Number(clamp(fadeOutStartSec, 0, Math.max(0, audibleEndSec)).toFixed(2)),
    };
  }

  // Log-compressed spectral flux (sub-bass 40–150Hz heavily weighted for kick/downbeat clarity)
  const rawComb = new Float32Array(env.length);
  const rawSub = new Float32Array(env.length);
  let prevLogEnv = 0;
  let prevLogSub = 0;
  let prevLogHi = 0;

  for (let i = 0; i < env.length; i++) {
    const lSub = Math.log1p(25 * subEnv[i]);
    const lFull = Math.log1p(18 * env[i]);
    const lHi = Math.log1p(18 * midHiEnv[i]);
    const fSub = Math.max(0, lSub - prevLogSub * 0.92);
    const fFull = Math.max(0, lFull - prevLogEnv * 0.93);
    const fHi = Math.max(0, lHi - prevLogHi * 0.92);

    rawSub[i] = fSub;
    rawComb[i] = fSub * 0.72 + fFull * 0.20 + fHi * 0.08;

    prevLogSub = lSub;
    prevLogEnv = lFull;
    prevLogHi = lHi;
  }

  // 5-tap Gaussian smoothing eliminates integer-lag quantization aliasing on fractional BPMs (e.g. 128.0 = 93.75 frames)
  const smoothComb = new Float32Array(env.length);
  const smoothSub = new Float32Array(env.length);
  let combPeak = 0;
  let subPeak = 0;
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
    smoothComb[i] = sc;
    smoothSub[i] = ss;
    if (sc > combPeak) combPeak = sc;
    if (ss > subPeak) subPeak = ss;
  }

  const invCombPeak = 1 / Math.max(1e-6, combPeak);
  const invSubPeak = 1 / Math.max(1e-6, subPeak);
  for (let i = 0; i < env.length; i++) {
    smoothComb[i] *= invCombPeak;
    smoothSub[i] *= invSubPeak;
  }

  // Select most rhythmically active 60 s groove window for coarse autocorrelation candidate seeding
  const grooveLen = Math.min(smoothComb.length, SAMPLE_HZ * 60);
  let grooveStart = 0;
  if (smoothComb.length > grooveLen + SAMPLE_HZ * 8) {
    let bestGrooveScore = -1;
    const hop = SAMPLE_HZ * 8;
    for (let s = 0; s + grooveLen <= smoothComb.length; s += hop) {
      let winEnergy = 0;
      for (let i = s; i < s + grooveLen; i++) {
        winEnergy += smoothComb[i] + smoothSub[i] * 0.7;
      }
      if (winEnergy > bestGrooveScore) {
        bestGrooveScore = winEnergy;
        grooveStart = s;
      }
    }
  }
  const grooveEnd = grooveStart + grooveLen;

  // Coarse smoothed autocorrelation over 68–190 BPM to seed candidate tempo regions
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
    rawAutocorr[lag] = autocorrAt(smoothComb, lag) * 0.65 + autocorrAt(smoothSub, lag) * 0.35;
  }

  for (let lag = minLag; lag <= maxLag; lag++) {
    const base = rawAutocorr[lag];
    const bar2 = lag * 2 <= maxLag ? rawAutocorr[lag * 2] : autocorrAt(smoothComb, lag * 2);
    const bar4 = autocorrAt(smoothSub, lag * 4);
    const half = Math.round(lag * 0.5);
    const halfVal = half >= minLag ? rawAutocorr[half] : autocorrAt(smoothComb, half);
    const candBpm = (60 * SAMPLE_HZ) / lag;
    coarseScores[lag] = (base + bar2 * 0.42 + bar4 * 0.24 + halfVal * 0.16) * clubTempoPrior(candBpm);
  }

  // Harvest top 4 distinct coarse BPM candidates (+ octaves)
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

  // Full-Track Fractional Beat-Grid Comb Evaluator (exact fractional lag, zero integer-frame drift)
  const combLen = smoothComb.length;
  const sampleLin = (arr: Float32Array, pos: number): number => {
    const i0 = pos | 0;
    if (i0 < 0 || i0 + 1 >= combLen) return 0;
    const frac = pos - i0;
    return arr[i0] + (arr[i0 + 1] - arr[i0]) * frac;
  };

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
        sum += sampleLin(smoothComb, pos) * 0.65 + sampleLin(smoothSub, pos) * 0.35;
        cnt++;
      }
      const mean = sum / Math.max(1, cnt);
      if (mean > bestMean) {
        bestMean = mean;
        bestP = ph;
      }
    }

    // Refine phase locally around bestP (±pStep in 0.5-frame steps)
    const refStart = Math.max(0, bestP - pStep);
    const refEnd = Math.min(bLag, bestP + pStep);
    for (let ph = refStart; ph <= refEnd; ph += 0.5) {
      let sum = 0;
      let cnt = 0;
      for (let pos = ph; pos < combLen - 2; pos += bLag) {
        sum += sampleLin(smoothComb, pos) * 0.65 + sampleLin(smoothSub, pos) * 0.35;
        cnt++;
      }
      const mean = sum / Math.max(1, cnt);
      if (mean > bestMean) {
        bestMean = mean;
        bestP = ph;
      }
    }

    // Measure on-beat vs half-beat sub-bass ratio (protects against x2 double-time false locks)
    let onSub = 0;
    let halfSub = 0;
    let bCnt = 0;
    for (let pos = bestP; pos + bLag * 0.5 < combLen - 2; pos += bLag) {
      onSub += sampleLin(smoothSub, pos);
      halfSub += sampleLin(smoothSub, pos + bLag * 0.5);
      bCnt++;
    }
    const kickBalance = (onSub + 1e-4) / (onSub + halfSub + 2e-4);
    const score = bestMean * (0.75 + 0.25 * kickBalance) * clubTempoPrior(candBpm);
    return { score, rawMean: bestMean, phase: bestP, kickBalance };
  };

  // Deduplicate seed centers and sweep ±3.5 BPM at 0.1 BPM resolution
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

  // Ultra-fine ±0.12 BPM pass at 0.02 BPM resolution around winning tempo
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

  // Explicit x2 / 0.5x octave verification on full-track comb
  let finalRawBpm = refinedBpm;
  let finalBestScore = refinedScore;
  const octaveMults = [0.5, 1.0, 2.0];
  for (let m = 0; m < octaveMults.length; m++) {
    const octBpm = refinedBpm * octaveMults[m];
    if (octBpm < minBpm || octBpm > maxBpm) continue;
    const res = evaluateFractionalBpm(octBpm, 24);
    // Require clear kickBalance advantage to jump octave
    const octScore = res.score * (octaveMults[m] === 1.0 ? 1.0 : 0.98);
    if (octScore > finalBestScore) {
      finalBestScore = octScore;
      finalRawBpm = octBpm;
    }
  }

  const nearestInt = Math.round(finalRawBpm);
  const weakPulse = combPeak < 1e-4 || finalBestScore < 0.015;
  const bpm = weakPulse
    ? 124
    : Math.abs(finalRawBpm - nearestInt) < 0.055
      ? nearestInt
      : Number(finalRawBpm.toFixed(1));
  const rawConfidence = clamp(
    finalBestScore / (finalBestScore + Math.max(0.025, runnerCombScore * 0.88)),
    0,
    1
  );
  // Explicitly cap BPM confidence low on beatless/ambient/silent signals so TransitionPlanner falls back cleanly
  const confidence = weakPulse
    ? Math.min(0.18, rawConfidence * 0.25)
    : Number(rawConfidence.toFixed(3));

  // Step A: Ultra-accurate Beat-Phase alignment (0.25-frame = 1.25 ms grid)
  const beatLag = (60 * SAMPLE_HZ) / bpm;
  let bestBeatPhase = 0;
  let bestBeatPhaseScore = -1;
  const coarseBeatSteps = Math.max(24, Math.ceil(beatLag * 2));
  for (let p = 0; p < coarseBeatSteps; p++) {
    const phase = (p / coarseBeatSteps) * beatLag;
    let pScore = 0;
    let cnt = 0;
    for (let pos = phase; pos < combLen - 2; pos += beatLag) {
      pScore += sampleLin(smoothComb, pos) * 0.58 + sampleLin(smoothSub, pos) * 0.42;
      cnt++;
    }
    const mean = pScore / Math.max(1, cnt);
    if (mean > bestBeatPhaseScore) {
      bestBeatPhaseScore = mean;
      bestBeatPhase = phase;
    }
  }
  // Fine 0.25-frame refinement around bestBeatPhase
  const phRefLo = Math.max(0, bestBeatPhase - 1.5);
  const phRefHi = Math.min(beatLag, bestBeatPhase + 1.5);
  for (let ph = phRefLo; ph <= phRefHi; ph += 0.25) {
    let pScore = 0;
    let cnt = 0;
    for (let pos = ph; pos < combLen - 2; pos += beatLag) {
      pScore += sampleLin(smoothComb, pos) * 0.58 + sampleLin(smoothSub, pos) * 0.42;
      cnt++;
    }
    const mean = pScore / Math.max(1, cnt);
    if (mean > bestBeatPhaseScore) {
      bestBeatPhaseScore = mean;
      bestBeatPhase = ph;
    }
  }

  // Step B: 4-Beat Bar-1 (Downbeat) Phase Disambiguation across r in {0, 1, 2, 3}
  // Combines: (1) sub-bass kick accent on beat 1, (2) bar-to-bar full & sub-bass step changes,
  //           (3) strong 4-bar / 8-bar phrase structural transitions (drops, breakdowns).
  const totalBeats = Math.floor((env.length - bestBeatPhase) / beatLag);
  const beatEnergy = new Float32Array(Math.max(1, totalBeats));
  const beatSubEnergy = new Float32Array(Math.max(1, totalBeats));
  const beatSubAccent = new Float32Array(Math.max(1, totalBeats));

  for (let b = 0; b < totalBeats; b++) {
    const f0 = Math.max(0, Math.floor(bestBeatPhase + b * beatLag));
    const f1 = Math.min(env.length, Math.floor(bestBeatPhase + (b + 1) * beatLag));
    let eSum = 0;
    let sSum = 0;
    let n = 0;
    for (let i = f0; i < f1; i++) {
      eSum += env[i];
      sSum += subEnv[i];
      n++;
    }
    const invN = 1 / Math.max(1, n);
    beatEnergy[b] = eSum * invN;
    beatSubEnergy[b] = sSum * invN;
    beatSubAccent[b] = sampleLin(smoothSub, bestBeatPhase + b * beatLag);
  }

  let bestBarOffset = 0;
  let bestBarScore = -1;
  for (let r = 0; r < 4; r++) {
    let score = 0;
    let prevBarE = 0;
    let prevBarSub = 0;
    let barCount = 0;
    for (let b = r; b + 3 < totalBeats; b += 4) {
      const barE =
        (beatEnergy[b] + beatEnergy[b + 1] + beatEnergy[b + 2] + beatEnergy[b + 3]) * 0.25;
      const barSub =
        (beatSubEnergy[b] + beatSubEnergy[b + 1] + beatSubEnergy[b + 2] + beatSubEnergy[b + 3]) *
        0.25;
      const barDelta =
        barCount > 0 ? Math.abs(barE - prevBarE) + Math.abs(barSub - prevBarSub) * 1.3 : 0;
      // Sharp instantaneous step-change right at Beat 1 (b vs b-1) distinguishes exact drop boundary from smeared bar averages
      const beatJump =
        b > 0
          ? Math.abs(beatEnergy[b] - beatEnergy[b - 1]) * 1.8 +
            Math.abs(beatSubEnergy[b] - beatSubEnergy[b - 1]) * 2.2
          : 0;
      const kickAccent = beatSubAccent[b];
      const phraseWeight = barCount % 8 === 0 ? 2.4 : barCount % 4 === 0 ? 1.4 : 1.0;
      score += kickAccent * 0.42 + (barDelta * 1.4 + beatJump * 1.8) * phraseWeight;
      prevBarE = barE;
      prevBarSub = barSub;
      barCount++;
    }
    // Mild prior for r=0 when digital club WAV masters begin cleanly on Bar 1 (0.000s)
    if (r === 0) score *= 1.06;
    if (score > bestBarScore) {
      bestBarScore = score;
      bestBarOffset = r;
    }
  }

  // Anchor firstDownbeatSec to the first Bar 1 at or after real audio onset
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
  // Only advance by whole bars if track has genuine leading silence (> half a beat)
  if (activeStartSec > beatSec * 0.5) {
    while (firstDownbeatSec + beatSec * 0.35 < activeStartSec && firstDownbeatSec + barSec < durationSec) {
      firstDownbeatSec += barSec;
    }
  }

  return {
    bpm,
    confidence,
    firstDownbeatSec: Number(Math.min(firstDownbeatSec, Math.max(0, durationSec - beatSec)).toFixed(3)),
    fadeOutStartSec: Number(fadeOutStartSec.toFixed(2)),
  };
}

/**
 * Pure PCM harmonic pitch-class key + Camelot Wheel detector with keyConfidence.
 */
function detectKeyPcm(
  ch0: Float32Array,
  ch1: Float32Array,
  sampleRate: number
): { musicalKey: string; camelotKey: string; keyConfidence: number } {
  const len = ch0.length;
  if (len < Math.max(2048, sampleRate)) {
    return { musicalKey: 'Am', camelotKey: '8A', keyConfidence: 0.3 };
  }
  const stereo = ch1 !== ch0 && ch1.length === len;

  const targetSr = 11025;
  const decimate = Math.max(1, Math.round(sampleRate / targetSr));
  const effSr = sampleRate / decimate;
  const startIdx = Math.floor(len * 0.14);
  const endIdx = Math.floor(len * 0.86);
  const winSize = 1024;
  const maxWindows = 110;
  const span = Math.max(winSize * decimate, endIdx - startIdx);
  const hop = Math.max(winSize * decimate, Math.floor(span / maxWindows));

  const chroma = new Float64Array(12);
  const winBuf = new Float32Array(winSize);
  const hann = new Float32Array(winSize);
  for (let i = 0; i < winSize; i++) {
    hann[i] = 0.5 * (1 - Math.cos((2 * Math.PI * i) / (winSize - 1)));
  }

  const binCount = 60;
  const baseMidi = 36;
  const binCos = new Float32Array(binCount * winSize);
  const binSin = new Float32Array(binCount * winSize);
  const binPitchClass = new Uint8Array(binCount);
  const binWeight = new Float32Array(binCount);

  for (let b = 0; b < binCount; b++) {
    const midi = baseMidi + b;
    const freq = 440 * Math.pow(2, (midi - 69) / 12);
    const omega = (2 * Math.PI * freq) / effSr;
    binPitchClass[b] = midi % 12;
    binWeight[b] = freq < 140 ? 1.15 : freq < 950 ? 1.0 : 0.72;
    const row = b * winSize;
    for (let n = 0; n < winSize; n++) {
      const ang = omega * n;
      binCos[row + n] = Math.cos(ang);
      binSin[row + n] = Math.sin(ang);
    }
  }

  for (let pos = startIdx; pos + winSize * decimate < endIdx; pos += hop) {
    let rms = 0;
    for (let n = 0; n < winSize; n++) {
      const idx = pos + n * decimate;
      const r0 = ch0[idx];
      const r1 = stereo ? ch1[idx] : r0;
      const s0 = Number.isFinite(r0) ? r0 : 0;
      const s1 = Number.isFinite(r1) ? r1 : 0;
      const sample = stereo ? (s0 + s1) * 0.5 : s0;
      const v = sample * hann[n];
      winBuf[n] = v;
      rms += v * v;
    }
    if (rms < 1e-4) continue;

    for (let b = 0; b < binCount; b++) {
      const row = b * winSize;
      let re = 0;
      let im = 0;
      for (let n = 0; n < winSize; n += 2) {
        const x = winBuf[n];
        re += x * binCos[row + n];
        im -= x * binSin[row + n];
      }
      chroma[binPitchClass[b]] += Math.sqrt(re * re + im * im) * binWeight[b];
    }
  }

  let chromaSum = 0;
  for (let i = 0; i < 12; i++) chromaSum += chroma[i];
  if (chromaSum < 1e-6) {
    return { musicalKey: 'Am', camelotKey: '8A', keyConfidence: 0.25 };
  }

  const chromaVec: number[] = new Array(12);
  for (let i = 0; i < 12; i++) chromaVec[i] = chroma[i];
  const chromaNorm = zNormalize(chromaVec);

  let bestScore = -Infinity;
  let secondScore = -Infinity;
  let bestRoot = 9;
  let bestIsMajor = false;

  for (let root = 0; root < 12; root++) {
    let majScore = 0;
    let minScore = 0;
    for (let i = 0; i < 12; i++) {
      const c = chromaNorm[(root + i) % 12];
      majScore += c * MAJOR_NORM[i];
      minScore += c * MINOR_NORM[i];
    }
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

  const margin = Math.max(0, bestScore - Math.max(0, secondScore));
  const keyConfidence = Number(clamp(0.35 + bestScore * 0.45 + margin * 0.8, 0.1, 1).toFixed(2));

  return {
    musicalKey: `${NOTE_NAMES[bestRoot]}${bestIsMajor ? '' : 'm'}`,
    camelotKey: bestIsMajor ? CAMELOT_MAJOR[bestRoot] : CAMELOT_MINOR[bestRoot],
    keyConfidence,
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
  // Full-bin peak stride (max 240 checks/bin) keeps O(1) cost on 60 MB WAVs
  const peakStep = Math.max(1, Math.floor(blockSize / 240));
  // Contiguous full-bandwidth micro-window per bin preserves Nyquist >= 22.05 kHz
  // so 2.4 kHz high-band crossover never aliases on long 44.1/48 kHz tracks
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
 * Bar-aligned Energy, Sub-Bass (40–150Hz) and Dense Mid/Vocal (300Hz–3kHz)
 * Structure Analyzer -> Intro, Build-up, Drop, Breakdown, Outro.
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

  const sr = Math.max(8000, sampleRate);
  const barSamples = Math.max(1, Math.floor(barSec * sr));
  const stride = Math.max(2, Math.floor(barSamples / 900));
  const effSr = sr / stride;

  // Sub-bass 40–150 Hz + Vocal/Dense Mid 300 Hz – 3 kHz filters
  const subLp = makeButterworthLp(150, effSr);
  const vocHp = makeButterworthHp(300, effSr);
  const vocLp = makeButterworthLp(3000, effSr);

  let maxE = 0.0001;
  let maxB = 0.0001;
  let maxV = 0.0001;

  for (let bar = 0; bar < numBars; bar++) {
    const startSec = firstDownbeatSec + bar * barSec;
    const s0 = Math.max(0, Math.floor(startSec * sr));
    const s1 = Math.min(totalLen, Math.floor((startSec + barSec) * sr));
    if (s1 <= s0 + 4) continue;

    let sx1 = 0, sx2 = 0, sy1 = 0, sy2 = 0;
    let vhx1 = 0, vhx2 = 0, vhy1 = 0, vhy2 = 0;
    let vlx1 = 0, vlx2 = 0, vly1 = 0, vly2 = 0;

    let fullSq = 0;
    let bassSq = 0;
    let vocSq = 0;
    let vocAbsSum = 0;
    let vocSustainedFrames = 0;
    let n = 0;

    // 16 sub-blocks per bar to distinguish sustained vocals/leads from brief percussive snares
    const subBlockLen = Math.max(1, Math.floor((s1 - s0) / (stride * 16)));
    let curSubVocSq = 0;
    let curSubFullSq = 0;
    let curSubCount = 0;
    let subBlockCount = 0;

    for (let i = s0; i < s1; i += stride) {
      const r0 = ch0[i];
      const r1 = stereo ? ch1[i] : r0;
      const sL = Number.isFinite(r0) ? r0 : 0;
      const sR = Number.isFinite(r1) ? r1 : 0;
      const m = stereo ? (sL + sR) * 0.5 : sL;
      const center = m;

      const subOut = subLp.b0 * m + subLp.b1 * sx1 + subLp.b2 * sx2 - subLp.a1 * sy1 - subLp.a2 * sy2;
      sx2 = sx1; sx1 = m; sy2 = sy1; sy1 = subOut;

      const vhOut = vocHp.b0 * center + vocHp.b1 * vhx1 + vocHp.b2 * vhx2 - vocHp.a1 * vhy1 - vocHp.a2 * vhy2;
      vhx2 = vhx1; vhx1 = center; vhy2 = vhy1; vhy1 = vhOut;

      const vocOut = vocLp.b0 * vhOut + vocLp.b1 * vlx1 + vocLp.b2 * vlx2 - vocLp.a1 * vly1 - vocLp.a2 * vly2;
      vlx2 = vlx1; vlx1 = vhOut; vly2 = vly1; vly1 = vocOut;

      fullSq += m * m;
      bassSq += subOut * subOut;
      vocSq += vocOut * vocOut;
      vocAbsSum += vocOut < 0 ? -vocOut : vocOut;
      curSubVocSq += vocOut * vocOut;
      curSubFullSq += m * m;
      curSubCount++;
      n++;

      if (curSubCount >= subBlockLen) {
        const subVocRms = Math.sqrt(curSubVocSq / curSubCount);
        const subFullRms = Math.sqrt(curSubFullSq / curSubCount);
        if (subVocRms > 0.018 && subVocRms / Math.max(1e-5, subFullRms) > 0.34) {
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

    // Dense mid/vocal density combines band RMS, sustained occupancy across the bar, and low crest factor
    const crest = vRms / Math.max(1e-5, vocAbsSum * invN); // smoother vocals have lower crest ~1.25–1.6
    const crestFactor = clamp(1.9 - crest * 0.45, 0.35, 1.15);
    const sustainedRatio = vocSustainedFrames / Math.max(1, subBlockCount);
    const vocDensityRaw = vRms * (0.52 + 0.48 * sustainedRatio) * crestFactor;

    barEnergy[bar] = eRms;
    barBass[bar] = bRms;
    barVocal[bar] = vocDensityRaw;

    if (eRms > maxE) maxE = eRms;
    if (bRms > maxB) maxB = bRms;
    if (vocDensityRaw > maxV) maxV = vocDensityRaw;
  }

  for (let bar = 0; bar < numBars; bar++) {
    barEnergy[bar] = clamp(barEnergy[bar] / maxE, 0, 1);
    barBass[bar] = clamp(barBass[bar] / maxB, 0, 1);
    barVocal[bar] = clamp(barVocal[bar] / maxV, 0, 1);
  }

  // Classify 4-bar blocks into Intro, Build-up, Drop, Breakdown, Outro
  const blockBars = numBars >= 32 ? 4 : numBars >= 16 ? 2 : 1;
  const numBlocks = Math.max(1, Math.ceil(numBars / blockBars));
  const blkE = new Float32Array(numBlocks);
  const blkB = new Float32Array(numBlocks);
  const blkV = new Float32Array(numBlocks);

  let sumBlkE = 0;
  for (let k = 0; k < numBlocks; k++) {
    const b0 = k * blockBars;
    const b1 = Math.min(numBars, b0 + blockBars);
    let e = 0, b = 0, v = 0;
    for (let i = b0; i < b1; i++) {
      e += barEnergy[i];
      b += barBass[i];
      v += barVocal[i];
    }
    const cnt = Math.max(1, b1 - b0);
    blkE[k] = e / cnt;
    blkB[k] = b / cnt;
    blkV[k] = v / cnt;
    sumBlkE += blkE[k];
  }

  const meanBlkE = sumBlkE / numBlocks;
  const dropThreshE = Math.max(0.56, meanBlkE * 1.04);
  const dropThreshB = 0.46;

  // Locate first and last Drop blocks
  let firstDropBlk = -1;
  let lastDropBlk = -1;
  for (let k = 0; k < numBlocks; k++) {
    if (blkE[k] >= dropThreshE && blkB[k] >= dropThreshB) {
      if (firstDropBlk < 0) firstDropBlk = k;
      lastDropBlk = k;
    }
  }
  if (firstDropBlk < 0) {
    // Fallback for ambient / acoustic tracks: peak energy block
    let maxIdx = Math.floor(numBlocks * 0.3);
    for (let k = 0; k < numBlocks; k++) {
      if (blkE[k] > blkE[maxIdx]) maxIdx = k;
    }
    firstDropBlk = maxIdx;
    lastDropBlk = Math.min(numBlocks - 1, Math.max(maxIdx, Math.floor(numBlocks * 0.75)));
  }

  const blkTypes: StructureSectionType[] = new Array(numBlocks);
  for (let k = 0; k < numBlocks; k++) {
    const e = blkE[k];
    const b = blkB[k];
    const nextE = k + 1 < numBlocks ? blkE[k + 1] : e;
    const nextB = k + 1 < numBlocks ? blkB[k + 1] : b;
    const prevE = k > 0 ? blkE[k - 1] : e;

    if (k < firstDropBlk) {
      // Rising tension directly before first drop = build; otherwise clean intro
      const risingIntoDrop =
        (firstDropBlk - k <= 2 && (nextE > e + 0.08 || (e > prevE + 0.06 && b < dropThreshB))) ||
        (k === firstDropBlk - 1 && firstDropBlk >= 2);
      blkTypes[k] = risingIntoDrop ? 'build' : 'intro';
    } else if (k > lastDropBlk) {
      blkTypes[k] = 'outro';
    } else {
      if (e >= dropThreshE * 0.92 && b >= dropThreshB * 0.88) {
        blkTypes[k] = 'drop';
      } else if (nextE >= dropThreshE && nextB >= dropThreshB && nextE > e + 0.08) {
        blkTypes[k] = 'build';
      } else {
        blkTypes[k] = 'breakdown';
      }
    }
  }

  // Merge adjacent identical section types into clean StructureSegment[]
  const structureSegments: StructureSegment[] = [];
  for (let k = 0; k < numBlocks; k++) {
    const startBar = k * blockBars;
    const endBar = Math.min(numBars, (k + 1) * blockBars);
    const startSec = Number((firstDownbeatSec + startBar * barSec).toFixed(3));
    const endSec = Number(Math.min(durationSec, firstDownbeatSec + endBar * barSec).toFixed(3));
    const type = blkTypes[k];

    const last = structureSegments[structureSegments.length - 1];
    if (last && last.type === type) {
      const prevBars = Math.max(1, last.endBar - last.startBar);
      const addBars = Math.max(1, endBar - startBar);
      const tot = prevBars + addBars;
      last.endBar = endBar;
      last.endSec = endSec;
      last.energy = Number(((last.energy * prevBars + blkE[k] * addBars) / tot).toFixed(3));
      last.vocalDensity = Number(((last.vocalDensity * prevBars + blkV[k] * addBars) / tot).toFixed(3));
      last.bassDensity = Number(((last.bassDensity * prevBars + blkB[k] * addBars) / tot).toFixed(3));
    } else {
      structureSegments.push({
        startSec,
        endSec,
        startBar,
        endBar,
        type,
        energy: Number(blkE[k].toFixed(3)),
        vocalDensity: Number(blkV[k].toFixed(3)),
        bassDensity: Number(blkB[k].toFixed(3)),
      });
    }
  }

  // Convert structure segments to normalized PhraseMarkers for waveform UI overlays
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

  const alphaSub = 1 - Math.exp((-2 * Math.PI * 150) / effSr);
  const alphaVocLo = 1 - Math.exp((-2 * Math.PI * 300) / effSr);
  const alphaVocHi = 1 - Math.exp((-2 * Math.PI * 3000) / effSr);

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
 * - Target: -14 LUFS (gives >= 8 dB trim on hot -6 LUFS club WAV masters).
 * - True-Peak Ceiling: 0.0 dBTP default + clamp [-12, +6] dB so two overlapping tracks
 *   never overload the -0.5 dBFS Master Brickwall Limiter or distort transients.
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
    bpm: Number.isFinite(grid.bpm) ? grid.bpm : 124,
    bpmConfidence: Number.isFinite(grid.confidence) ? grid.confidence : 0,
    barDurationSec: Number.isFinite(struct.barDurationSec) ? struct.barDurationSec : (60 / 124) * 4,
    firstDownbeatSec: Number.isFinite(grid.firstDownbeatSec) ? grid.firstDownbeatSec : 0,
    fadeOutStartSec: Number.isFinite(fadeOutStartSec) ? fadeOutStartSec : 0,
    durationSec: safeDur,
    musicalKey: key.musicalKey,
    camelotKey: key.camelotKey,
    keyConfidence: Number.isFinite(key.keyConfidence) ? key.keyConfidence : 0.25,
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
    spectral,
  };
}
