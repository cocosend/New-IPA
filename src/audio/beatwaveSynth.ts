/**
 * Core DJ DSP Utilities: Log-Frequency Filter Math, Tempo Delay, Reverb Impulse & BPM Detection.
 * Zero synthetic demo tracks — built strictly for the user's own audio files.
 */

export function normalizedToLogHz(
  normalized: number,
  minHz = 20,
  maxHz = 20000
): number {
  const clamped = Math.max(0, Math.min(1, normalized));
  return Math.round(minHz * Math.pow(maxHz / minHz, clamped));
}

export function calculateDJFilterState(
  sliderPos: number,
  resonanceQ = 2.15
): {
  mode: 'flat' | 'lowpass' | 'highpass';
  frequency: number;
  resonanceQ: number;
} {
  const deadband = 0.025;
  if (Math.abs(sliderPos - 0.5) <= deadband) {
    return { mode: 'flat', frequency: 20000, resonanceQ: 0.707 };
  }
  if (sliderPos < 0.5) {
    const norm = Math.max(0, Math.min(1, sliderPos / (0.5 - deadband)));
    const sweepShape = Math.pow(Math.sin(norm * Math.PI), 0.85);
    const q = 0.82 + (resonanceQ - 0.82) * sweepShape;
    return {
      mode: 'lowpass',
      frequency: normalizedToLogHz(norm, 35, 19000),
      resonanceQ: Number(q.toFixed(2)),
    };
  }
  const norm = Math.max(0, Math.min(1, (sliderPos - (0.5 + deadband)) / (0.5 - deadband)));
  const sweepShape = Math.pow(Math.sin(norm * Math.PI), 0.85);
  const q = 0.82 + (resonanceQ - 0.82) * sweepShape;
  return {
    mode: 'highpass',
    frequency: normalizedToLogHz(norm, 25, 14000),
    resonanceQ: Number(q.toFixed(2)),
  };
}

export function calculateDelaySeconds(bpm: number, division: string): number {
  const beatSec = 60 / Math.max(60, bpm);
  switch (division) {
    case '1/2':
      return beatSec * 2;
    case '1/4':
      return beatSec;
    case '3/16':
      return beatSec * 0.75;
    case '1/8':
      return beatSec * 0.5;
    case '1/8T':
      return beatSec * 0.5 * (2 / 3);
    case '1/16':
      return beatSec * 0.25;
    default:
      return beatSec;
  }
}

function createSeededNoise(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function createSyntheticReverbImpulse(
  ctx: BaseAudioContext,
  durationSec = 1.9,
  decay = 2.6
): AudioBuffer {
  const sampleRate = ctx.sampleRate;
  const length = Math.max(128, Math.floor(sampleRate * durationSec));
  const impulse = ctx.createBuffer(2, length, sampleRate);
  const left = impulse.getChannelData(0);
  const right = impulse.getChannelData(1);
  const randL = createSeededNoise(0x41525453);
  const randR = createSeededNoise(0x444a3235);

  const preDelaySamples = Math.floor(sampleRate * 0.012);
  // Early reflection cluster taps (subtle stereo venue depth before diffuse tail)
  const tapsL = [0.014, 0.021, 0.031, 0.043];
  const tapsR = [0.017, 0.025, 0.036, 0.049];
  for (let t = 0; t < tapsL.length; t++) {
    const idxL = Math.min(length - 1, Math.floor(sampleRate * tapsL[t]));
    const idxR = Math.min(length - 1, Math.floor(sampleRate * tapsR[t]));
    const sign = t % 2 === 0 ? 1 : -1;
    left[idxL] += (sign * 0.3) / (t + 1);
    right[idxR] += (-sign * 0.3) / (t + 1);
  }

  let lpL = 0;
  let lpR = 0;
  let sumL = 0;
  let sumR = 0;
  for (let i = preDelaySamples; i < length; i++) {
    const n = (i - preDelaySamples) / Math.max(1, length - preDelaySamples);
    const fadeIn = Math.min(1, (i - preDelaySamples) / Math.max(1, sampleRate * 0.02));
    const factor = Math.exp(-n * decay) * fadeIn;
    // Progressive air-absorption damping so high frequencies decay naturally faster
    const damp = Math.max(0.08, 0.58 - n * 0.48);
    const noiseL = (randL() * 2 - 1) * factor;
    const noiseR = (randR() * 2 - 1) * factor;
    lpL += damp * (noiseL - lpL);
    lpR += damp * (noiseR - lpR);
    const sL = lpL * 0.85;
    const sR = lpR * 0.85;
    left[i] += sL;
    right[i] += sR;
    sumL += left[i];
    sumR += right[i];
  }

  // DC-center both channels cleanly so convolver tail never adds sub-1Hz offset
  const meanL = sumL / length;
  const meanR = sumR / length;
  for (let i = 0; i < length; i++) {
    left[i] -= meanL;
    right[i] -= meanR;
  }
  return impulse;
}

const clampNum = (n: number, min: number, max: number) =>
  Math.min(max, Math.max(min, n));

export function analyzeAudioBufferBpm(buffer: AudioBuffer): {
  bpm: number;
  confidence: number;
  firstBeat: number;
  rms: number;
  peak: number;
  duration: number;
} {
  const SAMPLE_HZ = 200; // 5 ms envelope frames for tight beat-grid & sub-0.1 BPM resolution
  const sr = Math.max(8000, buffer.sampleRate || 44100);
  const length = Math.min(buffer.length, Math.floor(sr * 150));
  const channels = Math.max(1, buffer.numberOfChannels);
  const blocks = Math.ceil((length / sr) * SAMPLE_HZ);
  const windowSize = Math.max(1, Math.floor(sr / SAMPLE_HZ));
  const env = new Float32Array(blocks);
  const bassEnv = new Float32Array(blocks);
  const ch0 = buffer.getChannelData(0);
  const ch1 = channels > 1 ? buffer.getChannelData(1) : ch0;

  // 1-pole ~180 Hz low-pass for kick/sub transient weighting
  const stride = length > sr * 100 ? 3 : 2;
  const effSr = sr / stride;
  const alphaBass = 1 - Math.exp((-2 * Math.PI * 180) / effSr);
  let lpBass = 0;

  let sum = 0;
  let peak = 0;
  let count = 0;
  for (let block = 0; block < blocks; block++) {
    const start = block * windowSize;
    const end = Math.min(length, start + windowSize);
    let power = 0;
    let bassPower = 0;
    let n = 0;
    for (let i = start; i < end; i += stride) {
      const sample = channels > 1 ? (ch0[i] + ch1[i]) * 0.5 : ch0[i];
      const a = sample < 0 ? -sample : sample;
      if (a > peak) peak = a;
      lpBass += alphaBass * (sample - lpBass);
      sum += sample * sample;
      power += sample * sample;
      bassPower += lpBass * lpBass;
      count++;
      n++;
    }
    const invN = 1 / Math.max(1, n);
    env[block] = Math.sqrt(power * invN);
    bassEnv[block] = Math.sqrt(bassPower * invN);
  }

  if (env.length < 300) {
    return {
      bpm: 124,
      confidence: 0,
      firstBeat: 0,
      rms: Math.sqrt(sum / Math.max(1, count)),
      peak,
      duration: buffer.duration,
    };
  }

  let envSum = 0;
  for (let i = 0; i < env.length; i++) envSum += env[i];
  const mean = envSum / env.length;

  // Bass-weighted spectral flux onset curve (70% sub/kick, 30% broadband)
  const diff = new Float32Array(env.length);
  let prev = 0;
  let prevBass = 0;
  let dPeak = 0;
  for (let i = 0; i < env.length; i++) {
    const fullFlux = Math.max(0, env[i] - prev * 0.94 - mean * 0.06);
    const bassFlux = Math.max(0, bassEnv[i] - prevBass * 0.92 - mean * 0.03);
    const x = bassFlux * 0.7 + fullFlux * 0.3;
    diff[i] = x;
    if (x > dPeak) dPeak = x;
    prev = env[i];
    prevBass = bassEnv[i];
  }

  const onset = new Float32Array(diff.length);
  const cut = dPeak * 0.09;
  for (let i = 2; i < diff.length - 2; i++) {
    const v = diff[i];
    if (v > cut && v >= diff[i - 1] && v >= diff[i + 1]) {
      onset[i] = v / Math.max(1e-6, dPeak);
    }
  }

  // Pick the richest 60-second groove window for BPM autocorrelation (avoids ambient beatless intros)
  const grooveLen = Math.min(onset.length, SAMPLE_HZ * 60);
  let grooveStart = 0;
  if (onset.length > grooveLen + SAMPLE_HZ * 10) {
    let bestGrooveScore = -1;
    const hop = SAMPLE_HZ * 10;
    for (let s = 0; s + grooveLen <= onset.length; s += hop) {
      let winEnergy = 0;
      for (let i = s; i < s + grooveLen; i++) {
        winEnergy += onset[i];
      }
      if (winEnergy > bestGrooveScore) {
        bestGrooveScore = winEnergy;
        grooveStart = s;
      }
    }
  }
  const grooveEnd = grooveStart + grooveLen;

  const maxLag = Math.ceil((SAMPLE_HZ * 60) / 70);
  const minLag = Math.floor((SAMPLE_HZ * 60) / 176);
  const scores = new Float64Array(maxLag + 2);

  const autocorrAt = (lag: number): number => {
    const overlap = grooveLen - lag;
    if (lag < 4 || overlap <= 32) return 0;
    let s = 0;
    for (let i = grooveStart + lag; i < grooveEnd; i++) {
      s += onset[i] * onset[i - lag];
    }
    return (s * grooveLen) / overlap;
  };

  let best = 0;
  let bestLag = 0;
  let runner = 0;
  for (let lag = minLag; lag <= maxLag; lag++) {
    const base = autocorrAt(lag);
    const doubleHarm = autocorrAt(lag * 2) * 0.45;
    const halfHarm = autocorrAt(Math.round(lag * 0.5)) * 0.25;
    // Gentle prior favoring club/pop center (~122 BPM) only as tie-breaker against x2/x0.5 ambiguity
    const prior = 1 - Math.abs(122 - (60 * SAMPLE_HZ) / lag) / 2400;
    const score = (base + doubleHarm + halfHarm) * prior;
    scores[lag] = score;
    if (score > best) {
      runner = best;
      best = score;
      bestLag = lag;
    } else if (score > runner) {
      runner = score;
    }
  }

  let exactLag = bestLag;
  if (bestLag > minLag && bestLag < maxLag) {
    const sPrev = scores[bestLag - 1];
    const sCurr = scores[bestLag];
    const sNext = scores[bestLag + 1];
    const denom = 2 * (sPrev - 2 * sCurr + sNext);
    if (Math.abs(denom) > 1e-9) {
      const shift = clampNum((sPrev - sNext) / denom, -0.5, 0.5);
      exactLag = bestLag + shift;
    }
  }

  const rawBpm =
    !exactLag || best < 0.008 ? 124 : clampNum((60 * SAMPLE_HZ) / exactLag, 70, 176);
  // Snap within 0.08 BPM of integer when nearly exact (studio tracks), else keep 0.1 BPM precision
  const nearestInt = Math.round(rawBpm);
  const bpm =
    Math.abs(rawBpm - nearestInt) < 0.09
      ? nearestInt
      : Number(rawBpm.toFixed(1));
  const confidence = clampNum(best / (best + Math.max(0.025, runner * 0.88)), 0, 1);

  // Phase-locked downbeat finder (0.5-frame = 2.5 ms resolution) across full onset curve
  const beatLag = (60 * SAMPLE_HZ) / bpm;
  let bestPhase = 0;
  let bestPhaseScore = -1;
  const maxPhaseSteps = Math.max(4, Math.floor(beatLag * 2));
  for (let p = 0; p < maxPhaseSteps; p++) {
    const phase = p * 0.5;
    let pScore = 0;
    for (let k = 0; ; k++) {
      const idx = Math.round(phase + k * beatLag);
      if (idx >= onset.length) break;
      const w = k % 4 === 0 ? 1.25 : 1.0; // slight 4-beat bar weight
      const neighbor = Math.max(
        onset[idx],
        idx > 0 ? onset[idx - 1] * 0.65 : 0,
        idx + 1 < onset.length ? onset[idx + 1] * 0.65 : 0
      );
      pScore += neighbor * w;
    }
    if (pScore > bestPhaseScore) {
      bestPhaseScore = pScore;
      bestPhase = phase;
    }
  }

  // Advance firstBeat past initial near-silence lead-in
  const rmsGlobal = Math.sqrt(sum / Math.max(1, count));
  const activeCut = Math.max(0.015, rmsGlobal * 0.35);
  let firstActiveFrame = 0;
  while (firstActiveFrame < env.length - 1 && env[firstActiveFrame] < activeCut) {
    firstActiveFrame++;
  }
  let firstBeatSec = bestPhase / SAMPLE_HZ;
  const beatSec = 60 / bpm;
  const activeStartSec = firstActiveFrame / SAMPLE_HZ;
  while (firstBeatSec + 0.04 < activeStartSec && firstBeatSec + beatSec < buffer.duration) {
    firstBeatSec += beatSec;
  }

  return {
    bpm,
    confidence,
    firstBeat: Number(Math.min(firstBeatSec, Math.max(0, buffer.duration - beatSec)).toFixed(3)),
    rms: rmsGlobal,
    peak,
    duration: buffer.duration,
  };
}
