/**
 * ARTSS DJ CREATOR — AutoMix DSP Core (Ported & Typed from automix.js)
 * Provides onset-envelope tempo estimation, RMS/Peak buffer analysis,
 * automatic loudness normalization (-17 dB RMS target with -1 dBTP peak guard),
 * downbeat-aligned transition planning, and equal-power crossfade curves.
 */

export interface AutoMixTrackAnalysis {
  duration: number;
  rms: number;
  peak: number;
  bpm: number;
  beatStep: number;
  firstBeat: number;
  fadeInEnd: number;
  fadeOutStart: number;
  envelope: number[];
}

export interface AutoMixTransitionPlan {
  fadeDuration: number;
  currentTriggerTime: number;
  nextCueInTime: number;
  playbackRate: number;
  bpmRatio: number;
}

const clamp = (value: number, min: number, max: number): number =>
  Math.min(max, Math.max(min, value));

export function estimateTempoFromPulses(
  pulses: number[],
  envelopeRate: number
): { bpm: number; firstBeat: number } {
  let bestBpm = 124;
  let bestScore = -1;

  for (let bpm = 86; bpm <= 168; bpm += 1) {
    const lag = Math.round((60 / bpm) * envelopeRate);
    if (lag < 2 || lag >= pulses.length) continue;

    let score = 0;
    for (let index = lag; index < pulses.length; index += 1) {
      score += pulses[index] * pulses[index - lag];
    }

    if (score > bestScore) {
      bestScore = score;
      bestBpm = bpm;
    }
  }

  const beatLag = Math.max(2, Math.round((60 / bestBpm) * envelopeRate));
  let bestPhase = 0;
  let bestPhaseScore = -1;

  for (let offset = 0; offset < beatLag; offset += 1) {
    let phaseScore = 0;
    for (let index = offset; index < pulses.length; index += beatLag) {
      phaseScore += pulses[index];
    }
    if (phaseScore > bestPhaseScore) {
      bestPhaseScore = phaseScore;
      bestPhase = offset;
    }
  }

  return {
    bpm: bestBpm,
    firstBeat: bestPhase / envelopeRate,
  };
}

export function analyzeBuffer(audioBuffer: AudioBuffer): AutoMixTrackAnalysis {
  const channelData = audioBuffer.getChannelData(0);
  const sampleRate = audioBuffer.sampleRate;
  const blockSize = Math.max(256, Math.floor(sampleRate * 0.04));
  const envelopeRate = sampleRate / blockSize;
  const envelope: number[] = [];
  const pulses: number[] = [];

  let totalEnergy = 0;
  let peak = 0;
  let previousRms = 0;

  for (let start = 0; start < channelData.length; start += blockSize) {
    const end = Math.min(channelData.length, start + blockSize);
    let blockEnergy = 0;

    for (let index = start; index < end; index += 1) {
      const sample = channelData[index];
      const abs = Math.abs(sample);
      if (abs > peak) peak = abs;
      blockEnergy += sample * sample;
    }

    const rms = Math.sqrt(blockEnergy / Math.max(1, end - start));
    envelope.push(rms);
    pulses.push(Math.max(0, rms - previousRms));
    previousRms = rms;
    totalEnergy += blockEnergy;
  }

  const globalRms = Math.sqrt(totalEnergy / Math.max(1, channelData.length));
  const threshold = Math.max(0.015, globalRms * 0.38);

  let firstActiveBlock = envelope.findIndex((value) => value >= threshold);
  if (firstActiveBlock < 0) firstActiveBlock = 0;

  let lastActiveBlock = envelope.length - 1;
  while (lastActiveBlock > firstActiveBlock && envelope[lastActiveBlock] < threshold) {
    lastActiveBlock -= 1;
  }

  const tempo = estimateTempoFromPulses(pulses, envelopeRate);
  const beatStep = 60 / tempo.bpm;
  const fadeInEnd = Math.min(audioBuffer.duration * 0.35, firstActiveBlock / envelopeRate);
  const fadeOutStart = Math.max(
    fadeInEnd + beatStep * 4,
    Math.min(audioBuffer.duration, lastActiveBlock / envelopeRate)
  );

  let firstBeat = tempo.firstBeat;
  while (firstBeat < fadeInEnd) {
    firstBeat += beatStep;
  }

  return {
    duration: audioBuffer.duration,
    rms: globalRms,
    peak,
    bpm: tempo.bpm,
    beatStep,
    firstBeat: Math.min(firstBeat, Math.max(0, audioBuffer.duration - beatStep)),
    fadeInEnd,
    fadeOutStart,
    envelope: envelope.slice(0, 96),
  };
}

export function normalizeGain(
  analysis: Pick<AutoMixTrackAnalysis, 'rms' | 'peak'>,
  targetDb = -17
): number {
  const targetRms = Math.pow(10, targetDb / 20);
  const rmsGain = targetRms / Math.max(0.02, analysis.rms || 0.08);
  const peakLimit = 0.89 / Math.max(0.05, analysis.peak || 0.5);
  return clamp(Math.min(rmsGain, peakLimit), 0.35, 2.2);
}

export function planTransition(
  currentTrack: { analysis?: Partial<AutoMixTrackAnalysis> },
  nextTrack: { analysis?: Partial<AutoMixTrackAnalysis> },
  crossfadeSeconds = 8,
  beatSync = true
): AutoMixTransitionPlan {
  const currentAnalysis = currentTrack?.analysis;
  const nextAnalysis = nextTrack?.analysis;
  const currentBpm = currentAnalysis?.bpm || 124;
  const nextBpm = nextAnalysis?.bpm || currentBpm;
  const beatStep = 60 / currentBpm;
  const phraseStep = beatStep * 4;
  const rawRatio = currentBpm / nextBpm;
  const playbackRate = beatSync ? clamp(rawRatio, 0.92, 1.08) : 1;

  const currentOutro =
    currentAnalysis?.fadeOutStart ??
    Math.max(0, (currentAnalysis?.duration || 0) - crossfadeSeconds);
  const rawStart = Math.max(0, currentOutro - crossfadeSeconds * 0.72);
  const firstBeat = currentAnalysis?.firstBeat || 0;
  const alignedStart =
    firstBeat + Math.max(0, Math.round((rawStart - firstBeat) / phraseStep)) * phraseStep;

  const nextCueBase = Math.max(nextAnalysis?.fadeInEnd || 0, nextAnalysis?.firstBeat || 0);
  const nextBeatStep = 60 / nextBpm;
  const nextCue =
    (nextAnalysis?.firstBeat || 0) +
    Math.max(
      0,
      Math.round((nextCueBase - (nextAnalysis?.firstBeat || 0)) / (nextBeatStep * 4))
    ) *
      (nextBeatStep * 4);

  return {
    fadeDuration: clamp(crossfadeSeconds, 4, 16),
    currentTriggerTime: clamp(
      alignedStart,
      0,
      Math.max(0, (currentAnalysis?.duration || 0) - 2)
    ),
    nextCueInTime: clamp(nextCue, 0, Math.max(0, (nextAnalysis?.duration || 0) * 0.35)),
    playbackRate,
    bpmRatio: rawRatio,
  };
}

export function crossfadeCurve(progress: number): {
  outgoing: number;
  incoming: number;
} {
  const x = clamp(progress, 0, 1);
  return {
    outgoing: Math.cos(x * Math.PI * 0.5),
    incoming: Math.sin(x * Math.PI * 0.5),
  };
}
