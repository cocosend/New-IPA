/**
 * ARTSS DJ CREATOR — Smart Phrase-Lock & Anti-Clash Cue Planner (Zero DOM)
 *
 * Computes bar-1 phrase-locked Mix-Out and Mix-In points:
 * - Mix-Out placed strictly on an 8/16-bar phrase boundary (Bar 1) at the start
 *   of the Outro or end of the last Drop.
 * - Mix-In placed strictly on Bar 1 on a clean Intro / groove so incoming Drop
 *   aligns with outgoing deck exit (or midpoint drop-swap).
 * - Actively avoids overlapping two dense vocal sections (300Hz–3kHz) or two
 *   simultaneous Drops.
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

function snapBarToPhrase(bar: number, phraseLen: 8 | 16, minBar: number, maxBar: number): number {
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

function sampleCurve(curve: Float32Array, bar: number): number {
  if (!curve || curve.length === 0) return 0.3;
  const idx = clamp(Math.floor(safeFinite(bar, 0)), 0, curve.length - 1);
  const v = curve[idx];
  return Number.isFinite(v) ? clamp(v, 0, 1) : 0.3;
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

  // 1. Mix-In: Bar 1 on clean Intro / groove so incoming Drop hits after ~16 bars (or 8 for short tracks)
  const firstDrop = segs.find((s) => s.type === 'drop');
  let mixInBar = 0;
  if (firstDrop) {
    const targetLeadBars = totalBars >= 64 ? 16 : 8;
    const rawIn = Math.max(0, firstDrop.startBar - targetLeadBars);
    mixInBar = snapBarToPhrase(rawIn, 8, 0, Math.max(0, firstDrop.startBar));
    // Prefer lower-vocal intro bar if available within +/-8 bars
    if (mixInBar >= 8 && analysis.barVocal.length > mixInBar + 8) {
      const vocHere = averageWindow(analysis.barVocal, mixInBar, 8);
      const vocEarlier = averageWindow(analysis.barVocal, mixInBar - 8, 8);
      if (vocHere > 0.58 && vocEarlier < vocHere - 0.14) {
        mixInBar -= 8;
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
    // Begin transition slightly before or right at Outro start on 8/16-bar boundary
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

function averageWindow(arr: Float32Array, startBar: number, len: number): number {
  if (arr.length === 0 || len <= 0) return 0.3;
  let sum = 0;
  let count = 0;
  const end = Math.min(arr.length, startBar + len);
  for (let i = Math.max(0, startBar); i < end; i++) {
    sum += arr[i];
    count++;
  }
  return count > 0 ? sum / count : 0.3;
}

/**
 * Joint Pair Planner: optimizes (Mix-Out Bar on Source A, Mix-In Bar on Target B)
 * on strict 8/16-bar Bar-1 phrase boundaries, aligning Target B's Drop with Source A's exit
 * while actively eliminating dual-vocal and dual-drop collisions!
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

  // Build candidate 8-bar Bar-1 Mix-Out bars for Source A
  const curSrcBar =
    srcCurrentSec !== undefined && Number.isFinite(srcCurrentSec)
      ? Math.max(0, Math.ceil((srcCurrentSec - srcDown) / srcBarSec))
      : 0;
  const minSrcOut = Math.min(
    Math.max(0, srcTotalBars - 4),
    Math.max(curSrcBar, Math.floor(srcTotalBars * 0.5))
  );
  const maxSrcOut = Math.max(minSrcOut, srcTotalBars - Math.min(transitionBars, Math.max(4, srcTotalBars - 4)));

  const srcCandidates: number[] = [];
  const pushUnique = (list: number[], bar: number, lo: number, hi: number): void => {
    const b = clamp(bar, lo, hi);
    if (!list.includes(b)) list.push(b);
  };

  pushUnique(srcCandidates, singleSrc.mixOutBar, minSrcOut, maxSrcOut);
  const srcOutro = src.structureSegments.find((s) => s.type === 'outro');
  if (srcOutro) {
    pushUnique(srcCandidates, snapBarToPhrase(srcOutro.startBar, 8, minSrcOut, maxSrcOut), minSrcOut, maxSrcOut);
    if (srcOutro.startBar >= 8) {
      pushUnique(srcCandidates, snapBarToPhrase(srcOutro.startBar - 8, 8, minSrcOut, maxSrcOut), minSrcOut, maxSrcOut);
    }
  }
  for (let b = Math.ceil(minSrcOut / 8) * 8; b <= maxSrcOut; b += 8) {
    pushUnique(srcCandidates, b, minSrcOut, maxSrcOut);
  }
  if (srcCandidates.length === 0) srcCandidates.push(minSrcOut);

  // Build candidate 8-bar Bar-1 Mix-In bars for Target B (first half of track / before first Drop)
  const tgtFirstDrop = tgt.structureSegments.find((s) => s.type === 'drop');
  const maxTgtIn = Math.min(
    Math.max(0, tgtTotalBars - transitionBars - 4),
    tgtFirstDrop ? Math.max(0, tgtFirstDrop.startBar) : Math.floor(tgtTotalBars * 0.4)
  );

  const tgtCandidates: number[] = [];
  pushUnique(tgtCandidates, 0, 0, Math.max(0, maxTgtIn));
  pushUnique(tgtCandidates, singleTgt.mixInBar, 0, Math.max(0, maxTgtIn));
  if (tgtFirstDrop) {
    // Ideal phrase lock: Drop of B lands right as A finishes exiting (inBar + transitionBars === dropStart)
    pushUnique(tgtCandidates, snapBarToPhrase(tgtFirstDrop.startBar - transitionBars, 8, 0, Math.max(0, maxTgtIn)), 0, Math.max(0, maxTgtIn));
    // Midpoint swap lock: Drop of B lands at Bass Swap midpoint
    pushUnique(tgtCandidates, snapBarToPhrase(tgtFirstDrop.startBar - Math.floor(transitionBars / 2), 8, 0, Math.max(0, maxTgtIn)), 0, Math.max(0, maxTgtIn));
  }
  for (let b = 0; b <= maxTgtIn; b += 8) {
    pushUnique(tgtCandidates, b, 0, Math.max(0, maxTgtIn));
  }

  // Evaluate joint phrase-lock + vocal clash + drop clash cost
  let bestOutBar = srcCandidates[0];
  let bestInBar = tgtCandidates[0];
  let bestScore = Number.NEGATIVE_INFINITY;
  let bestDualVocal = 0;
  let bestDualDrop = 0;

  let sawAnyVocalClash = false;
  let sawAnyDropClash = false;

  for (const outBar of srcCandidates) {
    for (const inBar of tgtCandidates) {
      let dualVocalSum = 0;
      let heavyDualVocalBars = 0;
      let dualDropBars = 0;
      let tgtIntroBars = 0;
      let srcOutroBars = 0;

      for (let k = 0; k < transitionBars; k++) {
        const sb = outBar + k;
        const tb = inBar + k;
        const sv = sampleCurve(src.barVocal, sb);
        const tv = sampleCurve(tgt.barVocal, tb);
        const vocalProduct = sv * tv;
        dualVocalSum += vocalProduct;
        if (sv > 0.56 && tv > 0.56) heavyDualVocalBars++;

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
        (outBar % 16 === 0 ? 1.8 : outBar % 8 === 0 ? 1.0 : 0) +
        (inBar % 16 === 0 ? 1.6 : inBar % 8 === 0 ? 0.9 : 0);

      // Strong reward if incoming Drop aligns cleanly with outgoing exit (inBar + transitionBars)
      let dropLockBonus = 0;
      if (tgtFirstDrop) {
        const distToExit = Math.abs(inBar + transitionBars - tgtFirstDrop.startBar);
        const distToMid = Math.abs(inBar + Math.floor(transitionBars / 2) - tgtFirstDrop.startBar);
        if (distToExit <= 2) dropLockBonus = 5.2;
        else if (distToExit <= 4) dropLockBonus = 3.2;
        else if (distToMid <= 2) dropLockBonus = 2.6;
      }

      // Clean structure bonuses + heavy penalties for vocal/drop clashes
      const structureScore =
        (tgtIntroBars / transitionBars) * 3.0 +
        (srcOutroBars / transitionBars) * 2.8;
      const vocalPenalty = avgDualVocal * 9.5 + heavyDualVocalBars * 2.2;
      const dropPenalty = dualDropBars * 2.6;

      // Mild preference for not mixing out absurdly early (<62% of track)
      const earlyOutPenalty = outBar < srcTotalBars * 0.62 ? 2.5 : 0;

      const totalScore =
        phraseBonus + dropLockBonus + structureScore - vocalPenalty - dropPenalty - earlyOutPenalty;

      if (totalScore > bestScore) {
        bestScore = totalScore;
        bestOutBar = outBar;
        bestInBar = inBar;
        bestDualVocal = avgDualVocal;
        bestDualDrop = dualDropBars;
      }
    }
  }

  // Midpoint Bass-Swap bar strictly snapped to a 4/8-bar phrase boundary (Bar 1)
  const bassSwapBar = Math.max(2, Math.floor(transitionBars / 2));

  return {
    mixOutBar: bestOutBar,
    mixOutSec: barToSec(bestOutBar, src.firstDownbeatSec, srcBarSec, src.durationSec),
    mixInBar: bestInBar,
    mixInSec: barToSec(bestInBar, tgt.firstDownbeatSec, tgtBarSec, tgt.durationSec),
    bassSwapBar,
    vocalClashAvoided: sawAnyVocalClash && bestDualVocal < 0.28,
    dropClashAvoided: sawAnyDropClash && bestDualDrop <= 1,
    avgDualVocalOverlap: Number(bestDualVocal.toFixed(3)),
    dualDropOverlapBars: bestDualDrop,
  };
}
