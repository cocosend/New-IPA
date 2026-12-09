/**
 * Beatwave DSP Synthesizer, Spectral Waveform Analyzer & Phrase-Aware AutoMix Math
 * Ported directly from user's beatwave-synth.js & automix.js
 * Zero external asset dependencies — renders crisp 44.1kHz stereo club tracks offline.
 */
import { SpectralBin } from '../types';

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
  resonanceQ = 2.0
): {
  mode: 'flat' | 'lowpass' | 'highpass';
  frequency: number;
  resonanceQ: number;
} {
  const deadband = 0.025;
  if (Math.abs(sliderPos - 0.5) <= deadband) {
    return { mode: 'flat', frequency: 20000, resonanceQ: 0.7 };
  }
  if (sliderPos < 0.5) {
    const norm = sliderPos / (0.5 - deadband);
    return {
      mode: 'lowpass',
      frequency: normalizedToLogHz(norm, 35, 19000),
      resonanceQ,
    };
  }
  const norm = (sliderPos - (0.5 + deadband)) / (0.5 - deadband);
  return {
    mode: 'highpass',
    frequency: normalizedToLogHz(norm, 25, 14000),
    resonanceQ,
  };
}

export function calculateDelaySeconds(bpm: number, division: string): number {
  const beatSec = 60 / Math.max(60, bpm);
  switch (division) {
    case '1/2':
      return beatSec * 2;
    case '1/4':
      return beatSec;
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

export function createSyntheticReverbImpulse(
  ctx: BaseAudioContext,
  durationSec = 1.8,
  decay = 2.5
): AudioBuffer {
  const sampleRate = ctx.sampleRate;
  const length = Math.floor(sampleRate * durationSec);
  const impulse = ctx.createBuffer(2, length, sampleRate);
  const left = impulse.getChannelData(0);
  const right = impulse.getChannelData(1);
  for (let i = 0; i < length; i++) {
    const n = i / length;
    const factor = Math.exp(-n * decay);
    left[i] = (Math.random() * 2 - 1) * factor;
    right[i] = (Math.random() * 2 - 1) * factor;
  }
  return impulse;
}

/** Extract tri-band spectral peaks from an AudioBuffer for real signal-first waveforms. */
export function extractSpectralWaveform(
  buffer: AudioBuffer,
  binCount = 240
): SpectralBin[] {
  const ch0 = buffer.getChannelData(0);
  const ch1 = buffer.numberOfChannels > 1 ? buffer.getChannelData(1) : ch0;
  const total = ch0.length;
  const samplesPerBin = Math.max(1, Math.floor(total / binCount));
  const bins: SpectralBin[] = [];

  for (let b = 0; b < binCount; b++) {
    const start = b * samplesPerBin;
    const end = Math.min(total, start + samplesPerBin);
    const step = Math.max(1, Math.floor((end - start) / 180));

    let peak = 0;
    let lowEnergy = 0;
    let highEnergy = 0;
    let prev = 0;
    let prev2 = 0;
    let count = 0;

    for (let i = start; i < end; i += step) {
      const s = ((ch0[i] ?? 0) + (ch1[i] ?? 0)) * 0.5;
      const abs = Math.abs(s);
      if (abs > peak) peak = abs;

      // Simple 1-pole low/high energy split for spectral coloring
      const lp = (s + prev + prev2) / 3;
      const hp = s - prev;
      lowEnergy += lp * lp;
      highEnergy += hp * hp;
      prev2 = prev;
      prev = s;
      count++;
    }

    const inv = 1 / Math.max(1, count);
    const lowRms = Math.sqrt(lowEnergy * inv);
    const highRms = Math.sqrt(highEnergy * inv);
    const midRms = Math.max(0, peak * 0.65 - (lowRms + highRms) * 0.25);

    bins.push({
      low: Math.min(1, lowRms * 2.6),
      mid: Math.min(1, midRms * 1.9),
      high: Math.min(1, highRms * 2.4),
      peak: Math.min(1, peak * 1.15),
    });
  }

  return bins;
}

/** Synthesize Deck A track: "Night Circuit" (124.00 BPM, F# minor, 32 bars) */
export async function synthesizeNightCircuit(): Promise<AudioBuffer> {
  const bpm = 124;
  const bars = 32;
  const secPerBeat = 60 / bpm;
  const secPerBar = secPerBeat * 4;
  const totalDuration = bars * secPerBar;
  const sampleRate = 44100;
  const length = Math.ceil(totalDuration * sampleRate);
  const offline = new OfflineAudioContext(2, length, sampleRate);

  const master = offline.createGain();
  master.gain.value = 0.84;
  master.connect(offline.destination);

  const convolver = offline.createConvolver();
  convolver.buffer = createSyntheticReverbImpulse(offline, 1.5, 2.8);
  const reverbGain = offline.createGain();
  reverbGain.gain.value = 0.17;
  convolver.connect(reverbGain).connect(master);

  const delay = offline.createDelay(1.0);
  delay.delayTime.value = calculateDelaySeconds(bpm, '1/8');
  const delayFeedback = offline.createGain();
  delayFeedback.gain.value = 0.32;
  const delayGain = offline.createGain();
  delayGain.gain.value = 0.14;
  delay.connect(delayFeedback).connect(delay);
  delay.connect(delayGain).connect(master);

  // Reusable noise buffers for speed
  const clapBuf = offline.createBuffer(
    1,
    Math.floor(sampleRate * 0.12),
    sampleRate
  );
  const clapData = clapBuf.getChannelData(0);
  for (let i = 0; i < clapData.length; i++) clapData[i] = Math.random() * 2 - 1;

  const hatBuf = offline.createBuffer(
    1,
    Math.floor(sampleRate * 0.05),
    sampleRate
  );
  const hatData = hatBuf.getChannelData(0);
  for (let i = 0; i < hatData.length; i++) hatData[i] = Math.random() * 2 - 1;

  const acidNotes = [
    46.25, 46.25, 55.0, 46.25, 61.74, 55.0, 41.2, 46.25, 69.3, 61.74, 55.0,
    46.25, 82.4, 69.3, 55.0, 41.2,
  ];

  for (let bar = 0; bar < bars; bar++) {
    const barTime = bar * secPerBar;
    const isBreak = (bar >= 12 && bar < 16) || (bar >= 28 && bar < 30);

    for (let beat = 0; beat < 4; beat++) {
      const beatTime = barTime + beat * secPerBeat;
      if (!isBreak || (bar === 15 && beat >= 2)) {
        // 909 Kick
        const kickOsc = offline.createOscillator();
        const kickGain = offline.createGain();
        kickOsc.type = 'sine';
        kickOsc.frequency.setValueAtTime(155, beatTime);
        kickOsc.frequency.exponentialRampToValueAtTime(42, beatTime + 0.08);
        kickGain.gain.setValueAtTime(0.85, beatTime);
        kickGain.gain.exponentialRampToValueAtTime(0.001, beatTime + 0.28);
        kickOsc.connect(kickGain).connect(master);
        kickOsc.start(beatTime);
        kickOsc.stop(beatTime + 0.3);

        // Sub Rumble
        const subOsc = offline.createOscillator();
        const subGain = offline.createGain();
        const subFilter = offline.createBiquadFilter();
        subOsc.type = 'triangle';
        subOsc.frequency.setValueAtTime(38, beatTime);
        subFilter.type = 'lowpass';
        subFilter.frequency.setValueAtTime(95, beatTime);
        subGain.gain.setValueAtTime(0.05, beatTime);
        subGain.gain.linearRampToValueAtTime(0.4, beatTime + 0.12);
        subGain.gain.exponentialRampToValueAtTime(0.01, beatTime + 0.38);
        subOsc.connect(subFilter).connect(subGain).connect(master);
        subOsc.start(beatTime);
        subOsc.stop(beatTime + 0.4);
      }

      if ((beat === 1 || beat === 3) && (!isBreak || bar === 15)) {
        const clapSrc = offline.createBufferSource();
        clapSrc.buffer = clapBuf;
        const clapFilt = offline.createBiquadFilter();
        clapFilt.type = 'bandpass';
        clapFilt.frequency.setValueAtTime(1200, beatTime);
        clapFilt.Q.setValueAtTime(1.8, beatTime);
        const clapGain = offline.createGain();
        clapGain.gain.setValueAtTime(0.36, beatTime);
        clapGain.gain.exponentialRampToValueAtTime(0.001, beatTime + 0.12);
        clapSrc.connect(clapFilt).connect(clapGain).connect(master);
        clapGain.connect(convolver);
        clapSrc.start(beatTime);
      }
    }

    const secPer16th = secPerBeat / 4;
    for (let step = 0; step < 16; step++) {
      const stepTime = barTime + step * secPer16th;
      const isOffbeat = step % 4 === 2;
      const isGhost = step % 2 === 1;
      if (
        (isOffbeat || (isGhost && bar % 2 === 1)) &&
        (!isBreak || bar >= 14)
      ) {
        const hatSrc = offline.createBufferSource();
        hatSrc.buffer = hatBuf;
        const hatFilt = offline.createBiquadFilter();
        hatFilt.type = 'highpass';
        hatFilt.frequency.setValueAtTime(7000, stepTime);
        const hatGain = offline.createGain();
        hatGain.gain.setValueAtTime(isOffbeat ? 0.27 : 0.11, stepTime);
        hatGain.gain.exponentialRampToValueAtTime(0.001, stepTime + 0.045);
        hatSrc.connect(hatFilt).connect(hatGain).connect(master);
        hatSrc.start(stepTime);
      }

      const noteFreq = acidNotes[step % acidNotes.length];
      const isAccent = step % 4 === 0 || step === 10;
      if (step % 2 === 0 || isAccent) {
        const osc = offline.createOscillator();
        const filt = offline.createBiquadFilter();
        const gain = offline.createGain();
        osc.type = 'sawtooth';
        osc.frequency.setValueAtTime(
          noteFreq * (bar >= 16 ? 2 : 1),
          stepTime
        );
        filt.type = 'lowpass';
        const cutoff = isAccent ? 2400 : 900;
        filt.frequency.setValueAtTime(cutoff, stepTime);
        filt.frequency.exponentialRampToValueAtTime(
          180,
          stepTime + (isAccent ? 0.22 : 0.12)
        );
        filt.Q.setValueAtTime(isAccent ? 7.0 : 4.5, stepTime);
        gain.gain.setValueAtTime(isAccent ? 0.34 : 0.2, stepTime);
        gain.gain.exponentialRampToValueAtTime(0.001, stepTime + 0.24);
        osc.connect(filt).connect(gain).connect(master);
        gain.connect(delay);
        osc.start(stepTime);
        osc.stop(stepTime + 0.25);
      }
    }

    if (bar === 15 || bar === 31) {
      const swellOsc = offline.createOscillator();
      const swellFilt = offline.createBiquadFilter();
      const swellGain = offline.createGain();
      swellOsc.type = 'sawtooth';
      swellOsc.frequency.setValueAtTime(110, barTime);
      swellOsc.frequency.exponentialRampToValueAtTime(880, barTime + secPerBar);
      swellFilt.type = 'bandpass';
      swellFilt.frequency.setValueAtTime(300, barTime);
      swellFilt.frequency.exponentialRampToValueAtTime(
        6000,
        barTime + secPerBar
      );
      swellFilt.Q.setValueAtTime(3.5, barTime);
      swellGain.gain.setValueAtTime(0.01, barTime);
      swellGain.gain.linearRampToValueAtTime(0.32, barTime + secPerBar * 0.9);
      swellGain.gain.exponentialRampToValueAtTime(0.001, barTime + secPerBar);
      swellOsc.connect(swellFilt).connect(swellGain).connect(master);
      swellGain.connect(convolver);
      swellOsc.start(barTime);
      swellOsc.stop(barTime + secPerBar);
    }
  }

  return offline.startRendering();
}

/** Synthesize Deck B track: "Retro Coast" (125.00 BPM, A minor, 32 bars) */
export async function synthesizeRetroCoast(): Promise<AudioBuffer> {
  const bpm = 125;
  const bars = 32;
  const secPerBeat = 60 / bpm;
  const secPerBar = secPerBeat * 4;
  const totalDuration = bars * secPerBar;
  const sampleRate = 44100;
  const length = Math.ceil(totalDuration * sampleRate);
  const offline = new OfflineAudioContext(2, length, sampleRate);

  const master = offline.createGain();
  master.gain.value = 0.84;
  master.connect(offline.destination);

  const convolver = offline.createConvolver();
  convolver.buffer = createSyntheticReverbImpulse(offline, 2.0, 2.1);
  const reverbGain = offline.createGain();
  reverbGain.gain.value = 0.22;
  convolver.connect(reverbGain).connect(master);

  const delay = offline.createDelay(1.0);
  delay.delayTime.value = calculateDelaySeconds(bpm, '1/4');
  const delayFeedback = offline.createGain();
  delayFeedback.gain.value = 0.34;
  const delayGain = offline.createGain();
  delayGain.gain.value = 0.17;
  delay.connect(delayFeedback).connect(delay);
  delay.connect(delayGain).connect(master);

  const snareBuf = offline.createBuffer(
    1,
    Math.floor(sampleRate * 0.15),
    sampleRate
  );
  const snareData = snareBuf.getChannelData(0);
  for (let i = 0; i < snareData.length; i++)
    snareData[i] = Math.random() * 2 - 1;

  const hatBuf = offline.createBuffer(
    1,
    Math.floor(sampleRate * 0.07),
    sampleRate
  );
  const hatData = hatBuf.getChannelData(0);
  for (let i = 0; i < hatData.length; i++) hatData[i] = Math.random() * 2 - 1;

  const chordRoots = [55.0, 43.65, 65.4, 49.0];
  const chordTriads = [
    [220.0, 261.63, 329.63],
    [174.61, 220.0, 261.63],
    [261.63, 329.63, 392.0],
    [196.0, 246.94, 293.66],
  ];

  for (let bar = 0; bar < bars; bar++) {
    const barTime = bar * secPerBar;
    const chordIndex = Math.floor(bar / 2) % 4;
    const rootFreq = chordRoots[chordIndex];
    const triad = chordTriads[chordIndex];

    for (let beat = 0; beat < 4; beat++) {
      const beatTime = barTime + beat * secPerBeat;
      const kickOsc = offline.createOscillator();
      const kickGain = offline.createGain();
      kickOsc.type = 'sine';
      kickOsc.frequency.setValueAtTime(140, beatTime);
      kickOsc.frequency.exponentialRampToValueAtTime(48, beatTime + 0.09);
      kickGain.gain.setValueAtTime(0.82, beatTime);
      kickGain.gain.exponentialRampToValueAtTime(0.001, beatTime + 0.32);
      kickOsc.connect(kickGain).connect(master);
      kickOsc.start(beatTime);
      kickOsc.stop(beatTime + 0.35);

      if (beat === 1 || beat === 3) {
        const snareSrc = offline.createBufferSource();
        snareSrc.buffer = snareBuf;
        const snareFilt = offline.createBiquadFilter();
        snareFilt.type = 'highpass';
        snareFilt.frequency.setValueAtTime(1600, beatTime);
        const snareGain = offline.createGain();
        snareGain.gain.setValueAtTime(0.32, beatTime);
        snareGain.gain.exponentialRampToValueAtTime(0.001, beatTime + 0.14);
        snareSrc.connect(snareFilt).connect(snareGain).connect(master);
        snareGain.connect(convolver);
        snareSrc.start(beatTime);
      }
    }

    const secPer16th = secPerBeat / 4;
    for (let step = 0; step < 16; step++) {
      const stepTime = barTime + step * secPer16th;
      const bassOsc = offline.createOscillator();
      const bassFilt = offline.createBiquadFilter();
      const bassGain = offline.createGain();
      bassOsc.type = 'sawtooth';
      bassOsc.frequency.setValueAtTime(
        rootFreq * (step % 4 === 3 ? 2 : 1),
        stepTime
      );
      bassFilt.type = 'lowpass';
      bassFilt.frequency.setValueAtTime(750, stepTime);
      bassFilt.frequency.exponentialRampToValueAtTime(220, stepTime + 0.1);
      bassFilt.Q.setValueAtTime(3.0, stepTime);
      bassGain.gain.setValueAtTime(0.32, stepTime);
      bassGain.gain.exponentialRampToValueAtTime(0.001, stepTime + 0.11);
      bassOsc.connect(bassFilt).connect(bassGain).connect(master);
      bassOsc.start(stepTime);
      bassOsc.stop(stepTime + 0.12);

      if (step % 4 === 2) {
        const hatSrc = offline.createBufferSource();
        hatSrc.buffer = hatBuf;
        const hatFilt = offline.createBiquadFilter();
        hatFilt.type = 'highpass';
        hatFilt.frequency.setValueAtTime(6500, stepTime);
        const hatGain = offline.createGain();
        hatGain.gain.setValueAtTime(0.24, stepTime);
        hatGain.gain.exponentialRampToValueAtTime(0.001, stepTime + 0.06);
        hatSrc.connect(hatFilt).connect(hatGain).connect(master);
        hatSrc.start(stepTime);
      }
    }

    if (bar % 2 === 0) {
      triad.forEach((freq) => {
        const padOsc = offline.createOscillator();
        const padFilt = offline.createBiquadFilter();
        const padGain = offline.createGain();
        padOsc.type = 'sawtooth';
        padOsc.frequency.setValueAtTime(freq, barTime);
        padFilt.type = 'lowpass';
        padFilt.frequency.setValueAtTime(1400, barTime);
        padGain.gain.setValueAtTime(0.01, barTime);
        padGain.gain.linearRampToValueAtTime(0.11, barTime + 0.4);
        padGain.gain.setValueAtTime(0.11, barTime + secPerBar * 2 - 0.4);
        padGain.gain.linearRampToValueAtTime(0.001, barTime + secPerBar * 2);
        padOsc.connect(padFilt).connect(padGain).connect(master);
        padGain.connect(convolver);
        padGain.connect(delay);
        padOsc.start(barTime);
        padOsc.stop(barTime + secPerBar * 2);
      });
    }
  }

  return offline.startRendering();
}

export interface SetTrackSynthSpec {
  bpm: number;
  rootHz: number;
  isMajor: boolean;
  energy: number; // 1..10
  seed: number;
  bars?: number;
}

/**
 * Parametric offline stereo club track synthesizer for the 10-Track Harmonic Set.
 * Generates distinct musical arrangements tuned to exact Camelot keys & BPMs.
 */
export async function synthesizeSetTrackBuffer(
  spec: SetTrackSynthSpec
): Promise<AudioBuffer> {
  const bpm = Math.max(96, Math.min(150, spec.bpm));
  const bars = spec.bars ?? 16;
  const secPerBeat = 60 / bpm;
  const secPerBar = secPerBeat * 4;
  const totalDuration = bars * secPerBar;
  const sampleRate = 44100;
  const length = Math.ceil(totalDuration * sampleRate);
  const offline = new OfflineAudioContext(2, length, sampleRate);

  const master = offline.createGain();
  master.gain.value = 0.82;
  master.connect(offline.destination);

  const convolver = offline.createConvolver();
  convolver.buffer = createSyntheticReverbImpulse(offline, 1.4, 2.6);
  const reverbGain = offline.createGain();
  reverbGain.gain.value = 0.14 + (10 - spec.energy) * 0.012;
  convolver.connect(reverbGain).connect(master);

  const delay = offline.createDelay(1.0);
  delay.delayTime.value = calculateDelaySeconds(bpm, spec.seed % 2 === 0 ? '1/8' : '1/8T');
  const delayFb = offline.createGain();
  delayFb.gain.value = 0.28;
  const delayOut = offline.createGain();
  delayOut.gain.value = 0.13;
  delay.connect(delayFb).connect(delay);
  delay.connect(delayOut).connect(master);

  const noiseBuf = offline.createBuffer(1, Math.floor(sampleRate * 0.12), sampleRate);
  const nd = noiseBuf.getChannelData(0);
  let rng = (spec.seed * 1664525 + 1013904223) >>> 0;
  for (let i = 0; i < nd.length; i++) {
    rng = (rng * 1664525 + 1013904223) >>> 0;
    nd[i] = (rng / 4294967295) * 2 - 1;
  }

  const scaleSemis = spec.isMajor
    ? [0, 2, 4, 7, 9, 12, 14, 16]
    : [0, 3, 5, 7, 10, 12, 15, 17];
  const semiToHz = (base: number, semi: number) => base * Math.pow(2, semi / 12);
  const energy01 = Math.max(0.1, Math.min(1, spec.energy / 10));
  const waveTypes: OscillatorType[] = ['sawtooth', 'triangle', 'square', 'sawtooth'];
  const bassWave = waveTypes[spec.seed % waveTypes.length];

  for (let bar = 0; bar < bars; bar++) {
    const barTime = bar * secPerBar;
    const isIntro = bar < 2;
    const isBreak = bar === 7 || bar === 15;
    const progStep = Math.floor(bar / 2) % 4;
    const rootShift = [0, spec.isMajor ? 5 : 3, spec.isMajor ? 7 : 5, spec.isMajor ? 9 : 7][progStep];
    const barRoot = semiToHz(spec.rootHz, rootShift);

    // 4-on-the-floor Kick + Clap
    for (let beat = 0; beat < 4; beat++) {
      const beatTime = barTime + beat * secPerBeat;
      if (!isBreak || beat === 0) {
        const kick = offline.createOscillator();
        const kGain = offline.createGain();
        kick.type = 'sine';
        kick.frequency.setValueAtTime(135 + energy01 * 38, beatTime);
        kick.frequency.exponentialRampToValueAtTime(42 + (spec.seed % 8), beatTime + 0.085);
        kGain.gain.setValueAtTime(0.72 + energy01 * 0.16, beatTime);
        kGain.gain.exponentialRampToValueAtTime(0.001, beatTime + 0.27);
        kick.connect(kGain).connect(master);
        kick.start(beatTime);
        kick.stop(beatTime + 0.3);
      }

      if ((beat === 1 || beat === 3) && (!isIntro || spec.energy >= 7)) {
        const clap = offline.createBufferSource();
        clap.buffer = noiseBuf;
        const bp = offline.createBiquadFilter();
        bp.type = 'bandpass';
        bp.frequency.setValueAtTime(1150 + (spec.seed % 5) * 220, beatTime);
        bp.Q.setValueAtTime(1.6, beatTime);
        const cg = offline.createGain();
        cg.gain.setValueAtTime(0.24 + energy01 * 0.14, beatTime);
        cg.gain.exponentialRampToValueAtTime(0.001, beatTime + 0.11);
        clap.connect(bp).connect(cg).connect(master);
        cg.connect(convolver);
        clap.start(beatTime);
      }
    }

    // 16th groove: hats + rolling bassline + melodic pluck
    const sec16 = secPerBeat / 4;
    for (let step = 0; step < 16; step++) {
      const t = barTime + step * sec16;
      const isOff = step % 4 === 2;
      if (isOff || (energy01 > 0.55 && step % 2 === 1)) {
        const hat = offline.createBufferSource();
        hat.buffer = noiseBuf;
        const hp = offline.createBiquadFilter();
        hp.type = 'highpass';
        hp.frequency.setValueAtTime(6800 + (spec.seed % 3) * 800, t);
        const hg = offline.createGain();
        hg.gain.setValueAtTime(isOff ? 0.22 : 0.09, t);
        hg.gain.exponentialRampToValueAtTime(0.001, t + 0.045);
        hat.connect(hp).connect(hg).connect(master);
        hat.start(t);
      }

      const bassHit =
        spec.seed % 3 === 0
          ? step % 2 === 0
          : spec.seed % 3 === 1
            ? step % 4 !== 0
            : step === 0 || step === 3 || step === 6 || step === 10 || step === 14;
      if (bassHit && !isBreak) {
        const bOsc = offline.createOscillator();
        const bFlt = offline.createBiquadFilter();
        const bGain = offline.createGain();
        bOsc.type = bassWave;
        const octaveMul = step === 14 || step === 7 ? 2 : 1;
        bOsc.frequency.setValueAtTime(barRoot * octaveMul, t);
        bFlt.type = 'lowpass';
        bFlt.frequency.setValueAtTime(420 + energy01 * 1250, t);
        bFlt.frequency.exponentialRampToValueAtTime(140, t + 0.14);
        bFlt.Q.setValueAtTime(2.6 + energy01 * 3.5, t);
        bGain.gain.setValueAtTime(0.24 + energy01 * 0.1, t);
        bGain.gain.exponentialRampToValueAtTime(0.001, t + 0.16);
        bOsc.connect(bFlt).connect(bGain).connect(master);
        bOsc.start(t);
        bOsc.stop(t + 0.18);
      }

      // Melodic lead/arp motif tuned to Camelot scale
      if (!isIntro && (step === 0 || step === 3 || step === 6 || step === 11 || (energy01 > 0.7 && step === 14))) {
        const degIdx = (step + bar + spec.seed) % scaleSemis.length;
        const leadHz = semiToHz(spec.rootHz * 4, scaleSemis[degIdx]);
        const lOsc = offline.createOscillator();
        const lFlt = offline.createBiquadFilter();
        const lGain = offline.createGain();
        lOsc.type = spec.seed % 2 === 0 ? 'sawtooth' : 'triangle';
        lOsc.frequency.setValueAtTime(leadHz, t);
        lFlt.type = 'lowpass';
        lFlt.frequency.setValueAtTime(1800 + energy01 * 2800, t);
        lFlt.frequency.exponentialRampToValueAtTime(520, t + 0.22);
        lGain.gain.setValueAtTime(0.11 + energy01 * 0.06, t);
        lGain.gain.exponentialRampToValueAtTime(0.001, t + 0.24);
        lOsc.connect(lFlt).connect(lGain).connect(master);
        lGain.connect(delay);
        lGain.connect(convolver);
        lOsc.start(t);
        lOsc.stop(t + 0.26);
      }
    }

    // Lush harmonic chord pad every 2 bars
    if (bar % 2 === 0) {
      const triadSemis = spec.isMajor ? [0, 4, 7] : [0, 3, 7];
      for (const sOff of triadSemis) {
        const pOsc = offline.createOscillator();
        const pFlt = offline.createBiquadFilter();
        const pGain = offline.createGain();
        pOsc.type = 'sawtooth';
        pOsc.frequency.setValueAtTime(semiToHz(barRoot * 4, sOff), barTime);
        pFlt.type = 'lowpass';
        pFlt.frequency.setValueAtTime(950 + energy01 * 1200, barTime);
        pGain.gain.setValueAtTime(0.005, barTime);
        pGain.gain.linearRampToValueAtTime(0.065, barTime + 0.35);
        pGain.gain.setValueAtTime(0.065, barTime + secPerBar * 1.75);
        pGain.gain.linearRampToValueAtTime(0.001, barTime + secPerBar * 2);
        pOsc.connect(pFlt).connect(pGain).connect(master);
        pGain.connect(convolver);
        pOsc.start(barTime);
        pOsc.stop(barTime + secPerBar * 2);
      }
    }
  }

  return offline.startRendering();
}

/** Tempo & RMS analyzer from user's automix.js for uploaded tracks */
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
  const SAMPLE_HZ = 100;
  const sr = buffer.sampleRate;
  const length = Math.min(buffer.length, Math.floor(sr * 80));
  const channels = Math.max(1, buffer.numberOfChannels);
  const blocks = Math.ceil((length / sr) * SAMPLE_HZ);
  const windowSize = Math.max(1, Math.floor(sr / SAMPLE_HZ));
  const env = new Float32Array(blocks);
  const samples = Array.from({ length: Math.min(2, channels) }, (_, i) =>
    buffer.getChannelData(i)
  );

  let sum = 0;
  let peak = 0;
  let count = 0;
  for (let block = 0; block < blocks; block++) {
    const start = block * windowSize;
    const end = Math.min(length, start + windowSize);
    let power = 0;
    let n = 0;
    for (let i = start; i < end; i += 2) {
      let sample = 0;
      for (const arr of samples) sample += (arr[i] ?? 0) / samples.length;
      const a = Math.abs(sample);
      if (a > peak) peak = a;
      sum += sample * sample;
      count++;
      power += sample * sample;
      n++;
    }
    env[block] = Math.sqrt(power / Math.max(1, n));
  }

  if (env.length < 150) {
    return {
      bpm: 124,
      confidence: 0,
      firstBeat: 0,
      rms: Math.sqrt(sum / Math.max(1, count)),
      peak,
      duration: buffer.duration,
    };
  }

  const mean = env.reduce((a, b) => a + b, 0) / env.length;
  const diff = new Float32Array(env.length);
  let prev = 0;
  let dPeak = 0;
  for (let i = 0; i < env.length; i++) {
    const x = Math.max(0, env[i] - prev * 0.95 - mean * 0.08);
    diff[i] = x;
    if (x > dPeak) dPeak = x;
    prev = env[i];
  }

  const onset = new Float32Array(diff.length);
  const cut = dPeak * 0.11;
  for (let i = 2; i < diff.length - 2; i++) {
    const v = diff[i];
    if (v > cut && v >= diff[i - 1] && v >= diff[i + 1]) {
      onset[i] = v / Math.max(1e-6, dPeak);
      i += 2;
    }
  }

  const maxLag = Math.floor((SAMPLE_HZ * 60) / 80);
  const minLag = Math.floor((SAMPLE_HZ * 60) / 175);
  let best = 0;
  let bestLag = 0;
  let runner = 0;
  for (let lag = minLag; lag <= maxLag; lag++) {
    let score = 0;
    for (let i = lag; i < onset.length; i++) {
      score += onset[i] * (onset[i - lag] ?? 0);
    }
    score *= 1 - Math.abs(124 - (60 * SAMPLE_HZ) / lag) / 1600;
    if (score > best) {
      runner = best;
      best = score;
      bestLag = lag;
    } else if (score > runner) {
      runner = score;
    }
  }

  const bpm =
    !bestLag || best < 0.008
      ? 124
      : clampNum(Math.round((60 * SAMPLE_HZ) / bestLag), 80, 175);
  const confidence = clampNum(best / (best + Math.max(0.025, runner * 0.9)), 0, 1);

  return {
    bpm,
    confidence,
    firstBeat: 0,
    rms: Math.sqrt(sum / Math.max(1, count)),
    peak,
    duration: buffer.duration,
  };
}
