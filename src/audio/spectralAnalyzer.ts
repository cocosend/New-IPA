import { PhraseMarker, SpectralWaveformData } from '../types';

/**
 * Ultra-fast single-pass 3-band spectral envelope extractor.
 * Uses zero-allocation first-order IIR crossover filters (~250 Hz low / ~2600 Hz high)
 * so an entire 5-minute stereo WAV/MP3 analyzes in < 8ms with zero main-thread stutter.
 */
export function extractSpectralWaveform(
  buffer: AudioBuffer,
  targetBins = 960
): SpectralWaveformData {
  const sr = Math.max(8000, buffer.sampleRate || 44100);
  const length = buffer.length;
  const ch0 = buffer.getChannelData(0);
  const ch1 = buffer.numberOfChannels > 1 ? buffer.getChannelData(1) : ch0;

  const bins = Math.max(128, Math.min(1800, targetBins));
  const low = new Float32Array(bins);
  const mid = new Float32Array(bins);
  const high = new Float32Array(bins);
  const peak = new Float32Array(bins);

  // Downsample stride so long files analyze in constant ~3–6ms time
  const maxSamplesToInspect = 180000;
  const stride = Math.max(1, Math.floor(length / maxSamplesToInspect));
  const effSr = sr / stride;

  // One-pole crossover coefficients
  const alphaLow = 1 - Math.exp((-2 * Math.PI * 240) / effSr);
  const alphaMid = 1 - Math.exp((-2 * Math.PI * 2400) / effSr);

  const samplesPerBin = Math.max(1, length / bins);
  let lpLow = 0;
  let lpMid = 0;

  let maxLow = 0.0001;
  let maxMid = 0.0001;
  let maxHigh = 0.0001;
  let maxPeak = 0.0001;
  let energySum = 0;

  for (let b = 0; b < bins; b++) {
    const start = Math.floor(b * samplesPerBin);
    const end = Math.min(length, Math.floor((b + 1) * samplesPerBin));
    let sumL = 0;
    let sumM = 0;
    let sumH = 0;
    let binPeak = 0;
    let count = 0;

    for (let i = start; i < end; i += stride) {
      const s = (ch0[i] + ch1[i]) * 0.5;
      const abs = s < 0 ? -s : s;
      if (abs > binPeak) binPeak = abs;

      lpLow += alphaLow * (s - lpLow);
      lpMid += alphaMid * (s - lpMid);

      const bandLow = lpLow;
      const bandMid = lpMid - lpLow;
      const bandHigh = s - lpMid;

      sumL += bandLow * bandLow;
      sumM += bandMid * bandMid;
      sumH += bandHigh * bandHigh;
      count++;
    }

    const inv = count > 0 ? 1 / count : 1;
    const rmsL = Math.sqrt(sumL * inv);
    const rmsM = Math.sqrt(sumM * inv);
    const rmsH = Math.sqrt(sumH * inv);

    low[b] = rmsL;
    mid[b] = rmsM;
    high[b] = rmsH;
    peak[b] = binPeak;

    if (rmsL > maxLow) maxLow = rmsL;
    if (rmsM > maxMid) maxMid = rmsM;
    if (rmsH > maxHigh) maxHigh = rmsH;
    if (binPeak > maxPeak) maxPeak = binPeak;
    energySum += binPeak;
  }

  // Normalize with gentle perceptual compression (gamma 0.72) for stage-readable club detail
  const invLow = 1 / maxLow;
  const invMid = 1 / maxMid;
  const invHigh = 1 / maxHigh;
  const invPeak = 1 / maxPeak;

  for (let b = 0; b < bins; b++) {
    low[b] = Math.pow(Math.min(1, low[b] * invLow), 0.76);
    mid[b] = Math.pow(Math.min(1, mid[b] * invMid), 0.76);
    high[b] = Math.pow(Math.min(1, high[b] * invHigh), 0.72);
    peak[b] = Math.pow(Math.min(1, peak[b] * invPeak), 0.74);
  }

  const avgEnergy = Math.max(0, Math.min(1, (energySum / bins) * invPeak * 1.15));
  let energyTag: 'LOW' | 'MID' | 'HIGH' | 'PEAK' = 'MID';
  if (avgEnergy >= 0.78) energyTag = 'PEAK';
  else if (avgEnergy >= 0.56) energyTag = 'HIGH';
  else if (avgEnergy >= 0.34) energyTag = 'MID';
  else energyTag = 'LOW';

  return {
    bins,
    low,
    mid,
    high,
    peak,
    avgEnergy,
    energyTag,
    duration: buffer.duration,
  };
}

/**
 * Zero-allocation 3-band frequency RGB colorizer:
 * - Sub-Bass (<250 Hz): Deep Ultramarine / Violet (#4A38FF -> #7B36FF)
 * - Mid (250 Hz–2.5 kHz): Turquoise / Emerald (#0EE0BC -> #18EC9F)
 * - High (>2.5 kHz): Amber / Warm White (#FFC452 -> #FFF6E6)
 */
export function writeSpectralRgb(
  l: number,
  m: number,
  h: number,
  out: Uint8ClampedArray,
  offset = 0
): void {
  const sum = l + m + h + 0.0001;
  const wl = l / sum;
  const wm = m / sum;
  const wh = h / sum;

  let r = wl * 76 + wm * 16 + wh * 255;
  let g = wl * 54 + wm * 228 + wh * 204;
  let b = wl * 255 + wm * 192 + wh * 96;

  if (wh > 0.34) {
    const airBoost = Math.min(1, (wh - 0.34) * 2.4);
    r += (255 - r) * airBoost * 0.72;
    g += (246 - g) * airBoost * 0.72;
    b += (232 - b) * airBoost * 0.72;
  }

  if (wl > 0.45) {
    const subBoost = Math.min(1, (wl - 0.45) * 1.9);
    r += subBoost * 38;
    b = Math.min(255, b + subBoost * 18);
  }

  out[offset] = r < 20 ? 20 : r > 255 ? 255 : (r + 0.5) | 0;
  out[offset + 1] = g < 22 ? 22 : g > 255 ? 255 : (g + 0.5) | 0;
  out[offset + 2] = b < 34 ? 34 : b > 255 ? 255 : (b + 0.5) | 0;
}

const RGB_SCRATCH = new Uint8ClampedArray(3);

export function spectralRgbTuple(
  l: number,
  m: number,
  h: number
): [number, number, number] {
  writeSpectralRgb(l, m, h, RGB_SCRATCH, 0);
  return [RGB_SCRATCH[0], RGB_SCRATCH[1], RGB_SCRATCH[2]];
}

// Krumhansl-Schmuckler tonal hierarchy profiles (C=0 .. B=11)
const MAJOR_PROFILE = [6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88];
const MINOR_PROFILE = [6.33, 2.68, 3.52, 5.38, 2.6, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17];

const PITCH_NAMES = ['C', 'C#', 'D', 'Eb', 'E', 'F', 'F#', 'G', 'Ab', 'A', 'Bb', 'B'];
const MAJOR_CAMELOT = ['8B', '3B', '10B', '5B', '12B', '7B', '2B', '9B', '4B', '11B', '6B', '1B'];
const MINOR_CAMELOT = ['5A', '12A', '7A', '2A', '9A', '4A', '11A', '6A', '1A', '8A', '3A', '10A'];

/**
 * Fast multi-octave Goertzel chromagram key detector (< 4ms per track).
 * Inspects harmonic fundamentals (65 Hz – 523 Hz) across distributed song slices
 * and returns standard musical key + Camelot Wheel code (1A–12B).
 */
export function detectAudioBufferKey(buffer: AudioBuffer): {
  musicalKey: string;
  camelotKey: string;
} {
  const length = buffer.length;
  const sr = Math.max(8000, buffer.sampleRate || 44100);
  if (length < sr * 1.5) {
    return { musicalKey: 'Am', camelotKey: '8A' };
  }

  const ch0 = buffer.getChannelData(0);
  const ch1 = buffer.numberOfChannels > 1 ? buffer.getChannelData(1) : ch0;

  // Decimate to ~6 kHz so bass/chord fundamentals (65–523 Hz) resolve cleanly at blazing speed
  const decim = Math.max(1, Math.floor(sr / 6000));
  const effSr = sr / decim;
  const winSamples = 384; // ~64ms at 6kHz
  const numWindows = 18;

  // Precompute 36 Goertzel coefficients (MIDI 36 C2 .. MIDI 71 B4)
  const freqsCount = 36;
  const coeffs = new Float64Array(freqsCount);
  for (let n = 0; n < freqsCount; n++) {
    const midi = 36 + n;
    const freq = 440 * Math.pow(2, (midi - 69) / 12);
    const omega = (2 * Math.PI * freq) / effSr;
    coeffs[n] = 2 * Math.cos(omega);
  }

  const chroma = new Float64Array(12);
  const sliceSpan = winSamples * decim;
  const startBase = Math.floor(length * 0.14);
  const endLimit = Math.max(startBase + sliceSpan, Math.floor(length * 0.86) - sliceSpan);
  const step = Math.max(sliceSpan, Math.floor((endLimit - startBase) / numWindows));

  for (let w = 0; w < numWindows; w++) {
    const offset = startBase + w * step;
    if (offset + sliceSpan >= length) break;

    for (let n = 0; n < freqsCount; n++) {
      const coeff = coeffs[n];
      let s0 = 0;
      let s1 = 0;
      let s2 = 0;
      for (let k = 0; k < winSamples; k++) {
        const idx = offset + k * decim;
        // Hann window tapers slice edges cleanly without allocating a window buffer
        const hann = 0.5 * (1 - Math.cos((2 * Math.PI * k) / (winSamples - 1)));
        const sample = (ch0[idx] + ch1[idx]) * 0.5 * hann;
        s0 = sample + coeff * s1 - s2;
        s2 = s1;
        s1 = s0;
      }
      const power = s1 * s1 + s2 * s2 - coeff * s1 * s2;
      if (power > 0) {
        chroma[n % 12] += Math.sqrt(power);
      }
    }
  }

  let chromaSum = 0;
  for (let i = 0; i < 12; i++) chromaSum += chroma[i];
  if (chromaSum <= 1e-6) {
    return { musicalKey: 'Am', camelotKey: '8A' };
  }
  const chromaMean = chromaSum / 12;

  let bestCorr = -Infinity;
  let bestRoot = 9; // A
  let bestMinor = true;

  for (let root = 0; root < 12; root++) {
    let majNum = 0;
    let majDenA = 0;
    let majDenB = 0;
    let minNum = 0;
    let minDenA = 0;
    let minDenB = 0;
    const majMean = 3.479;
    const minMean = 3.553;

    for (let i = 0; i < 12; i++) {
      const c = chroma[(root + i) % 12] - chromaMean;
      const pmaj = MAJOR_PROFILE[i] - majMean;
      const pmin = MINOR_PROFILE[i] - minMean;
      majNum += c * pmaj;
      majDenA += c * c;
      majDenB += pmaj * pmaj;
      minNum += c * pmin;
      minDenA += c * c;
      minDenB += pmin * pmin;
    }

    const corrMaj = majNum / Math.max(1e-9, Math.sqrt(majDenA * majDenB));
    const corrMin = minNum / Math.max(1e-9, Math.sqrt(minDenA * minDenB));

    if (corrMaj > bestCorr) {
      bestCorr = corrMaj;
      bestRoot = root;
      bestMinor = false;
    }
    if (corrMin > bestCorr) {
      bestCorr = corrMin;
      bestRoot = root;
      bestMinor = true;
    }
  }

  return {
    musicalKey: `${PITCH_NAMES[bestRoot]}${bestMinor ? 'm' : ''}`,
    camelotKey: bestMinor ? MINOR_CAMELOT[bestRoot] : MAJOR_CAMELOT[bestRoot],
  };
}

export function parseCamelotCode(code: string): { num: number; letter: 'A' | 'B' } {
  const m = /^(\d{1,2})([AB])$/i.exec((code || '').trim());
  if (!m) return { num: 8, letter: 'A' };
  return {
    num: Math.max(1, Math.min(12, parseInt(m[1], 10))),
    letter: m[2].toUpperCase() === 'B' ? 'B' : 'A',
  };
}

export function getCamelotStepDistance(keyA: string, keyB: string): number {
  const c1 = parseCamelotCode(keyA);
  const c2 = parseCamelotCode(keyB);
  const diff = (c2.num - c1.num + 12) % 12;
  const ringDist = Math.min(diff, 12 - diff);
  return ringDist + (c1.letter === c2.letter ? 0 : 1);
}

export function computeHarmonicMatch(
  keyA: string,
  keyB: string
): { score: number; tag: string; detail: string } {
  const c1 = parseCamelotCode(keyA);
  const c2 = parseCamelotCode(keyB);
  const diff = (c2.num - c1.num + 12) % 12;
  const dist = Math.min(diff, 12 - diff);
  if (dist === 0 && c1.letter === c2.letter) {
    return { score: 99, tag: 'LOCK', detail: 'Harmonic match' };
  }
  if (dist === 0) return { score: 96, tag: 'MOOD', detail: 'Relative key' };
  if (dist === 1 && c1.letter === c2.letter) {
    return { score: 97, tag: 'LIFT', detail: 'Energy lift' };
  }
  if (dist === 2 && c1.letter === c2.letter) {
    return { score: 90, tag: 'BOOST', detail: 'Phrase boost' };
  }
  return { score: Math.max(72, 86 - dist * 3), tag: 'BRIDGE', detail: 'Filtered bridge' };
}

/**
 * Extracts 3–6 crisp musical phrase & drop landmarks (0..1) from the 3-band spectral profile
 * for direct optical rendering on the CDJ LED jog ring (zero horizontal waveform clutter).
 */
export function extractPhraseMarkers(spec: SpectralWaveformData): PhraseMarker[] {
  const n = spec.bins;
  if (n < 32 || spec.duration < 10) return [];

  // Smooth local energy window (~2.5% of track length) to isolate macro structure
  const win = Math.max(4, Math.round(n * 0.025));
  const smoothBass = new Float32Array(n);
  const smoothFull = new Float32Array(n);

  for (let i = 0; i < n; i++) {
    const lo = Math.max(0, i - win);
    const hi = Math.min(n - 1, i + win);
    let sb = 0;
    let sf = 0;
    const cnt = hi - lo + 1;
    for (let j = lo; j <= hi; j++) {
      sb += spec.low[j];
      sf += spec.peak[j] * 0.55 + spec.low[j] * 0.45;
    }
    smoothBass[i] = sb / cnt;
    smoothFull[i] = sf / cnt;
  }

  const markers: PhraseMarker[] = [];

  // 1. Mix-In entry
  let introBin = Math.round(n * 0.04);
  for (let i = Math.round(n * 0.02); i < Math.round(n * 0.22); i++) {
    if (smoothFull[i] >= 0.34 && smoothBass[i] >= 0.28) {
      introBin = i;
      break;
    }
  }
  markers.push({
    pos01: Number((introBin / n).toFixed(3)),
    type: 'intro',
    strength: 0.7,
  });

  // 2. Find up to 2 primary Drop surges (sharp bass+body jump following a quieter pocket)
  const dropCandidates: { bin: number; score: number }[] = [];
  const lookback = Math.max(6, Math.round(n * 0.045));
  const minBin = Math.round(n * 0.16);
  const maxBin = Math.round(n * 0.80);

  for (let i = minBin; i <= maxBin; i++) {
    const prevSlice = smoothBass[Math.max(0, i - lookback)];
    const prevFull = smoothFull[Math.max(0, i - lookback)];
    const surge =
      (smoothBass[i] - prevSlice) * 1.3 +
      (smoothFull[i] - prevFull) * 0.9 +
      smoothBass[i] * 0.35;
    if (smoothBass[i] > 0.48 && surge > 0.22) {
      dropCandidates.push({ bin: i, score: surge });
    }
  }
  dropCandidates.sort((a, b) => b.score - a.score);

  const selectedDrops: number[] = [];
  for (const cand of dropCandidates) {
    if (selectedDrops.every((b) => Math.abs(b - cand.bin) >= n * 0.18)) {
      selectedDrops.push(cand.bin);
      if (selectedDrops.length >= 2) break;
    }
  }
  // Fallback energy peak if ambient/steady track had no dramatic breakdown
  if (selectedDrops.length === 0) {
    let peakBin = Math.round(n * 0.35);
    let peakVal = -1;
    for (let i = minBin; i <= maxBin; i++) {
      if (smoothFull[i] > peakVal) {
        peakVal = smoothFull[i];
        peakBin = i;
      }
    }
    selectedDrops.push(peakBin);
  }

  for (const db of selectedDrops) {
    const buildPos = Math.max(0.11, db / n - 0.075);
    markers.push({
      pos01: Number(buildPos.toFixed(3)),
      type: 'build',
      strength: 0.65,
    });
    markers.push({
      pos01: Number((db / n).toFixed(3)),
      type: 'drop',
      strength: Math.min(1, Number((smoothBass[db] * 1.1).toFixed(2))),
    });
  }

  // 3. Mix-Out point
  let outroBin = Math.round(n * 0.84);
  for (let i = Math.round(n * 0.88); i >= Math.round(n * 0.72); i--) {
    if (smoothFull[i] >= 0.42) {
      outroBin = i;
      break;
    }
  }
  markers.push({
    pos01: Number((outroBin / n).toFixed(3)),
    type: 'outro',
    strength: 0.75,
  });

  // Sort chronologically and ensure >= 0.068 spacing (~24° on the ring)
  markers.sort((a, b) => a.pos01 - b.pos01);
  const filtered: PhraseMarker[] = [];
  for (const m of markers) {
    const prev = filtered[filtered.length - 1];
    if (!prev || m.pos01 - prev.pos01 >= 0.068) {
      filtered.push(m);
    } else if (m.type === 'drop' && prev.type !== 'drop') {
      filtered[filtered.length - 1] = m;
    }
  }
  return filtered.slice(0, 6);
}

export interface LoudnessAndPresenceMetrics {
  integratedLufs: number;
  truePeakLinear: number;
  truePeakDbtp: number;
  vocalPresence: number; // 0..1
  subEnergy: number; // 0..1
}

/**
 * Single-pass ITU-R BS.1770-4 K-weighted gated LUFS loudness + True Peak + Vocal/Sub Presence.
 * Uses zero-heap-churn scalar biquads so a full club track analyzes in a few milliseconds.
 */
export function analyzeLoudnessAndPresence(buffer: AudioBuffer): LoudnessAndPresenceMetrics {
  const sr = Math.max(8000, buffer.sampleRate || 44100);
  const length = buffer.length;
  if (length < 64) {
    return {
      integratedLufs: -14,
      truePeakLinear: 0.5,
      truePeakDbtp: -6,
      vocalPresence: 0.5,
      subEnergy: 0.5,
    };
  }

  const ch0 = buffer.getChannelData(0);
  const hasStereo = buffer.numberOfChannels > 1;
  const ch1 = hasStereo ? buffer.getChannelData(1) : ch0;

  // Keep full-rate precision up to ~5.5 min @ 48kHz; cap extremely long sets with stride=2
  const stride = length > 16_000_000 ? 2 : 1;
  const effSr = sr / stride;

  // Stage 1: ITU-R BS.1770 Pre-filter High-Shelf (+4 dB @ 1681.97 Hz)
  const db = 3.999843853973347;
  const f0Shelf = Math.min(effSr * 0.42, 1681.974450955533);
  const qShelf = 0.7071752369554196;
  const kShelf = Math.tan((Math.PI * f0Shelf) / effSr);
  const vh = Math.pow(10, db / 20);
  const vb = Math.pow(vh, 0.4996667741545416);
  const invA0Shelf = 1 / (1 + kShelf / qShelf + kShelf * kShelf);
  const sB0 = (vh + (vb * kShelf) / qShelf + kShelf * kShelf) * invA0Shelf;
  const sB1 = 2 * (kShelf * kShelf - vh) * invA0Shelf;
  const sB2 = (vh - (vb * kShelf) / qShelf + kShelf * kShelf) * invA0Shelf;
  const sA1 = 2 * (kShelf * kShelf - 1) * invA0Shelf;
  const sA2 = (1 - kShelf / qShelf + kShelf * kShelf) * invA0Shelf;

  // Stage 2: ITU-R BS.1770 RLB High-Pass (38.14 Hz, Q=0.5003)
  const f0Hp = 38.13547087602444;
  const qHp = 0.5003270373238773;
  const kHp = Math.tan((Math.PI * f0Hp) / effSr);
  const invA0Hp = 1 / (1 + kHp / qHp + kHp * kHp);
  const hB0 = invA0Hp;
  const hB1 = -2 * invA0Hp;
  const hB2 = invA0Hp;
  const hA1 = 2 * (kHp * kHp - 1) * invA0Hp;
  const hA2 = (1 - kHp / qHp + kHp * kHp) * invA0Hp;

  // Vocal (350 Hz – 3200 Hz) & Sub (< 120 Hz) lightweight 1-pole splitters
  const aSub = 1 - Math.exp((-2 * Math.PI * 120) / effSr);
  const aVocLo = 1 - Math.exp((-2 * Math.PI * 350) / effSr);
  const aVocHi = 1 - Math.exp((-2 * Math.PI * 3200) / effSr);

  // 100 ms sub-blocks for ITU-R BS.1770 400 ms sliding gated integration
  const subBlockSamples = Math.max(16, Math.round(effSr * 0.1));
  const numSubBlocks = Math.max(1, Math.ceil(length / (subBlockSamples * stride)));
  const subBlockMeanSq = new Float64Array(numSubBlocks);

  // Filter states (L/R K-weighting + mono vocal/sub)
  let sZ1L = 0;
  let sZ2L = 0;
  let sZ1R = 0;
  let sZ2R = 0;
  let hZ1L = 0;
  let hZ2L = 0;
  let hZ1R = 0;
  let hZ2R = 0;

  let lpSub = 0;
  let lpVocLo = 0;
  let lpVocHi = 0;
  let subSqSum = 0;
  let vocSqSum = 0;
  let fullSqSum = 0;

  let truePeak = 0;
  let blockSq = 0;
  let blockCount = 0;
  let blockIdx = 0;
  let totalProcessed = 0;

  for (let i = 0; i < length; i += stride) {
    const xL = ch0[i];
    const xR = hasStereo ? ch1[i] : xL;

    // Sample peak + fast cubic midpoint inter-sample peak check on hot samples
    const aL = xL < 0 ? -xL : xL;
    const aR = xR < 0 ? -xR : xR;
    if (aL > truePeak) truePeak = aL;
    if (aR > truePeak) truePeak = aR;

    if ((aL > 0.65 || aR > 0.65) && i >= 1 && i + 2 < length) {
      const midL = (9 * (xL + ch0[i + 1]) - (ch0[i - 1] + ch0[i + 2])) * 0.0625;
      const absMidL = midL < 0 ? -midL : midL;
      if (absMidL > truePeak) truePeak = absMidL;
      if (hasStereo) {
        const midR = (9 * (xR + ch1[i + 1]) - (ch1[i - 1] + ch1[i + 2])) * 0.0625;
        const absMidR = midR < 0 ? -midR : midR;
        if (absMidR > truePeak) truePeak = absMidR;
      }
    }

    // K-weighting DF-II Transposed L
    const st1L = sB0 * xL + sZ1L;
    sZ1L = sB1 * xL - sA1 * st1L + sZ2L;
    sZ2L = sB2 * xL - sA2 * st1L;
    const kL = hB0 * st1L + hZ1L;
    hZ1L = hB1 * st1L - hA1 * kL + hZ2L;
    hZ2L = hB2 * st1L - hA2 * kL;

    // K-weighting DF-II Transposed R
    let kR = kL;
    if (hasStereo) {
      const st1R = sB0 * xR + sZ1R;
      sZ1R = sB1 * xR - sA1 * st1R + sZ2R;
      sZ2R = sB2 * xR - sA2 * st1R;
      kR = hB0 * st1R + hZ1R;
      hZ1R = hB1 * st1R - hA1 * kR + hZ2R;
      hZ2R = hB2 * st1R - hA2 * kR;
    }

    // Web Audio plays mono buffers at unity on both L & R, so summing kL^2 + kR^2 keeps mono & stereo LUFS parity
    blockSq += kL * kL + kR * kR;
    blockCount++;

    if (blockCount >= subBlockSamples && blockIdx < numSubBlocks) {
      subBlockMeanSq[blockIdx++] = blockSq / blockCount;
      blockSq = 0;
      blockCount = 0;
    }

    // Vocal & Sub presence tracking on mid signal
    const mono = (xL + xR) * 0.5;
    lpSub += aSub * (mono - lpSub);
    lpVocLo += aVocLo * (mono - lpVocLo);
    lpVocHi += aVocHi * (mono - lpVocHi);
    const vocBand = lpVocHi - lpVocLo;

    subSqSum += lpSub * lpSub;
    vocSqSum += vocBand * vocBand;
    fullSqSum += mono * mono;
    totalProcessed++;
  }

  if (blockCount > 0 && blockIdx < numSubBlocks) {
    subBlockMeanSq[blockIdx++] = blockSq / blockCount;
  }

  // 400 ms overlapping blocks (4 x 100 ms sub-blocks) with absolute (-70 LUFS) + relative (-10 LU) gate
  const winCount = Math.max(1, blockIdx - 3);
  const block400 = new Float64Array(winCount);
  let absSum = 0;
  let absCount = 0;

  for (let j = 0; j < winCount; j++) {
    let e400 = 0;
    const span = Math.min(4, blockIdx - j);
    for (let k = 0; k < span; k++) e400 += subBlockMeanSq[j + k];
    e400 /= Math.max(1, span);
    block400[j] = e400;
    const lufs = e400 > 1e-12 ? -0.691 + 10 * Math.log10(e400) : -120;
    if (lufs > -70) {
      absSum += e400;
      absCount++;
    }
  }

  let integratedLufs = -14;
  if (absCount > 0) {
    const gammaR = -0.691 + 10 * Math.log10(absSum / absCount) - 10;
    let relSum = 0;
    let relCount = 0;
    for (let j = 0; j < winCount; j++) {
      const e400 = block400[j];
      const lufs = e400 > 1e-12 ? -0.691 + 10 * Math.log10(e400) : -120;
      if (lufs > gammaR && lufs > -70) {
        relSum += e400;
        relCount++;
      }
    }
    const finalEnergy = relCount > 0 ? relSum / relCount : absSum / absCount;
    integratedLufs = Math.max(
      -38,
      Math.min(-3, Number((-0.691 + 10 * Math.log10(Math.max(1e-12, finalEnergy))).toFixed(2)))
    );
  }

  const safeFull = Math.max(1e-9, fullSqSum / Math.max(1, totalProcessed));
  const subRatio = Math.sqrt((subSqSum / Math.max(1, totalProcessed)) / safeFull);
  const vocRatio = Math.sqrt((vocSqSum / Math.max(1, totalProcessed)) / safeFull);

  const safePeak = Math.max(0.001, truePeak);
  const truePeakDbtp = Number((20 * Math.log10(safePeak)).toFixed(2));

  return {
    integratedLufs,
    truePeakLinear: safePeak,
    truePeakDbtp,
    vocalPresence: Math.max(0, Math.min(1, Number((vocRatio * 1.18).toFixed(3)))),
    subEnergy: Math.max(0, Math.min(1, Number((subRatio * 1.25).toFixed(3)))),
  };
}

