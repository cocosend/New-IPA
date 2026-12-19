/**
 * ARTSS DJ CREATOR — Smart Phrase-Lock & Vocal-Aware Anti-Clash Cue Planner V2 (Zero DOM)
 *
 * Computes deterministic Bar-1 phrase-locked Mix-Out and Mix-In points:
 * - Reads Step 5 `vocalMidDensity` (300Hz–3.5kHz ratio + spectral flatness) directly.
 * - Mix-Out placed on Bar 1 phrase boundaries at Outro / last Drop exit; Mix-In on clean Intro / groove.
 * - Vocal-Aware Phrase Shifting: when high vocal/mid density overlaps on the nominal window,
 *   evaluates ±4 and ±8 bar shifts within safe runway to find a clean non-clashing phrase.
 * - Exposes per-bar dynamic vocal mid-pocket sculpting map (`vocalPocketDb`) when vocal overlap
 *   remains unavoidable, cutting competing outgoing Mid by 3–6 dB strictly on clashing bars.
 */

import type { StructureSegment, TransitionBars } from '../types';
import type { UnifiedTrackAnalysis } from '../audio/dsp/trackAnalysisCore';

export interface SingleTrackCuePlan {
  readonly mixInBar: number;
  readonly mixInSec: number;
  readonly mixOutBar: number;
  readonly mixOutSec: number;
}

export interface PairPhraseCuePlan {
  readonly mixOutBar: number;
  readonly mixOutSec: number;
  readonly mixInBar: number;
  readonly mixInSec: number;
  readonly bassSwapBar: number;
  readonly vocalClashAvoided: boolean;
  readonly dropClashAvoided: boolean;
  readonly avgDualVocalOverlap: number;
  readonly dualDropOverlapBars: number;
  /** Signed bar shift applied to nominal Mix-Out to avoid vocal clash (e.g. -8, -4, 0, +4, +8) */
  readonly vocalOutShiftBars?: number;
  /** Signed bar shift applied to nominal Mix-In to avoid vocal clash (e.g. -8, -4, 0, +4, +8) */
  readonly vocalInShiftBars?: number;
  /** Count of bars inside the chosen overlap window with competing vocals/leads */
  readonly vocalClashBars?: number;
}

const clamp = (v: number, min: number, max: number): number =>
  v < min ? min : v > max ? max : v;

function safeFinite(v: number | undefined, fallback: number): number {
  return typeof v === 'number' && Number.isFinite(v) ? v : fallback;
}

function safeBarSec(analysis: UnifiedTrackAnalysis): number {
  const fromField = safeFinite(analysis.barDurationSec, 0);
  if (fromField >= 0.8 && fromField <= 6.0) return fromField;
  const bpm = clamp(safeFinite(analysis.bpm, 124), 50, 240);
  return (60 / bpm) * 4;
}

function barToSec(bar: number, firstDownbeatSec: number, barSec: number, durationSec: number): number {
  const safeDown = Math.max(0, safeFinite(firstDownbeatSec, 0));
  const safeDur = Math.max(0, safeFinite(durationSec, 0));
  const safeBar = Math.max(0, safeFinite(bar, 0));
  const safeStep = Math.max(0.5, safeFinite(barSec, 2));
  const maxEnd = safeDur > 1 ? safeDur - 0.5 : safeDur;
  return Number(clamp(safeDown + safeBar * safeStep, 0, maxEnd).toFixed(3));
}

function snapBarToPhrase(bar: number, phraseLen: 4 | 8 | 16, minBar: number, maxBar: number): number {
  const safeBar = safeFinite(bar, minBar);
  const snapped = Math.round(safeBar / phraseLen) * phraseLen;
  return clamp(snapped, minBar, Math.max(minBar, maxBar));
}

function getSectionAtBar(segments: readonly StructureSegment[], bar: number): StructureSegment | null {
  for (let i = 0; i < segments.length; i++) {
    const s = segments[i];
    if (bar >= s.startBar && bar < s.endBar) return s;
  }
  return segments.length > 0 ? segments[segments.length - 1] : null;
}

/**
 * Prefers Step 5's `vocalMidDensity` curve, falling back seamlessly to `barVocal`.
 */
export function resolveVocalDensityCurve(analysis: UnifiedTrackAnalysis | null): Float32Array | null {
  if (!analysis) return null;
  if (analysis.vocalMidDensity && analysis.vocalMidDensity.length > 0) {
    return analysis.vocalMidDensity;
  }
  if (analysis.barVocal && analysis.barVocal.length > 0) {
    return analysis.barVocal;
  }
  return null;
}

function sampleCurve(curve: Float32Array | null, bar: number, fallback = 0.3): number {
  if (!curve || curve.length === 0) return fallback;
  const idx = clamp(Math.floor(safeFinite(bar, 0)), 0, curve.length - 1);
  const v = curve[idx];
  return Number.isFinite(v) ? clamp(v, 0, 1) : fallback;
}

function averageWindow(arr: Float32Array | null, startBar: number, len: number): number {
  if (!arr || arr.length === 0 || len <= 0) return 0.3;
  let sum = 0;
  let count = 0;
  const end = Math.min(arr.length, startBar + len);
  for (let i = Math.max(0, startBar); i < end; i++) {
    const v = arr[i];
    if (Number.isFinite(v)) {
      sum += clamp(v, 0, 1);
      count++;
    }
  }
  return count > 0 ? sum / count : 0.3;
}

/**
 * Computes per-bar dynamic Mid-pocket attenuation (in dB, 0 or -3.0..-6.0 dB) for the outgoing deck
 * strictly on bars where incoming vocal/lead (`vocalMidDensity`) collides with outgoing mid/vocal.
 */
export function computeDynamicVocalPocketCurve(
  srcAnalysis: UnifiedTrackAnalysis | null,
  tgtAnalysis: UnifiedTrackAnalysis | null,
  mixOutBar: number,
  mixInBar: number,
  transitionBars: TransitionBars,
  fallbackSrcVocal = 0.3,
  fallbackTgtVocal = 0.3
): {
  readonly perBarPocketDb: readonly number[];
  readonly active: boolean;
  readonly maxCutDb: number;
  readonly clashBars: number;
} {
  const srcCurve = resolveVocalDensityCurve(srcAnalysis);
  const tgtCurve = resolveVocalDensityCurve(tgtAnalysis);
  const out: number[] = new Array<number>(transitionBars).fill(0);

  let maxCutDb = 0;
  let clashBars = 0;

  for (let k = 0; k < transitionBars; k++) {
    const sv = sampleCurve(srcCurve, mixOutBar + k, clamp(safeFinite(fallbackSrcVocal, 0.3), 0, 1));
    const tv = sampleCurve(tgtCurve, mixInBar + k, clamp(safeFinite(fallbackTgtVocal, 0.3), 0, 1));

    // Engage surgical 3–6 dB Mid-pocket on outgoing deck strictly when incoming vocal/lead
    // is active (tv >= 0.50) AND outgoing track also occupies dense vocal/mid territory (sv >= 0.44).
    if (tv >= 0.5 && sv >= 0.44) {
      const jointDensity = Math.min(sv, tv) * 0.65 + (sv * tv) * 0.35;
      const intensity = clamp((jointDensity - 0.38) / 0.38, 0, 1);
      const cutDb = Number((-(3.0 + 3.0 * intensity)).toFixed(2)); // strictly in [-6.0, -3.0] dB
      out[k] = cutDb;
      clashBars++;
      if (Math.abs(cutDb) > maxCutDb) {
        maxCutDb = Math.abs(cutDb);
      }
    }
  }

  return {
    perBarPocketDb: out,
    active: clashBars > 0,
    maxCutDb: Number(maxCutDb.toFixed(2)),
    clashBars,
  };
}

/**
 * Computes standalone phrase-locked Bar-1 Mix-In and Mix-Out cues when a single track loads.
 */
export function computeSingleTrackPhraseCues(
  analysis: UnifiedTrackAnalysis,
  defaultBlendBars: TransitionBars = 16
): SingleTrackCuePlan {
  const barSec = safeBarSec(analysis);
  const dur = Math.max(0, safeFinite(analysis.durationSec, 0));
  const downbeat = clamp(safeFinite(analysis.firstDownbeatSec, 0), 0, Math.max(0, dur - 0.25));
  const totalBars = Math.max(4, Math.floor(Math.max(0, dur - downbeat) / barSec));
  const segs = analysis.structureSegments ?? [];
  const vocalCurve = resolveVocalDensityCurve(analysis);

  // 1. Mix-In: Bar 1 on clean Intro / groove so incoming Drop hits after ~16 bars (or 8 for short tracks)
  const firstDrop = segs.find((s) => s.type === 'drop');
  let mixInBar = 0;
  if (firstDrop) {
    const targetLeadBars = totalBars >= 64 ? 16 : 8;
    const rawIn = Math.max(0, firstDrop.startBar - targetLeadBars);
    mixInBar = snapBarToPhrase(rawIn, 8, 0, Math.max(0, firstDrop.startBar));
    // Prefer lower-vocal intro bar if available within -4 / -8 bars
    if (vocalCurve && vocalCurve.length > mixInBar + 4) {
      const vocHere = averageWindow(vocalCurve, mixInBar, 8);
      if (mixInBar >= 8) {
        const voc8 = averageWindow(vocalCurve, mixInBar - 8, 8);
        if (vocHere > 0.56 && voc8 < vocHere - 0.14) {
          mixInBar -= 8;
        }
      } else if (mixInBar >= 4) {
        const voc4 = averageWindow(vocalCurve, mixInBar - 4, 4);
        if (vocHere > 0.56 && voc4 < vocHere - 0.14) {
          mixInBar -= 4;
        }
      }
    }
  }

  // 2. Mix-Out: Start of Outro or end of last Drop strictly on 8/16-bar phrase boundary
  const outroSeg = segs.find((s) => s.type === 'outro');
  let lastDrop: StructureSegment | null = null;
  for (let i = segs.length - 1; i >= 0; i--) {
    if (segs[i].type === 'drop') {
      lastDrop = segs[i];
      break;
    }
  }

  const minOutBar = Math.min(totalBars - 4, Math.max(8, Math.floor(totalBars * 0.52)));
  const maxOutBar = Math.max(minOutBar, totalBars - Math.min(defaultBlendBars, Math.max(4, totalBars - 4)));

  let rawOutBar = Math.floor(totalBars * 0.76);
  if (outroSeg && outroSeg.startBar >= minOutBar) {
    rawOutBar = outroSeg.startBar;
  } else if (lastDrop && lastDrop.endBar >= minOutBar) {
    rawOutBar = Math.max(minOutBar, lastDrop.endBar - 8);
  } else if (analysis.fadeOutStartSec > analysis.firstDownbeatSec) {
    rawOutBar = Math.round((analysis.fadeOutStartSec - analysis.firstDownbeatSec) / barSec);
  }

  const phraseStep: 8 | 16 = totalBars >= 64 ? 16 : 8;
  let mixOutBar = snapBarToPhrase(rawOutBar, phraseStep, minOutBar, maxOutBar);
  if (mixOutBar > maxOutBar) {
    mixOutBar = snapBarToPhrase(maxOutBar, 8, minOutBar, maxOutBar);
  }

  return {
    mixInBar,
    mixInSec: barToSec(mixInBar, analysis.firstDownbeatSec, barSec, analysis.durationSec),
    mixOutBar,
    mixOutSec: barToSec(mixOutBar, analysis.firstDownbeatSec, barSec, analysis.durationSec),
  };
}

/**
 * Joint Pair Planner V2:
 * Optimizes (Mix-Out Bar on Source A, Mix-In Bar on Target B) strictly on Bar-1 phrase boundaries,
 * explicitly testing ±4 and ±8 bar phrase shifts within safe runway to eliminate vocal/mid collisions
 * using Step 5 `vocalMidDensity`, while aligning Target B's Drop cleanly with Source A's exit.
 */
export function planPairPhraseCues(
  src: UnifiedTrackAnalysis,
  tgt: UnifiedTrackAnalysis,
  transitionBars: TransitionBars,
  srcCurrentSec?: number
): PairPhraseCuePlan {
  const srcBarSec = safeBarSec(src);
  const tgtBarSec = safeBarSec(tgt);

  const srcDur = Math.max(0, safeFinite(src.durationSec, 0));
  const tgtDur = Math.max(0, safeFinite(tgt.durationSec, 0));
  const srcDown = clamp(safeFinite(src.firstDownbeatSec, 0), 0, Math.max(0, srcDur - 0.25));
  const tgtDown = clamp(safeFinite(tgt.firstDownbeatSec, 0), 0, Math.max(0, tgtDur - 0.25));

  const srcTotalBars = Math.max(4, Math.floor(Math.max(0, srcDur - srcDown) / srcBarSec));
  const tgtTotalBars = Math.max(4, Math.floor(Math.max(0, tgtDur - tgtDown) / tgtBarSec));

  const singleSrc = computeSingleTrackPhraseCues(src, transitionBars);
  const singleTgt = computeSingleTrackPhraseCues(tgt, transitionBars);

  const srcVocalCurve = resolveVocalDensityCurve(src);
  const tgtVocalCurve = resolveVocalDensityCurve(tgt);

  // Build candidate Bar-1 Mix-Out bars for Source A (including ±4 and ±8 bar vocal-avoidance shifts)
  const curSrcBar =
    srcCurrentSec !== undefined && Number.isFinite(srcCurrentSec)
      ? Math.max(0, Math.ceil((srcCurrentSec - srcDown) / srcBarSec))
      : 0;
  const minSrcOut = Math.min(
    Math.max(0, srcTotalBars - 4),
    Math.max(curSrcBar, Math.floor(srcTotalBars * 0.48))
  );
  const maxSrcOut = Math.max(minSrcOut, srcTotalBars - Math.min(transitionBars, Math.max(4, srcTotalBars - 4)));

  const srcCandidates: number[] = [];
  const pushUnique = (list: number[], bar: number, lo: number, hi: number): void => {
    const b = clamp(bar, lo, hi);
    if (!list.includes(b)) list.push(b);
  };

  const nominalOutBar = clamp(singleSrc.mixOutBar, minSrcOut, maxSrcOut);
  pushUnique(srcCandidates, nominalOutBar, minSrcOut, maxSrcOut);
  // Explicit ±4 and ±8 bar phrase-shift candidates around nominal Mix-Out
  for (const shift of [-8, -4, 4, 8] as const) {
    const shifted = nominalOutBar + shift;
    if (shifted >= minSrcOut && shifted <= maxSrcOut && shifted % 4 === 0) {
      pushUnique(srcCandidates, shifted, minSrcOut, maxSrcOut);
    }
  }

  const srcOutro = src.structureSegments.find((s) => s.type === 'outro');
  if (srcOutro) {
    const outroSnap = snapBarToPhrase(srcOutro.startBar, 4, minSrcOut, maxSrcOut);
    pushUnique(srcCandidates, outroSnap, minSrcOut, maxSrcOut);
    for (const shift of [-8, -4, 4, 8] as const) {
      const s = outroSnap + shift;
      if (s >= minSrcOut && s <= maxSrcOut && s % 4 === 0) {
        pushUnique(srcCandidates, s, minSrcOut, maxSrcOut);
      }
    }
  }
  for (let b = Math.ceil(minSrcOut / 8) * 8; b <= maxSrcOut; b += 8) {
    pushUnique(srcCandidates, b, minSrcOut, maxSrcOut);
  }
  if (srcCandidates.length === 0) srcCandidates.push(minSrcOut);

  // Build candidate Bar-1 Mix-In bars for Target B (including ±4 and ±8 bar vocal-avoidance shifts)
  const tgtFirstDrop = tgt.structureSegments.find((s) => s.type === 'drop');
  const maxTgtIn = Math.max(
    0,
    Math.min(
      Math.max(0, tgtTotalBars - transitionBars - 4),
      tgtFirstDrop ? Math.max(0, tgtFirstDrop.startBar) : Math.floor(tgtTotalBars * 0.45)
    )
  );

  const tgtCandidates: number[] = [];
  const nominalInBar = clamp(singleTgt.mixInBar, 0, maxTgtIn);
  pushUnique(tgtCandidates, 0, 0, maxTgtIn);
  pushUnique(tgtCandidates, nominalInBar, 0, maxTgtIn);
  for (const shift of [-8, -4, 4, 8] as const) {
    const shifted = nominalInBar + shift;
    if (shifted >= 0 && shifted <= maxTgtIn && shifted % 4 === 0) {
      pushUnique(tgtCandidates, shifted, 0, maxTgtIn);
    }
  }
  if (tgtFirstDrop) {
    const exitAligned = snapBarToPhrase(tgtFirstDrop.startBar - transitionBars, 4, 0, maxTgtIn);
    const midAligned = snapBarToPhrase(tgtFirstDrop.startBar - Math.floor(transitionBars / 2), 4, 0, maxTgtIn);
    pushUnique(tgtCandidates, exitAligned, 0, maxTgtIn);
    pushUnique(tgtCandidates, midAligned, 0, maxTgtIn);
    for (const shift of [-8, -4, 4, 8] as const) {
      if (exitAligned + shift >= 0 && exitAligned + shift <= maxTgtIn) {
        pushUnique(tgtCandidates, exitAligned + shift, 0, maxTgtIn);
      }
      if (midAligned + shift >= 0 && midAligned + shift <= maxTgtIn) {
        pushUnique(tgtCandidates, midAligned + shift, 0, maxTgtIn);
      }
    }
  }
  for (let b = 0; b <= maxTgtIn; b += 8) {
    pushUnique(tgtCandidates, b, 0, maxTgtIn);
  }

  // Deterministic sorted candidate order ensures identical tie-breaking across every run
  srcCandidates.sort((a, b) => a - b);
  tgtCandidates.sort((a, b) => a - b);

  // Measure nominal pair clash first so we know if shifting resolved a real vocal collision
  let nominalHeavyVocalBars = 0;
  for (let k = 0; k < transitionBars; k++) {
    const sv = sampleCurve(srcVocalCurve, nominalOutBar + k, src.vocalPresence);
    const tv = sampleCurve(tgtVocalCurve, nominalInBar + k, tgt.vocalPresence);
    if (sv >= 0.44 && tv >= 0.5) nominalHeavyVocalBars++;
  }

  let bestOutBar = srcCandidates[0];
  let bestInBar = tgtCandidates[0];
  let bestScore = Number.NEGATIVE_INFINITY;
  let bestDualVocal = 0;
  let bestDualDrop = 0;
  let bestClashBars = 0;

  let sawAnyVocalClash = nominalHeavyVocalBars > 0;
  let sawAnyDropClash = false;

  for (let i = 0; i < srcCandidates.length; i++) {
    const outBar = srcCandidates[i];
    for (let j = 0; j < tgtCandidates.length; j++) {
      const inBar = tgtCandidates[j];
      let dualVocalSum = 0;
      let heavyDualVocalBars = 0;
      let dualDropBars = 0;
      let tgtIntroBars = 0;
      let srcOutroBars = 0;

      for (let k = 0; k < transitionBars; k++) {
        const sb = outBar + k;
        const tb = inBar + k;
        const sv = sampleCurve(srcVocalCurve, sb, src.vocalPresence);
        const tv = sampleCurve(tgtVocalCurve, tb, tgt.vocalPresence);
        const vocalProduct = sv * tv;
        dualVocalSum += vocalProduct;
        if (sv >= 0.44 && tv >= 0.5) heavyDualVocalBars++;

        const sSeg = getSectionAtBar(src.structureSegments, sb);
        const tSeg = getSectionAtBar(tgt.structureSegments, tb);
        if (sSeg?.type === 'drop' && tSeg?.type === 'drop') {
          dualDropBars++;
        }
        if (tSeg?.type === 'intro' || tSeg?.type === 'build') {
          tgtIntroBars++;
        }
        if (sSeg?.type === 'outro' || sSeg?.type === 'breakdown') {
          srcOutroBars++;
        }
      }

      if (heavyDualVocalBars > 0) sawAnyVocalClash = true;
      if (dualDropBars > 0) sawAnyDropClash = true;

      const avgDualVocal = dualVocalSum / Math.max(1, transitionBars);
      const phraseBonus =
        (outBar % 16 === 0 ? 1.8 : outBar % 8 === 0 ? 1.15 : outBar % 4 === 0 ? 0.65 : 0) +
        (inBar % 16 === 0 ? 1.6 : inBar % 8 === 0 ? 1.05 : inBar % 4 === 0 ? 0.6 : 0);

      // Strong reward if incoming Drop aligns cleanly with outgoing exit or bass swap boundary
      let dropLockBonus = 0;
      if (tgtFirstDrop) {
        const distToExit = Math.abs(inBar + transitionBars - tgtFirstDrop.startBar);
        const distToMid = Math.abs(inBar + Math.floor(transitionBars / 2) - tgtFirstDrop.startBar);
        if (distToExit <= 2) dropLockBonus = 4.8;
        else if (distToExit <= 4) dropLockBonus = 3.0;
        else if (distToMid <= 2) dropLockBonus = 3.2;
      }

      // Clean structure bonuses + strong vocal-clash penalty so ±4/±8 bar clean shifts win decisively
      const structureScore =
        (tgtIntroBars / transitionBars) * 2.8 +
        (srcOutroBars / transitionBars) * 2.6;
      const vocalPenalty = avgDualVocal * 12.0 + heavyDualVocalBars * 3.1;
      const dropPenalty = dualDropBars * 2.8;

      // Mild preference for not mixing out absurdly early (<60% of track)
      const earlyOutPenalty = outBar < srcTotalBars * 0.6 ? 2.2 : 0;

      const totalScore =
        phraseBonus + dropLockBonus + structureScore - vocalPenalty - dropPenalty - earlyOutPenalty;

      if (totalScore > bestScore + 1e-9) {
        bestScore = totalScore;
        bestOutBar = outBar;
        bestInBar = inBar;
        bestDualVocal = avgDualVocal;
        bestDualDrop = dualDropBars;
        bestClashBars = heavyDualVocalBars;
      }
    }
  }

  const bassSwapBar = Math.max(4, Math.floor(transitionBars / 2));

  return {
    mixOutBar: bestOutBar,
    mixOutSec: barToSec(bestOutBar, src.firstDownbeatSec, srcBarSec, src.durationSec),
    mixInBar: bestInBar,
    mixInSec: barToSec(bestInBar, tgt.firstDownbeatSec, tgtBarSec, tgt.durationSec),
    bassSwapBar,
    vocalClashAvoided:
      sawAnyVocalClash && (bestClashBars < nominalHeavyVocalBars || bestDualVocal < 0.28),
    dropClashAvoided: sawAnyDropClash && bestDualDrop <= 1,
    avgDualVocalOverlap: Number(bestDualVocal.toFixed(3)),
    dualDropOverlapBars: bestDualDrop,
    vocalOutShiftBars: bestOutBar - nominalOutBar,
    vocalInShiftBars: bestInBar - nominalInBar,
    vocalClashBars: bestClashBars,
  };
}
