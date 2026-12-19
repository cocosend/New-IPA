/**
 * ARTSS DJ CREATOR — Safety Phrase Loop Planner & Click-Free Loop Seam Builder (Zero DOM)
 *
 * Prevents an outgoing track with a short or abrupt outro from falling into silence before
 * a 8/16/32-bar transition finishes:
 * 1. `planSafetyPhraseLoop`: deterministically detects bar shortfall and locates the cleanest
 *    4-bar (16-beat) instrumental Bar-1 phrase window (lowest `vocalMidDensity`, non-silent energy).
 * 2. `buildCrossfadedLoopBuffer`: builds a click-free loopable PCM slice using a raised-cosine
 *    equal-power overlap-add crossfade at the wrap seam so looping produces zero clicks/pops.
 */

import type { UnifiedTrackAnalysis } from '../audio/dsp/trackAnalysisCore';
import type { TransitionBars } from '../types';

export interface SafetyLoopTrackInput {
  readonly analysis: UnifiedTrackAnalysis | null;
  readonly bpm: number;
  readonly originalBpm: number;
  readonly durationSec: number;
  readonly currentTimeSec: number;
  readonly isPlaying: boolean;
  readonly beatGridOffsetSec: number;
  readonly vocalPresence: number;
}

export interface SafetyLoopPlan {
  readonly required: boolean;
  readonly shortfallBars: number;
  readonly loopBars: 4 | 2;
  readonly loopBeats: 16 | 8;
  readonly loopStartBar: number;
  readonly loopStartSec: number;
  readonly loopEndSec: number;
  readonly crossfadeMs: number;
  readonly avgVocalDensity: number;
  readonly reason: string;
}

export interface CrossfadedLoopPcm {
  readonly channels: readonly Float32Array[];
  readonly sampleRate: number;
  readonly durationSec: number;
  readonly crossfadeSamples: number;
}

const DEFAULT_SEAM_CROSSFADE_MS = 18;

const clamp = (v: number, min: number, max: number): number =>
  v < min ? min : v > max ? max : v;

function safeFinite(v: number | undefined, fallback: number): number {
  return typeof v === 'number' && Number.isFinite(v) ? v : fallback;
}

function resolveBarSec(track: SafetyLoopTrackInput): number {
  const fromAnalysis = safeFinite(track.analysis?.barDurationSec, 0);
  if (fromAnalysis >= 0.8 && fromAnalysis <= 6.0) return fromAnalysis;
  const bpm = clamp(safeFinite(track.originalBpm || track.bpm, 124), 50, 240);
  return (60 / bpm) * 4;
}

function getVocalCurve(analysis: UnifiedTrackAnalysis | null): Float32Array | null {
  if (!analysis) return null;
  if (analysis.vocalMidDensity && analysis.vocalMidDensity.length > 0) {
    return analysis.vocalMidDensity;
  }
  if (analysis.barVocal && analysis.barVocal.length > 0) {
    return analysis.barVocal;
  }
  return null;
}

function sampleCurveAt(curve: Float32Array | null, bar: number, fallback: number): number {
  if (!curve || curve.length === 0) return fallback;
  const idx = clamp(Math.floor(bar), 0, curve.length - 1);
  const v = curve[idx];
  return Number.isFinite(v) ? clamp(v, 0, 1) : fallback;
}

/**
 * Resolves the hard audible end time (before trailing dead silence / abrupt cut).
 */
export function resolveHardAudibleEndSec(track: SafetyLoopTrackInput, barSec: number): number {
  const dur = Math.max(0, safeFinite(track.durationSec, 0));
  if (dur <= 0) return 0;

  const hardMargin = Math.min(0.35, dur * 0.05);
  let usableEnd = Math.max(0, dur - hardMargin);

  // If analysis detected a fade-out into silence well before file end, guard against dead tail
  const fadeOut = safeFinite(track.analysis?.fadeOutStartSec, 0);
  const barEnergy = track.analysis?.barEnergy;
  const downbeat = clamp(safeFinite(track.beatGridOffsetSec, 0), 0, Math.max(0, dur - 0.25));

  if (barEnergy && barEnergy.length > 0) {
    // Walk backward from the last bar to find the last non-silent audible bar (>= 0.08 energy)
    let lastAudibleBar = barEnergy.length - 1;
    while (lastAudibleBar > 0 && (barEnergy[lastAudibleBar] ?? 0) < 0.08) {
      lastAudibleBar--;
    }
    const energyEndSec = downbeat + (lastAudibleBar + 1) * barSec;
    if (energyEndSec > barSec * 2 && energyEndSec < usableEnd) {
      usableEnd = Math.max(fadeOut > 0 ? fadeOut + barSec : 0, energyEndSec);
    }
  } else if (fadeOut > barSec * 2 && fadeOut < usableEnd) {
    // Allow at most 2 bars past fadeOutStartSec when no barEnergy profile exists
    usableEnd = Math.min(usableEnd, fadeOut + barSec * 2);
  }

  return clamp(usableEnd, 0, Math.max(0, dur - hardMargin));
}

/**
 * Pure deterministic Safety Phrase Loop planner.
 * Checks whether the outgoing track has enough audible bars from `mixOutSec` (or live playhead)
 * to complete `transitionBars`. If short (e.g. missing 4 or 8 bars on a short/abrupt outro),
 * picks the cleanest 4-bar (16-beat) Bar-1 instrumental phrase window to loop seamlessly.
 */
export function planSafetyPhraseLoop(
  outgoing: SafetyLoopTrackInput,
  mixOutBar: number,
  mixOutSec: number,
  transitionBars: TransitionBars
): SafetyLoopPlan {
  const barSec = resolveBarSec(outgoing);
  const dur = Math.max(0, safeFinite(outgoing.durationSec, 0));
  const downbeat = clamp(safeFinite(outgoing.beatGridOffsetSec, 0), 0, Math.max(0, dur - 0.25));
  const usableEndSec = resolveHardAudibleEndSec(outgoing, barSec);
  const totalAudibleBars = Math.max(0, Math.floor(Math.max(0, usableEndSec - downbeat) / barSec));

  const anchorStartSec = outgoing.isPlaying
    ? Math.max(safeFinite(outgoing.currentTimeSec, 0), safeFinite(mixOutSec, 0))
    : safeFinite(mixOutSec, 0);

  const requiredEndSec = anchorStartSec + transitionBars * barSec;
  // Require a 0.5-bar safety buffer before audible silence so fade-outs never starve
  const shortfallSec = requiredEndSec - (usableEndSec - barSec * 0.5);
  const shortfallBars = shortfallSec > 0 ? shortfallSec / barSec : 0;

  if (dur < barSec * 2.5 || shortfallBars <= 0.25) {
    return {
      required: false,
      shortfallBars: 0,
      loopBars: 4,
      loopBeats: 16,
      loopStartBar: Math.max(0, mixOutBar),
      loopStartSec: Number(clamp(mixOutSec, 0, Math.max(0, dur - 0.1)).toFixed(3)),
      loopEndSec: Number(clamp(mixOutSec + 4 * barSec, 0, dur).toFixed(3)),
      crossfadeMs: DEFAULT_SEAM_CROSSFADE_MS,
      avgVocalDensity: clamp(safeFinite(outgoing.vocalPresence, 0.3), 0, 1),
      reason: 'Sufficient outro runway',
    };
  }

  // Prefer a 4-bar (16-beat) phrase loop; drop to 2-bar (8-beat) only on ultra-short tracks (< 6 audible bars)
  const loopBars: 4 | 2 = totalAudibleBars >= 6 ? 4 : 2;
  const loopBeats: 16 | 8 = loopBars === 4 ? 16 : 8;

  const vocalCurve = getVocalCurve(outgoing.analysis);
  const energyCurve = outgoing.analysis?.barEnergy ?? null;
  const fallbackVocal = clamp(safeFinite(outgoing.vocalPresence, 0.3), 0, 1);

  // Search window: Bar-1 phrase-aligned candidates inside the latter portion of the outgoing track
  // that fit completely before usableEndSec (with at least 0.12s room for crossfade lookahead).
  const maxStartBar = Math.max(
    0,
    Math.floor((usableEndSec - 0.12 - downbeat) / barSec) - loopBars
  );
  const playheadBar = outgoing.isPlaying
    ? Math.max(0, Math.floor((safeFinite(outgoing.currentTimeSec, 0) - downbeat) / barSec))
    : Math.max(0, mixOutBar);

  // Allow starting from mixOutBar (or slightly earlier if live playhead is already near the end)
  const minSearchBar = clamp(
    Math.min(playheadBar, Math.max(0, maxStartBar - 12)),
    0,
    maxStartBar
  );

  // Build deterministic Bar-1 phrase candidates (multiples of 4 bars first, then 2 bars if needed)
  const candidates: number[] = [];
  const pushUnique = (b: number): void => {
    const c = clamp(Math.floor(b), 0, maxStartBar);
    if (!candidates.includes(c)) candidates.push(c);
  };

  for (let b = Math.floor(minSearchBar / 4) * 4; b <= maxStartBar; b += 4) {
    if (b >= minSearchBar) pushUnique(b);
  }
  // Always include the latest possible 4-bar-snapped and exact end-aligned windows
  pushUnique(Math.floor(maxStartBar / 4) * 4);
  pushUnique(maxStartBar);

  // If outgoing track has an explicit outro/breakdown segment, include its clean Bar-1 entries
  const segs = outgoing.analysis?.structureSegments ?? [];
  for (let i = 0; i < segs.length; i++) {
    const s = segs[i];
    if (s.type === 'outro' || s.type === 'breakdown') {
      if (s.startBar >= minSearchBar && s.startBar <= maxStartBar) {
        pushUnique(s.startBar);
      }
    }
  }

  let bestBar = candidates[0] ?? 0;
  let bestScore = Number.NEGATIVE_INFINITY;
  let bestVocal = fallbackVocal;

  for (let i = 0; i < candidates.length; i++) {
    const startBar = candidates[i];
    let vocalSum = 0;
    let energySum = 0;
    let minBarEnergy = 1;

    for (let k = 0; k < loopBars; k++) {
      const b = startBar + k;
      const v = sampleCurveAt(vocalCurve, b, fallbackVocal);
      const e = sampleCurveAt(energyCurve, b, 0.55);
      vocalSum += v;
      energySum += e;
      if (e < minBarEnergy) minBarEnergy = e;
    }

    const avgVocal = vocalSum / loopBars;
    const avgEnergy = energySum / loopBars;

    // 1. Strongly reward clean instrumental groove (lowest vocalMidDensity)
    const instrumentalScore = (1 - avgVocal) * 7.5;
    // 2. Penalize silent/fading bars inside the loop (never loop dead air)
    const energyPenalty = minBarEnergy < 0.14 ? 9.0 : avgEnergy < 0.22 ? 4.5 : 0;
    // 3. Phrase alignment bonus (4-bar / 8-bar Bar-1 boundaries)
    const phraseBonus = startBar % 8 === 0 ? 1.6 : startBar % 4 === 0 ? 1.0 : 0;
    // 4. Prefer staying at or after mixOutBar & close to end of audible phrase so track runs naturally
    const beforeMixOutPenalty = startBar < playheadBar ? 3.2 : 0;
    const recencyBonus = maxStartBar > 0 ? (startBar / maxStartBar) * 1.4 : 0;

    const score = instrumentalScore + phraseBonus + recencyBonus - energyPenalty - beforeMixOutPenalty;
    if (score > bestScore) {
      bestScore = score;
      bestBar = startBar;
      bestVocal = avgVocal;
    }
  }

  const loopStartSec = clamp(downbeat + bestBar * barSec, 0, Math.max(0, dur - loopBars * barSec - 0.02));
  const loopEndSec = clamp(loopStartSec + loopBars * barSec, loopStartSec + 0.5, dur);

  return {
    required: true,
    shortfallBars: Number(shortfallBars.toFixed(2)),
    loopBars,
    loopBeats,
    loopStartBar: bestBar,
    loopStartSec: Number(loopStartSec.toFixed(3)),
    loopEndSec: Number(loopEndSec.toFixed(3)),
    crossfadeMs: DEFAULT_SEAM_CROSSFADE_MS,
    avgVocalDensity: Number(bestVocal.toFixed(3)),
    reason: `Short outro (-${Math.ceil(shortfallBars)}B) · ${loopBars}B instrumental safety loop @ Bar ${bestBar + 1}`,
  };
}

/**
 * Builds a click-free loopable PCM slice from `[loopStartSec, loopEndSec)` using an equal-power
 * raised-cosine overlap-add crossfade across the loop wrap boundary.
 *
 * How it eliminates seam clicks cleanly:
 * - Reads `xfadeSamples` right before `loopStartSec` (or right after `loopEndSec` if available)
 *   and crossfades the tail of the loop smoothly into the pre-entry continuity signal so sample
 *   `loopLen - 1` transitions into sample `0` with continuous amplitude & zero step click.
 */
export function buildCrossfadedLoopBuffer(
  sourceChannels: readonly Float32Array[],
  sampleRate: number,
  loopStartSec: number,
  loopEndSec: number,
  crossfadeMs = DEFAULT_SEAM_CROSSFADE_MS
): CrossfadedLoopPcm {
  const sr = Math.max(8000, Math.round(safeFinite(sampleRate, 44100)));
  const chCount = Math.max(1, sourceChannels.length);
  const srcLen = sourceChannels[0]?.length ?? 0;
  if (srcLen < 64) {
    return {
      channels: Array.from({ length: chCount }, () => new Float32Array(0)),
      sampleRate: sr,
      durationSec: 0,
      crossfadeSamples: 0,
    };
  }

  const startIdx = clamp(Math.round(loopStartSec * sr), 0, Math.max(0, srcLen - 32));
  const rawEndIdx = clamp(Math.round(loopEndSec * sr), startIdx + 32, srcLen);
  const loopLen = rawEndIdx - startIdx;

  // Clamp crossfade window to [8ms, 30ms] and at most 1/8 of the loop length
  const desiredXfade = Math.round((clamp(crossfadeMs, 8, 30) / 1000) * sr);
  const xfade = Math.min(desiredXfade, Math.floor(loopLen / 8));
  const hasPreRoll = startIdx >= xfade;
  const hasPostRoll = rawEndIdx + xfade <= srcLen;

  const outChannels: Float32Array[] = [];
  for (let c = 0; c < chCount; c++) {
    const src = sourceChannels[c] ?? sourceChannels[0];
    const dst = new Float32Array(loopLen);

    // Copy main loop body [startIdx, rawEndIdx)
    for (let i = 0; i < loopLen; i++) {
      const s = src[startIdx + i];
      dst[i] = Number.isFinite(s) ? s : 0;
    }

    if (xfade >= 16) {
      // Equal-power sinusoidal crossfade at the wrap boundary:
      // Tail [loopLen - xfade .. loopLen - 1] smoothly blends into the pre-roll approaching `startIdx`,
      // OR head [0 .. xfade - 1] blends from the post-roll continuing past `rawEndIdx`.
      if (hasPreRoll) {
        const tailBase = loopLen - xfade;
        const preBase = startIdx - xfade;
        for (let k = 0; k < xfade; k++) {
          const u = (k + 0.5) / xfade; // 0..1 across seam
          const wOut = Math.cos(u * Math.PI * 0.5);
          const wIn = Math.sin(u * Math.PI * 0.5);
          const tailSample = dst[tailBase + k];
          const preSample = Number.isFinite(src[preBase + k]) ? src[preBase + k] : 0;
          dst[tailBase + k] = tailSample * wOut + preSample * wIn;
        }
      } else if (hasPostRoll) {
        for (let k = 0; k < xfade; k++) {
          const u = (k + 0.5) / xfade; // 0..1
          const wPost = Math.cos(u * Math.PI * 0.5);
          const wHead = Math.sin(u * Math.PI * 0.5);
          const headSample = dst[k];
          const postSample = Number.isFinite(src[rawEndIdx + k]) ? src[rawEndIdx + k] : 0;
          dst[k] = postSample * wPost + headSample * wHead;
        }
      } else {
        // Fallback when loop spans the entire buffer: symmetric micro-taper at wrap edges
        const edge = Math.min(xfade, 256);
        for (let k = 0; k < edge; k++) {
          const w = 0.5 - 0.5 * Math.cos((Math.PI * (k + 0.5)) / edge);
          dst[k] *= w;
          dst[loopLen - 1 - k] *= w;
        }
      }
    }

    outChannels.push(dst);
  }

  return {
    channels: outChannels,
    sampleRate: sr,
    durationSec: loopLen / sr,
    crossfadeSamples: xfade,
  };
}
