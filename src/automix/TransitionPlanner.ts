/**
 * ARTSS DJ CREATOR — Pure Deterministic TransitionPlanner V2 (Zero Side Effects / Zero DOM / Zero Audio)
 *
 * Wave-2 Live DJ Intelligence:
 * - Vocal-Aware EQ Sculpting: uses Step 5 `vocalMidDensity` to first shift Mix-Out / Mix-In
 *   by ±4 or ±8 bars onto clean non-clashing phrases, and when overlap is unavoidable emits
 *   a deterministic bar-accurate `vocalPocketDb` curve (-3..-6 dB outgoing Mid carve).
 * - Adaptive Energy-Balanced Bass Swap: in `CLUB_SWAP` & `HARMONIC_FLOW`, snaps `bassSwapBar`
 *   to the real Bar-1 entrance of incoming full bass / Drop while balancing outgoing energy.
 * - Safety Phrase Loop planning: detects short/abrupt outros lacking 4–8 bars and prepares a
 *   clean 4-bar instrumental loop with click-free seam crossfade so tracks never fall into silence.
 * - Deterministic `AUTO` scoring across `CLUB_SWAP`, `HARMONIC_FLOW`, and `TENSION_EXIT`.
 */

import type { AutoMixMode, TransitionBars, TransitionProfileId } from '../types';
import type { UnifiedTrackAnalysis } from '../audio/dsp/trackAnalysisCore';
import {
  evaluateExtendedHarmonicTrajectory,
  evaluateHarmonicPair,
  resolveBeatmatchSolution,
  solveBpmBridge,
  type BeatmatchSolution,
  type BpmBridgeSolution,
  type ExtendedHarmonicTrajectory,
  type HarmonicEvaluation,
} from './HarmonicEngine';
import {
  computeDynamicVocalPocketCurve,
  planPairPhraseCues,
  type PairPhraseCuePlan,
} from './PhraseCuePlanner';
import {
  planSafetyPhraseLoop,
  type SafetyLoopPlan,
} from './SafetyPhraseLoop';
import {
  analyzeTransitionSectionMatrix,
  type TransitionSectionMatrix,
} from './SectionIntelligenceEngine';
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
  /** Optional explicit tonal key confidence override (0..1); falls back to analysis.keyConfidence */
  readonly keyConfidence?: number;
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
  readonly bassSwapReason: string;
  readonly tempoGlideMode: TempoGlideMode;
  readonly dubBeatFraction: 0.75 | 0.5;
  readonly beatmatch: BeatmatchSolution;
  readonly bpmBridge: BpmBridgeSolution;
  readonly harmonic: HarmonicEvaluation;
  readonly harmonicTrajectory: ExtendedHarmonicTrajectory;
  readonly harmonyScore: number; // 0..100
  readonly deltaEnergy: number; // incoming - outgoing
  readonly dualVocalRisk: number; // 0..1
  /** Per-bar outgoing Mid-pocket attenuation in dB (0 or -3.0..-6.0 dB on exact vocal overlap bars) */
  readonly vocalPocketDb: readonly number[];
  readonly dynamicVocalPocketActive: boolean;
  readonly maxVocalPocketDb: number;
  readonly safetyLoop: SafetyLoopPlan;
  readonly sectionMatrix: TransitionSectionMatrix;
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
  return 0.85;
}

function resolveKeyConfidence(track: PlannerTrackSnapshot): number | undefined {
  if (typeof track.keyConfidence === 'number' && Number.isFinite(track.keyConfidence)) {
    return clamp(track.keyConfidence, 0, 1);
  }
  if (track.analysis && Number.isFinite(track.analysis.keyConfidence)) {
    return clamp(track.analysis.keyConfidence, 0, 1);
  }
  return undefined;
}

function sampleBarWindowAvg(curve: Float32Array | undefined, startBar: number, len: number, fallback: number): number {
  if (!curve || curve.length === 0 || len <= 0) return fallback;
  let sum = 0;
  let count = 0;
  const from = Math.max(0, Math.floor(startBar));
  const to = Math.min(curve.length, from + len);
  for (let i = from; i < to; i++) {
    const v = curve[i];
    if (Number.isFinite(v)) {
      sum += clamp(v, 0, 1);
      count++;
    }
  }
  return count > 0 ? sum / count : fallback;
}

/**
 * Estimates usable audible end boundary (so trailing silence never inflates runway bars).
 */
function resolveAudibleEndSec(track: PlannerTrackSnapshot, barSec: number): number {
  const dur = Math.max(0, safeFinite(track.durationSec, 0));
  if (dur <= 0) return 0;
  const fadeOut = safeFinite(track.analysis?.fadeOutStartSec, 0);
  if (fadeOut > 0 && fadeOut < dur) {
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

  const curTime = clamp(safeFinite(track.currentTimeSec, 0), 0, dur);
  if (track.isPlaying && curTime > downbeat) {
    const remainingSec = Math.max(0, dur - curTime);
    const remainingBars = Math.floor(remainingSec / barSec) - 2;
    return Math.max(4, Math.min(Math.max(4, totalBars - 2), remainingBars));
  }

  if (dur < 75) {
    return Math.max(4, Math.min(16, Math.floor(totalBars * 0.36)));
  }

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
 * Adaptive Energy-Balanced Bar-1 Bass Swap Resolver (V2):
 * Locks `bassSwapBar` to the real arrival of full bass / Drop on the incoming track
 * (strictly on a Bar-1 4-bar phrase boundary) while accounting for BOTH outgoing & incoming
 * energy and sub-bass maps.
 */
function resolveAdaptiveBassSwapBar(
  profile: TransitionProfileId,
  transitionBars: TransitionBars,
  outgoing: PlannerTrackSnapshot,
  incoming: PlannerTrackSnapshot,
  mixOutBar: number,
  mixInBar: number
): { readonly bar: number; readonly reason: string } {
  if (profile === 'TENSION_EXIT') {
    const bar = Math.max(4, Math.floor(transitionBars / 2));
    return { bar, reason: `Bar ${bar + 1} Tension Release Entry` };
  }

  if (transitionBars <= 8) {
    return { bar: 4, reason: 'Bar 5 Phrase Midpoint Swap' };
  }

  const candidates: readonly number[] =
    transitionBars === 32 ? [8, 12, 16, 20, 24] : [4, 8, 12];
  const nominalBar = transitionBars === 32 ? 16 : 8;

  const inAnalysis = incoming.analysis;
  const outAnalysis = outgoing.analysis;

  // Deterministic fallback when no per-bar DSP analysis is attached
  if (!inAnalysis && !outAnalysis) {
    return { bar: nominalBar, reason: `Bar ${nominalBar + 1} Phrase-Lock Anchor` };
  }

  const inDrops = inAnalysis?.structureSegments.filter((s) => s.type === 'drop') ?? [];
  const outOutro = outAnalysis?.structureSegments.find((s) => s.type === 'outro');
  const outBreakdowns = outAnalysis?.structureSegments.filter((s) => s.type === 'breakdown') ?? [];

  let bestBar = nominalBar;
  let bestScore = Number.NEGATIVE_INFINITY;
  let bestReason = `Bar ${nominalBar + 1} Energy-Balanced Swap`;

  for (let i = 0; i < candidates.length; i++) {
    const b = candidates[i];
    const inTargetBar = mixInBar + b;
    const outTargetBar = mixOutBar + b;

    let score = 0;
    let reasonTag = `Bar ${b + 1} Phrase-Lock Swap`;

    // 1. Incoming Drop Bar-1 alignment (strongest club anchor)
    let dropMatched = false;
    for (let d = 0; d < inDrops.length; d++) {
      const dist = Math.abs(inDrops[d].startBar - inTargetBar);
      if (dist === 0) {
        score += 9.5;
        reasonTag = `Bar ${b + 1} Incoming Drop Bar-1 Lock`;
        dropMatched = true;
        break;
      } else if (dist === 1) {
        score += 6.2;
        reasonTag = `Bar ${b + 1} Incoming Drop Onset`;
        dropMatched = true;
        break;
      } else if (dist === 2) {
        score += 3.2;
        dropMatched = true;
        break;
      }
    }

    // 2. Real incoming bass/energy arrival step across boundary `b`
    if (inAnalysis && inAnalysis.barBass.length > 4) {
      const bassBefore = sampleBarWindowAvg(inAnalysis.barBass, Math.max(0, inTargetBar - 4), 4, 0.35);
      const bassAfter = sampleBarWindowAvg(inAnalysis.barBass, inTargetBar, 4, 0.55);
      const energyBefore = sampleBarWindowAvg(inAnalysis.barEnergy, Math.max(0, inTargetBar - 4), 4, 0.45);
      const energyAfter = sampleBarWindowAvg(inAnalysis.barEnergy, inTargetBar, 4, 0.55);

      const bassJump = bassAfter - bassBefore;
      const energyJump = energyAfter - energyBefore;

      // Strongly reward swapping right where incoming sub-bass genuinely kicks in!
      score += clamp(bassJump, -0.4, 0.8) * 11.0;
      score += clamp(energyJump, -0.35, 0.7) * 5.0;
      // Reward full-bodied incoming bass after swap, penalize swapping into an empty bassless intro
      score += bassAfter >= 0.5 ? bassAfter * 3.8 : (bassAfter - 0.5) * 8.5;

      if (!dropMatched && bassJump >= 0.18 && bassAfter >= 0.48) {
        reasonTag = `Bar ${b + 1} Full-Bass Entrance (+${Math.round(bassJump * 100)}%)`;
      }
    }

    // 3. Outgoing track energy release / balance across boundary `b`
    if (outAnalysis && outAnalysis.barEnergy.length > 4) {
      const outEBefore = sampleBarWindowAvg(outAnalysis.barEnergy, Math.max(0, outTargetBar - 4), 4, 0.55);
      const outEAfter = sampleBarWindowAvg(outAnalysis.barEnergy, outTargetBar, 4, 0.45);
      const outBassBefore = sampleBarWindowAvg(outAnalysis.barBass, Math.max(0, outTargetBar - 4), 4, 0.5);
      const outBassAfter = sampleBarWindowAvg(outAnalysis.barBass, outTargetBar, 4, 0.4);

      const outDropOff = (outEBefore - outEAfter) + (outBassBefore - outBassAfter) * 0.7;
      // Reward swapping right as outgoing deck's bass/energy starts releasing
      score += clamp(outDropOff, -0.4, 0.8) * 5.2;

      // Extra bonus if outgoing Outro or Breakdown begins cleanly at this Bar-1 boundary
      if (outOutro && Math.abs(outOutro.startBar - outTargetBar) <= 1) {
        score += 2.6;
      } else {
        for (let k = 0; k < outBreakdowns.length; k++) {
          if (Math.abs(outBreakdowns[k].startBar - outTargetBar) <= 1) {
            score += 2.0;
            break;
          }
        }
      }
    }

    // 4. Musical phrasing tie-breaker (8-bar macro boundaries & nominal balance)
    if (b % 8 === 0) score += 0.9;
    const distFromNominal = Math.abs(b - nominalBar) / transitionBars;
    score -= distFromNominal * 1.1;

    if (score > bestScore + 1e-9) {
      bestScore = score;
      bestBar = b;
      bestReason = reasonTag;
    }
  }

  return { bar: bestBar, reason: bestReason };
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
    vocalOutShiftBars: 0,
    vocalInShiftBars: 0,
    vocalClashBars: 0,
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
    detail = `Δ${absDeltaBpm.toFixed(1)}% BPM · Adaptive Phrase-Lock Swap`;
  }

  return { winner, scores, detail };
}

/**
 * Pure deterministic TransitionPlanner V2 entrypoint.
 * Guaranteed identical output for identical `(outgoingTrack, incomingTrack, selectedMode)`.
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
  const bpmBridge = solveBpmBridge(tgtOrigBpm, srcBpm, lowBpmConfidence);
  const harmonic = evaluateHarmonicPair(
    outgoingTrack.camelotKey,
    incomingTrack.camelotKey,
    resolveKeyConfidence(outgoingTrack),
    resolveKeyConfidence(incomingTrack)
  );
  const harmonicTrajectory = evaluateExtendedHarmonicTrajectory(
    outgoingTrack.camelotKey,
    incomingTrack.camelotKey,
    resolveKeyConfidence(outgoingTrack),
    resolveKeyConfidence(incomingTrack),
    beatmatch.targetStartRate
  );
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

  // Joint Bar-1 phrase-locked cue planner with ±4/±8 bar vocal-avoidance shifting
  let cuePlan: PairPhraseCuePlan;
  let bassSwapReason: string;
  if (outgoingTrack.analysis && incomingTrack.analysis) {
    const rawCue = planPairPhraseCues(
      outgoingTrack.analysis,
      incomingTrack.analysis,
      transitionBars,
      outgoingTrack.isPlaying && Number.isFinite(outgoingTrack.currentTimeSec)
        ? outgoingTrack.currentTimeSec
        : undefined
    );
    const adaptiveSwap = resolveAdaptiveBassSwapBar(
      profile,
      transitionBars,
      outgoingTrack,
      incomingTrack,
      rawCue.mixOutBar,
      rawCue.mixInBar
    );
    bassSwapReason = adaptiveSwap.reason;
    cuePlan = { ...rawCue, bassSwapBar: adaptiveSwap.bar };
  } else {
    const outBarSec = computeBarSec(srcBpm, outgoingTrack.analysis);
    const inBarSec = computeBarSec(tgtOrigBpm, incomingTrack.analysis);
    const outDown = safeFinite(outgoingTrack.beatGridOffsetSec, 0);
    const inDown = safeFinite(incomingTrack.beatGridOffsetSec, 0);
    const fallbackOutBar = Math.max(0, Math.round((safeFinite(outgoingTrack.mixOutSec, 0) - outDown) / outBarSec));
    const fallbackInBar = Math.max(0, Math.round((safeFinite(incomingTrack.mixInSec, 0) - inDown) / inBarSec));
    const adaptiveSwap = resolveAdaptiveBassSwapBar(
      profile,
      transitionBars,
      outgoingTrack,
      incomingTrack,
      fallbackOutBar,
      fallbackInBar
    );
    bassSwapReason = adaptiveSwap.reason;
    cuePlan = buildFallbackCuePlan(outgoingTrack, incomingTrack, transitionBars, adaptiveSwap.bar);
  }

  // Dynamic Vocal-Aware Mid-Pocket curve (strictly on unavoidable clashing vocal bars, -3..-6 dB)
  const pocket = computeDynamicVocalPocketCurve(
    outgoingTrack.analysis,
    incomingTrack.analysis,
    cuePlan.mixOutBar,
    cuePlan.mixInBar,
    transitionBars,
    outVocal,
    inVocal
  );

  // Safety Phrase Loop plan (arms 4-bar clean instrumental loop when outgoing outro lacks bars)
  const safetyLoop = planSafetyPhraseLoop(
    outgoingTrack,
    cuePlan.mixOutBar,
    cuePlan.mixOutSec,
    transitionBars
  );

  // V3 Cross-Track Auto-Section & 3-Band Spectral Masking Matrix
  const sectionMatrix = analyzeTransitionSectionMatrix({
    profile,
    transitionBars,
    bassSwapBar: cuePlan.bassSwapBar,
    mixOutBar: cuePlan.mixOutBar,
    mixInBar: cuePlan.mixInBar,
    outAnalysis: outgoingTrack.analysis,
    inAnalysis: incomingTrack.analysis,
    outEnergy,
    inEnergy,
    outVocal,
    inVocal,
    outSub: clamp(safeFinite(outgoingTrack.subEnergy, 0.5), 0, 1),
    inSub: clamp(safeFinite(incomingTrack.subEnergy, 0.5), 0, 1),
    harmonic,
    beatmatch,
    safetyLoopRequired: safetyLoop.required,
    lowBpmConfidence,
  });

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
    bassSwapReason,
    tempoGlideMode,
    dubBeatFraction,
    beatmatch,
    bpmBridge,
    harmonic,
    harmonicTrajectory,
    harmonyScore,
    deltaEnergy: Number(deltaEnergy.toFixed(3)),
    dualVocalRisk: Number(dualVocalRisk.toFixed(3)),
    vocalPocketDb: pocket.perBarPocketDb,
    dynamicVocalPocketActive: pocket.active,
    maxVocalPocketDb: pocket.maxCutDb,
    safetyLoop,
    sectionMatrix,
    lowBpmConfidence,
    cuePlan,
    outgoingRunwayBars,
    incomingRunwayBars,
  };
}
