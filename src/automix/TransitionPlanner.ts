/**
 * ARTSS DJ CREATOR — Pure Deterministic TransitionPlanner (Zero Side Effects / Zero DOM / Zero Audio)
 *
 * Computes a complete, deterministic transition plan from `(outgoingTrack, incomingTrack, selectedMode)`:
 * - Half/double-time protected ΔBPM & optimal C2 S-curve Tempo Glide trajectory
 * - Camelot harmonic compatibility via `evaluateHarmonicPair` (0..100 score + relationship)
 * - Dense mid/vocal conflict estimation across Mix-Out A and Mix-In B windows
 * - Real Intro/Outro & remaining audible phrase runway analysis with automatic compression
 *   (32 -> 16 -> 8 bars) so transitions ALWAYS lock strictly on Bar 1 and never end in silence
 * - Low BPM-confidence / beatless track fallback (`TENSION_EXIT` + `tempoGlideMode = 'none'`)
 * - Absolute NaN / Infinity / division-by-zero / short-track (< 60s) guards across all math
 * - Deterministic `AUTO` scoring selecting between the 3 benchmark profiles
 *   (`CLUB_SWAP`, `HARMONIC_FLOW`, `TENSION_EXIT`) with a concise telemetry `selectionReason`
 */

import type { AutoMixMode, TransitionBars, TransitionProfileId } from '../types';
import type { UnifiedTrackAnalysis } from '../audio/dsp/trackAnalysisCore';
import {
  evaluateHarmonicPair,
  resolveBeatmatchSolution,
  type BeatmatchSolution,
  type HarmonicEvaluation,
} from './HarmonicEngine';
import { planPairPhraseCues, type PairPhraseCuePlan } from './PhraseCuePlanner';
import {
  getProfileBaseBars,
  getProfileDisplayName,
  resolveTempoGlideMode,
  type TempoGlideMode,
} from './TransitionProfiles';

export interface PlannerTrackSnapshot {
  readonly analysis: UnifiedTrackAnalysis | null;
  readonly bpm: number;
  readonly originalBpm: number;
  readonly camelotKey: string;
  readonly durationSec: number;
  readonly currentTimeSec: number;
  readonly isPlaying: boolean;
  readonly beatGridOffsetSec: number;
  readonly energy: number;
  readonly vocalPresence: number;
  readonly subEnergy: number;
  readonly mixInSec: number;
  readonly mixOutSec: number;
  /** Optional explicit BPM confidence override (0..1); falls back to analysis.bpmConfidence */
  readonly bpmConfidence?: number;
}

export interface TransitionProfileScores {
  readonly CLUB_SWAP: number;
  readonly HARMONIC_FLOW: number;
  readonly TENSION_EXIT: number;
}

export interface TransitionPlan {
  readonly selectedMode: AutoMixMode;
  readonly profile: TransitionProfileId;
  readonly profileName: string;
  readonly profileAutoSelected: boolean;
  readonly selectionReason: string;
  readonly profileScores: TransitionProfileScores;
  readonly baseBars: TransitionBars;
  readonly transitionBars: TransitionBars;
  readonly compressedFromBars: TransitionBars | null;
  readonly bassSwapBar: number;
  readonly tempoGlideMode: TempoGlideMode;
  readonly dubBeatFraction: 0.75 | 0.5;
  readonly beatmatch: BeatmatchSolution;
  readonly harmonic: HarmonicEvaluation;
  readonly harmonyScore: number; // 0..100
  readonly deltaEnergy: number; // incoming - outgoing
  readonly dualVocalRisk: number; // 0..1
  readonly lowBpmConfidence: boolean;
  readonly cuePlan: PairPhraseCuePlan;
  readonly outgoingRunwayBars: number;
  readonly incomingRunwayBars: number;
}

const LOW_BPM_CONFIDENCE_THRESHOLD = 0.35;

const clamp = (v: number, min: number, max: number): number =>
  v < min ? min : v > max ? max : v;

function safeFinite(v: number | undefined, fallback: number): number {
  return typeof v === 'number' && Number.isFinite(v) ? v : fallback;
}

function safeBpm(v: number | undefined, fallback = 124): number {
  const n = safeFinite(v, fallback);
  return n > 0 ? clamp(n, 50, 240) : fallback;
}

function computeBarSec(bpm: number, analysis: UnifiedTrackAnalysis | null): number {
  const fromAnalysis = safeFinite(analysis?.barDurationSec, 0);
  if (fromAnalysis >= 0.8 && fromAnalysis <= 6.0) return fromAnalysis;
  return (60 / safeBpm(bpm, 124)) * 4;
}

function resolveBpmConfidence(track: PlannerTrackSnapshot): number {
  if (typeof track.bpmConfidence === 'number' && Number.isFinite(track.bpmConfidence)) {
    return clamp(track.bpmConfidence, 0, 1);
  }
  if (track.analysis && Number.isFinite(track.analysis.bpmConfidence)) {
    return clamp(track.analysis.bpmConfidence, 0, 1);
  }
  // If no analysis object was provided (synthetic/manual snapshot), assume valid beatgrid
  return 0.85;
}

/**
 * Estimates usable audible end boundary (so trailing silence never inflates runway bars).
 */
function resolveAudibleEndSec(track: PlannerTrackSnapshot, barSec: number): number {
  const dur = Math.max(0, safeFinite(track.durationSec, 0));
  if (dur <= 0) return 0;
  const fadeOut = safeFinite(track.analysis?.fadeOutStartSec, 0);
  if (fadeOut > 0 && fadeOut < dur) {
    // Allow up to ~8 bars of fade-out tail after fadeOutStartSec, strictly capped by track duration
    return Math.min(dur, Math.max(fadeOut + Math.min(barSec * 8, 16), dur * 0.65));
  }
  return dur;
}

function estimateOutgoingPhraseRunwayBars(track: PlannerTrackSnapshot): number {
  const barSec = computeBarSec(track.originalBpm || track.bpm, track.analysis);
  const dur = resolveAudibleEndSec(track, barSec);
  if (dur <= 0) return 8;

  const downbeat = clamp(safeFinite(track.beatGridOffsetSec, 0), 0, Math.max(0, dur - 0.5));
  const totalBars = Math.max(4, Math.floor(Math.max(0, dur - downbeat) / barSec));

  // Remaining bars from current live playhead (leaving 2-bar safety margin before end silence)
  const curTime = clamp(safeFinite(track.currentTimeSec, 0), 0, dur);
  if (track.isPlaying && curTime > downbeat) {
    const remainingSec = Math.max(0, dur - curTime);
    const remainingBars = Math.floor(remainingSec / barSec) - 2;
    return Math.max(4, Math.min(Math.max(4, totalBars - 2), remainingBars));
  }

  // Short tracks (< 60-90s): keep runway compact so transitions never swallow the whole song
  if (dur < 75) {
    return Math.max(4, Math.min(16, Math.floor(totalBars * 0.36)));
  }

  // When planning ahead (track not yet near end): check real outro + safe tail budget (<= 42% of track)
  const outroSeg = track.analysis?.structureSegments.find((s) => s.type === 'outro');
  const outroBars = outroSeg ? Math.max(0, outroSeg.endBar - outroSeg.startBar) : 0;
  const maxShareBars = Math.floor(totalBars * 0.42);
  const structuralTail = outroBars > 0 ? Math.min(totalBars - 8, outroBars + 12) : maxShareBars;
  return Math.max(4, Math.min(Math.max(4, totalBars - 4), Math.max(maxShareBars, structuralTail)));
}

function estimateIncomingPhraseRunwayBars(track: PlannerTrackSnapshot): number {
  const barSec = computeBarSec(track.originalBpm || track.bpm, track.analysis);
  const dur = resolveAudibleEndSec(track, barSec);
  if (dur <= 0) return 8;

  const downbeat = clamp(safeFinite(track.beatGridOffsetSec, 0), 0, Math.max(0, dur - 0.5));
  const totalBars = Math.max(4, Math.floor(Math.max(0, dur - downbeat) / barSec));
  if (dur < 75) {
    return Math.max(4, Math.min(16, Math.floor(totalBars * 0.36)));
  }

  const firstDrop = track.analysis?.structureSegments.find((s) => s.type === 'drop');
  const introBody = firstDrop
    ? Math.max(firstDrop.startBar + 8, Math.floor(totalBars * 0.42))
    : Math.floor(totalBars * 0.42);

  return Math.max(4, Math.min(Math.max(4, totalBars - 4), introBody));
}

function compressTransitionBarsToRunway(
  desiredBars: TransitionBars,
  outgoingRunwayBars: number,
  incomingRunwayBars: number
): TransitionBars {
  const safeRunway = Math.min(outgoingRunwayBars, incomingRunwayBars);
  if (desiredBars === 32) {
    if (safeRunway >= 32) return 32;
    if (safeRunway >= 16) return 16;
    return 8;
  }
  if (desiredBars === 16) {
    return safeRunway >= 16 ? 16 : 8;
  }
  return 8;
}

/**
 * Computes deterministic bar-1 Bass Swap offset (0-indexed elapsed bars):
 * - CLUB_SWAP (16B): Bar 9 boundary (`8` elapsed bars)
 * - HARMONIC_FLOW (32B): Bar 17 (`16`) or Bar 25 (`24`) per incoming energy/drop map
 * - TENSION_EXIT (8B): Bar 5 boundary (`4` elapsed bars — full-body entry of Deck B)
 */
function resolveBassSwapBar(
  profile: TransitionProfileId,
  transitionBars: TransitionBars,
  incoming: PlannerTrackSnapshot,
  mixInBar: number
): number {
  if (profile === 'TENSION_EXIT') {
    return Math.max(4, Math.floor(transitionBars / 2)); // Bar 5 boundary on 8B
  }

  if (profile === 'HARMONIC_FLOW' && transitionBars === 32) {
    const analysis = incoming.analysis;
    if (analysis) {
      const firstDrop = analysis.structureSegments.find((s) => s.type === 'drop');
      if (firstDrop) {
        const dropOffsetFromIn = firstDrop.startBar - mixInBar;
        if (dropOffsetFromIn >= 21 && dropOffsetFromIn <= 30) {
          return 24; // Bar 25 boundary (0-indexed 24 elapsed bars)
        }
      }
      if (analysis.barEnergy.length > mixInBar + 28) {
        let e17 = 0;
        let e25 = 0;
        for (let k = 0; k < 8; k++) {
          const v17 = analysis.barEnergy[Math.min(analysis.barEnergy.length - 1, mixInBar + 16 + k)];
          const v25 = analysis.barEnergy[Math.min(analysis.barEnergy.length - 1, mixInBar + 24 + k)];
          e17 += Number.isFinite(v17) ? v17 : 0;
          e25 += Number.isFinite(v25) ? v25 : 0;
        }
        if (e25 / 8 > e17 / 8 + 0.14) {
          return 24; // Bar 25
        }
      }
    }
    return 16; // Bar 17 boundary (0-indexed 16 elapsed bars)
  }

  return Math.max(4, Math.floor(transitionBars / 2));
}

function buildFallbackCuePlan(
  outgoing: PlannerTrackSnapshot,
  incoming: PlannerTrackSnapshot,
  transitionBars: TransitionBars,
  bassSwapBar: number
): PairPhraseCuePlan {
  const outBarSec = computeBarSec(outgoing.originalBpm || outgoing.bpm, outgoing.analysis);
  const inBarSec = computeBarSec(incoming.originalBpm || incoming.bpm, incoming.analysis);
  const outDur = resolveAudibleEndSec(outgoing, outBarSec);
  const inDur = resolveAudibleEndSec(incoming, inBarSec);
  const outDown = clamp(safeFinite(outgoing.beatGridOffsetSec, 0), 0, Math.max(0, outDur - 0.5));
  const inDown = clamp(safeFinite(incoming.beatGridOffsetSec, 0), 0, Math.max(0, inDur - 0.5));

  const outTotalBars = Math.max(4, Math.floor(Math.max(0, outDur - outDown) / outBarSec));
  const rawOutBar = Math.max(0, outTotalBars - transitionBars);
  const snappedOutBar = Math.max(0, Math.floor(rawOutBar / 8) * 8);
  const safeOutCue = safeFinite(outgoing.mixOutSec, 0);
  const maxOutTime = Math.max(0, outDur - Math.min(transitionBars * outBarSec, outDur * 0.45));
  const mixOutSec =
    safeOutCue > 0
      ? clamp(Math.min(safeOutCue, maxOutTime), 0, Math.max(0, outDur - 0.5))
      : clamp(outDown + snappedOutBar * outBarSec, 0, Math.max(0, outDur - 0.5));

  const rawInSec = safeFinite(incoming.mixInSec, 0) || inDown;
  const mixInSec = clamp(rawInSec, 0, Math.max(0, inDur - Math.min(4, inDur * 0.25)));
  const mixInBar = Math.max(0, Math.round((mixInSec - inDown) / inBarSec));
  const dualVocal = clamp(
    clamp(safeFinite(outgoing.vocalPresence, 0.3), 0, 1) *
      clamp(safeFinite(incoming.vocalPresence, 0.3), 0, 1),
    0,
    1
  );

  return {
    mixOutBar: snappedOutBar,
    mixOutSec: Number(mixOutSec.toFixed(3)),
    mixInBar,
    mixInSec: Number(mixInSec.toFixed(3)),
    bassSwapBar,
    vocalClashAvoided: false,
    dropClashAvoided: false,
    avgDualVocalOverlap: Number(dualVocal.toFixed(3)),
    dualDropOverlapBars: 0,
  };
}

/**
 * Pure deterministic scoring of the 3 benchmark profiles in `AUTO` mode.
 */
function scoreProfilesDeterministically(
  beatmatch: BeatmatchSolution,
  harmonic: HarmonicEvaluation,
  deltaEnergy: number,
  absDeltaEnergy: number,
  dualVocalRisk: number,
  safeRunwayBars: number,
  lowBpmConfidence: boolean
): { winner: TransitionProfileId; scores: TransitionProfileScores; detail: string } {
  const absDeltaBpm = beatmatch.absDeltaBpmPercent;
  const isStrongHarmonic =
    harmonic.relation === 'PERFECT' ||
    harmonic.relation === 'RELATIVE' ||
    harmonic.relation === 'NEIGHBOR';

  // 1. TENSION_EXIT score: dominant for ΔBPM > 6%, low BPM confidence, Camelot CLASH, sharp energy jump, or tight runway
  let tensionScore = 24;
  if (lowBpmConfidence) {
    tensionScore += 76;
  }
  if (absDeltaBpm > 6.0 || !beatmatch.canSeamlessBeatmatch) {
    tensionScore += 72;
  } else if (absDeltaBpm > 4.8) {
    tensionScore += 22;
  }
  if (harmonic.isClash) {
    tensionScore += 62;
  }
  if (absDeltaEnergy >= 0.24) {
    tensionScore += 44;
  } else if (deltaEnergy >= 0.18) {
    tensionScore += 18;
  }
  if (safeRunwayBars <= 10) {
    tensionScore += 55;
  }
  if (dualVocalRisk > 0.42) {
    tensionScore += 12;
  }

  // 2. HARMONIC_FLOW score: dominant for compatible Camelot key + close BPM + smooth energy + runway >= 24B
  let harmonicScore = 30;
  if (lowBpmConfidence) {
    harmonicScore -= 38;
  }
  if (isStrongHarmonic) {
    harmonicScore += harmonic.relation === 'PERFECT' ? 46 : 40;
  } else if (harmonic.relation === 'ENERGY_BOOST') {
    harmonicScore += 14;
  } else if (harmonic.isClash) {
    harmonicScore -= 40;
  }
  if (absDeltaBpm <= 3.5) {
    harmonicScore += 22;
  } else if (absDeltaBpm <= 5.0) {
    harmonicScore += 10;
  } else {
    harmonicScore -= 28;
  }
  if (absDeltaEnergy < 0.18) {
    harmonicScore += 12;
  } else {
    harmonicScore -= 16;
  }
  if (safeRunwayBars >= 28) {
    harmonicScore += 14;
  } else if (safeRunwayBars < 18) {
    harmonicScore -= 30;
  }

  // 3. CLUB_SWAP score: dependable club standard for ΔBPM <= 6% & groove-driven handoffs
  let clubScore = 62;
  if (lowBpmConfidence) {
    clubScore -= 34;
  }
  if (absDeltaBpm <= 6.0 && beatmatch.canSeamlessBeatmatch) {
    clubScore += 20;
  } else {
    clubScore -= 35;
  }
  if (harmonic.compatible && !harmonic.isClash) {
    clubScore += 8;
  } else if (harmonic.isClash) {
    clubScore -= 30;
  }
  if (safeRunwayBars >= 16) {
    clubScore += 10;
  }
  if (dualVocalRisk >= 0.25 && dualVocalRisk <= 0.45) {
    clubScore += 6;
  }

  const scores: TransitionProfileScores = {
    CLUB_SWAP: Math.round(clubScore),
    HARMONIC_FLOW: Math.round(harmonicScore),
    TENSION_EXIT: Math.round(tensionScore),
  };

  let winner: TransitionProfileId = 'CLUB_SWAP';
  if (scores.TENSION_EXIT >= scores.HARMONIC_FLOW && scores.TENSION_EXIT >= scores.CLUB_SWAP) {
    winner = 'TENSION_EXIT';
  } else if (scores.HARMONIC_FLOW >= scores.CLUB_SWAP) {
    winner = 'HARMONIC_FLOW';
  }

  let detail: string;
  if (winner === 'TENSION_EXIT') {
    if (lowBpmConfidence) {
      detail = `Beatless / Low BPM Confidence · Safe Tension Exit`;
    } else if (absDeltaBpm > 6.0 || !beatmatch.canSeamlessBeatmatch) {
      detail = `ΔBPM ${absDeltaBpm.toFixed(1)}% · HPF + Dub Echo Exit`;
    } else if (harmonic.isClash) {
      detail = `Camelot Clash · Clean Tension Exit`;
    } else if (absDeltaEnergy >= 0.24) {
      detail = `Energy Contrast (${deltaEnergy >= 0 ? '+' : ''}${Math.round(deltaEnergy * 100)}%) · Tension Exit`;
    } else {
      detail = `Short Phrase Runway · Clean 8B Exit`;
    }
  } else if (winner === 'HARMONIC_FLOW') {
    detail = `${harmonic.tag} (${Math.round(harmonic.score * 100)}%) + Δ${absDeltaBpm.toFixed(1)}% BPM · S-Curve Flow`;
  } else {
    detail = `Δ${absDeltaBpm.toFixed(1)}% BPM · Phrase-Lock Bar-9 Swap`;
  }

  return { winner, scores, detail };
}

/**
 * Pure deterministic TransitionPlanner entrypoint.
 * Bulletproof against NaN / Infinity / 0 BPM / short tracks / low BPM confidence.
 */
export function planTransition(
  outgoingTrack: PlannerTrackSnapshot,
  incomingTrack: PlannerTrackSnapshot,
  selectedMode: AutoMixMode
): TransitionPlan {
  const srcBpm = safeBpm(
    Number.isFinite(outgoingTrack.bpm) && outgoingTrack.bpm > 0
      ? outgoingTrack.bpm
      : outgoingTrack.originalBpm,
    124
  );
  const tgtOrigBpm = safeBpm(
    Number.isFinite(incomingTrack.originalBpm) && incomingTrack.originalBpm > 0
      ? incomingTrack.originalBpm
      : incomingTrack.bpm,
    124
  );

  const outConf = resolveBpmConfidence(outgoingTrack);
  const inConf = resolveBpmConfidence(incomingTrack);
  const lowBpmConfidence =
    outConf < LOW_BPM_CONFIDENCE_THRESHOLD || inConf < LOW_BPM_CONFIDENCE_THRESHOLD;

  const beatmatch = resolveBeatmatchSolution(tgtOrigBpm, srcBpm);
  const harmonic = evaluateHarmonicPair(outgoingTrack.camelotKey, incomingTrack.camelotKey);
  const harmonyScore = Math.round(clamp(safeFinite(harmonic.score, 0.5), 0, 1) * 100);

  const outEnergy = clamp(safeFinite(outgoingTrack.energy, 0.5), 0, 1);
  const inEnergy = clamp(safeFinite(incomingTrack.energy, 0.5), 0, 1);
  const deltaEnergy = inEnergy - outEnergy;
  const absDeltaEnergy = Math.abs(deltaEnergy);

  const outgoingRunwayBars = estimateOutgoingPhraseRunwayBars(outgoingTrack);
  const incomingRunwayBars = estimateIncomingPhraseRunwayBars(incomingTrack);
  const safeRunwayBars = Math.min(outgoingRunwayBars, incomingRunwayBars);

  const outVocal = clamp(safeFinite(outgoingTrack.vocalPresence, 0.3), 0, 1);
  const inVocal = clamp(safeFinite(incomingTrack.vocalPresence, 0.3), 0, 1);
  const prelimVocalRisk = clamp(outVocal * inVocal, 0, 1);

  const autoEval = scoreProfilesDeterministically(
    beatmatch,
    harmonic,
    deltaEnergy,
    absDeltaEnergy,
    prelimVocalRisk,
    safeRunwayBars,
    lowBpmConfidence
  );

  const profileAutoSelected = selectedMode === 'AUTO';
  const profile: TransitionProfileId = profileAutoSelected ? autoEval.winner : selectedMode;
  const profileName = getProfileDisplayName(profile);

  const baseBars = getProfileBaseBars(profile);
  const transitionBars = compressTransitionBarsToRunway(
    baseBars,
    outgoingRunwayBars,
    incomingRunwayBars
  );
  const compressedFromBars = transitionBars < baseBars ? baseBars : null;

  // Run joint Bar-1 phrase-locked cue planner with the exact compressed transition length
  let cuePlan: PairPhraseCuePlan;
  if (outgoingTrack.analysis && incomingTrack.analysis) {
    const rawCue = planPairPhraseCues(
      outgoingTrack.analysis,
      incomingTrack.analysis,
      transitionBars,
      outgoingTrack.isPlaying && Number.isFinite(outgoingTrack.currentTimeSec)
        ? outgoingTrack.currentTimeSec
        : undefined
    );
    const swapBar = resolveBassSwapBar(profile, transitionBars, incomingTrack, rawCue.mixInBar);
    cuePlan = { ...rawCue, bassSwapBar: swapBar };
  } else {
    const inBarSec = computeBarSec(tgtOrigBpm, incomingTrack.analysis);
    const inDown = safeFinite(incomingTrack.beatGridOffsetSec, 0);
    const inSec = safeFinite(incomingTrack.mixInSec, 0);
    const fallbackInBar = Math.max(0, Math.round((inSec - inDown) / inBarSec));
    const swapBar = resolveBassSwapBar(profile, transitionBars, incomingTrack, fallbackInBar);
    cuePlan = buildFallbackCuePlan(outgoingTrack, incomingTrack, transitionBars, swapBar);
  }

  const dualVocalRisk = clamp(
    Math.max(prelimVocalRisk * 0.65, safeFinite(cuePlan.avgDualVocalOverlap, 0)),
    0,
    1
  );

  const tempoGlideMode = resolveTempoGlideMode(profile, beatmatch, lowBpmConfidence);
  const dubBeatFraction: 0.75 | 0.5 = srcBpm >= 134 ? 0.5 : 0.75;

  const compressNote = compressedFromBars
    ? ` · Fit ${compressedFromBars}B→${transitionBars}B`
    : ` · ${transitionBars}B`;

  const selectionReason = profileAutoSelected
    ? `AUTO · ${autoEval.detail}${compressedFromBars ? ` (${compressedFromBars}B→${transitionBars}B)` : ''}`
    : `MANUAL · ${profileName}${compressNote}`;

  return {
    selectedMode,
    profile,
    profileName,
    profileAutoSelected,
    selectionReason,
    profileScores: autoEval.scores,
    baseBars,
    transitionBars,
    compressedFromBars,
    bassSwapBar: cuePlan.bassSwapBar,
    tempoGlideMode,
    dubBeatFraction,
    beatmatch,
    harmonic,
    harmonyScore,
    deltaEnergy: Number(deltaEnergy.toFixed(3)),
    dualVocalRisk: Number(dualVocalRisk.toFixed(3)),
    lowBpmConfidence,
    cuePlan,
    outgoingRunwayBars,
    incomingRunwayBars,
  };
}
