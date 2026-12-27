import assert from 'node:assert/strict';
import {
  evaluateExtendedHarmonicTrajectory,
  evaluateHarmonicPair,
  resolveBeatmatchSolution,
  solveBpmBridge,
} from '../src/automix/HarmonicEngine';
import {
  planTransition,
  type PlannerTrackSnapshot,
} from '../src/automix/TransitionPlanner';
import {
  analyzeQueueFlow,
  sortQueueSmartOrder,
} from '../src/automix/SmartQueueSorter';
import {
  classifyTrackSectionCells,
  sampleSectionMatrixInto,
  type ZeroAllocSectionSample,
} from '../src/automix/SectionIntelligenceEngine';
import { PhaseLockServo } from '../src/automix/PhaseLockServo';
import {
  evaluateTransitionProfileFrame,
  type TransitionControlFrame,
} from '../src/automix/TransitionProfiles';
import type { UnifiedTrackAnalysis } from '../src/audio/dsp/trackAnalysisCore';

function makeTrack(overrides: Partial<PlannerTrackSnapshot> = {}): PlannerTrackSnapshot {
  return {
    analysis: null,
    bpm: 126,
    originalBpm: 126,
    camelotKey: '8A',
    durationSec: 240,
    currentTimeSec: 0,
    isPlaying: false,
    beatGridOffsetSec: 0,
    energy: 0.72,
    vocalPresence: 0.25,
    subEnergy: 0.65,
    mixInSec: 16,
    mixOutSec: 192,
    bpmConfidence: 0.92,
    ...overrides,
  };
}

// 1. Half/Double-time protected Beatmatch solver
const bmHalf = resolveBeatmatchSolution(140, 70);
assert.equal(bmHalf.octaveMultiplier, 2, '70 BPM -> 140 BPM should lock via 2x octave');
assert.equal(bmHalf.canSeamlessBeatmatch, true);
assert.ok(bmHalf.absDeltaBpmPercent <= 0.1);

const bmDouble = resolveBeatmatchSolution(64, 128);
assert.equal(bmDouble.octaveMultiplier, 0.5, '128 BPM -> 64 BPM should lock via 0.5x octave');
assert.equal(bmDouble.canSeamlessBeatmatch, true);

// 2. Camelot wheel relationships
assert.equal(evaluateHarmonicPair('8A', '8A').relation, 'PERFECT');
assert.equal(evaluateHarmonicPair('8A', '8B').relation, 'RELATIVE');
assert.equal(evaluateHarmonicPair('8A', '9A').relation, 'NEIGHBOR');
assert.equal(evaluateHarmonicPair('8A', '10A').relation, 'ENERGY_BOOST');
assert.equal(evaluateHarmonicPair('8A', '1B').isClash, true);

// 3. Deterministic AUTO profile selection
const flowPlan = planTransition(
  makeTrack({ bpm: 126, originalBpm: 126, camelotKey: '8A', energy: 0.70 }),
  makeTrack({ bpm: 127, originalBpm: 127, camelotKey: '9A', energy: 0.73 }),
  'AUTO'
);
assert.equal(flowPlan.profile, 'HARMONIC_FLOW');
assert.equal(flowPlan.transitionBars, 32);
assert.ok(flowPlan.bassSwapBar === 16 || flowPlan.bassSwapBar === 24);

const clashPlan = planTransition(
  makeTrack({ bpm: 126, originalBpm: 126, camelotKey: '8A', energy: 0.65 }),
  makeTrack({ bpm: 126, originalBpm: 126, camelotKey: '2B', energy: 0.68 }),
  'AUTO'
);
assert.equal(clashPlan.profile, 'TENSION_EXIT');
assert.equal(clashPlan.transitionBars, 8);

const bigBpmGapPlan = planTransition(
  makeTrack({ bpm: 120, originalBpm: 120, camelotKey: '8A' }),
  makeTrack({ bpm: 138, originalBpm: 138, camelotKey: '8A' }),
  'AUTO'
);
assert.equal(bigBpmGapPlan.profile, 'TENSION_EXIT');
assert.equal(bigBpmGapPlan.tempoGlideMode, 'none');

// 4. Manual profile override + runway compression (32 -> 16 -> 8)
const shortTrackFlow = planTransition(
  makeTrack({ durationSec: 42, currentTimeSec: 0 }),
  makeTrack({ durationSec: 42, currentTimeSec: 0 }),
  'HARMONIC_FLOW'
);
assert.equal(shortTrackFlow.profile, 'HARMONIC_FLOW');
assert.equal(shortTrackFlow.profileAutoSelected, false);
assert.equal(shortTrackFlow.transitionBars, 8);
assert.equal(shortTrackFlow.compressedFromBars, 32);

// 5. SmartQueueSorter V3 places close BPM + harmonic match first & computes QueueFlowAnalysis
const sorted = sortQueueSmartOrder(
  [
    { id: 'far', origIndex: 0, bpm: 145, energy: 0.95, camelotKey: '2B' },
    { id: 'close', origIndex: 1, bpm: 127, energy: 0.74, camelotKey: '9A' },
    { id: 'mid', origIndex: 2, bpm: 130, energy: 0.78, camelotKey: '10A' },
  ],
  { bpm: 126, energy: 0.72, camelotKey: '8A' }
);
assert.equal(sorted[0].id, 'close');
const flowReport = analyzeQueueFlow(sorted, { bpm: 126, energy: 0.72, camelotKey: '8A' });
assert.equal(flowReport.steps.length, 3);
assert.ok(flowReport.harmonicCohesionPct >= 50 && flowReport.harmonicCohesionPct <= 100);
assert.ok(flowReport.bpmSmoothnessPct >= 40 && flowReport.bpmSmoothnessPct <= 100);

// 6. Engine V3 — Extended Camelot Trajectory & BPM Bridge Solver
const trajLift = evaluateExtendedHarmonicTrajectory('8A', '9A', 0.9, 0.9, 1.03);
assert.equal(trajLift.direction, 'LIFT');
assert.equal(trajLift.signedWheelSteps, 1);
assert.equal(trajLift.recommendedKeyLock, true);
const trajPivot = evaluateExtendedHarmonicTrajectory('8A', '8B', 0.9, 0.9, 1.0);
assert.equal(trajPivot.direction, 'PIVOT');
assert.equal(trajPivot.moodPivot, true);
assert.equal(trajPivot.recommendedKeyLock, false);

const bridgeDirect = solveBpmBridge(126, 127);
assert.equal(bridgeDirect.strategy, 'DIRECT_LOCK');
assert.ok(bridgeDirect.perceivedStretchScore >= 90);
const bridgeOctave = solveBpmBridge(140, 70);
assert.equal(bridgeOctave.strategy, 'OCTAVE_DOUBLETIME');
const bridgeReset = solveBpmBridge(140, 118);
assert.equal(bridgeReset.strategy, 'BREAKDOWN_RESET');

// 7. Engine V3 — SectionIntelligenceEngine 4-bar decomposition & per-bar 3-band masking matrix
function makeSyntheticAnalysis(bars: number, highVocalAndHighs: boolean): UnifiedTrackAnalysis {
  const barEnergy = new Float32Array(bars);
  const barBass = new Float32Array(bars);
  const barVocal = new Float32Array(bars);
  const barNovelty = new Float32Array(bars);
  const vocalMidDensity = new Float32Array(bars);
  for (let i = 0; i < bars; i++) {
    const isIntro = i < 8;
    const isDrop = i >= 16 && i < 40;
    const isOutro = i >= bars - 16;
    barEnergy[i] = isDrop ? 0.85 : isIntro ? 0.35 : isOutro ? 0.42 : 0.6;
    barBass[i] = isDrop ? 0.82 : isIntro ? 0.25 : 0.52;
    barVocal[i] = highVocalAndHighs ? 0.72 : 0.22;
    vocalMidDensity[i] = highVocalAndHighs ? 0.74 : 0.2;
    barNovelty[i] = highVocalAndHighs ? 0.78 : 0.28;
  }
  const barDurationSec = (60 / 126) * 4;
  return {
    bpm: 126,
    bpmConfidence: 0.94,
    firstDownbeatSec: 0,
    barDurationSec,
    durationSec: bars * barDurationSec,
    camelotKey: '8A',
    musicalKey: 'Am',
    keyConfidence: 0.9,
    integratedLufs: -9.2,
    truePeakDbtp: -0.4,
    fadeOutStartSec: (bars - 8) * barDurationSec,
    barEnergy,
    barBass,
    barVocal,
    barNovelty,
    vocalMidDensity,
    structureSegments: [
      { startSec: 0, endSec: 8 * barDurationSec, startBar: 0, endBar: 8, type: 'intro', energy: 0.35, vocalDensity: 0.2, bassDensity: 0.25 },
      { startSec: 16 * barDurationSec, endSec: 40 * barDurationSec, startBar: 16, endBar: 40, type: 'drop', energy: 0.85, vocalDensity: 0.5, bassDensity: 0.82 },
      { startSec: (bars - 16) * barDurationSec, endSec: bars * barDurationSec, startBar: bars - 16, endBar: bars, type: 'outro', energy: 0.42, vocalDensity: 0.2, bassDensity: 0.45 },
    ],
    phraseMarkers: [],
  } as unknown as UnifiedTrackAnalysis;
}

const analysisA = makeSyntheticAnalysis(64, true);
const analysisB = makeSyntheticAnalysis(64, true);
const analysisPerc = makeSyntheticAnalysis(64, false);
const cells = classifyTrackSectionCells(analysisA);
const percCells = classifyTrackSectionCells(analysisPerc);
assert.ok(cells.length >= 16, '64-bar track should yield 16 four-bar section cells');
assert.equal(cells[0].role, 'INTRO_MELODIC');
assert.equal(percCells[0].role, 'INTRO_PERC');
assert.equal(cells[4].role, 'PEAK_DROP');

const v3Plan = planTransition(
  makeTrack({ analysis: analysisA, vocalPresence: 0.72, energy: 0.78 }),
  makeTrack({ analysis: analysisB, vocalPresence: 0.72, energy: 0.80, camelotKey: '9A' }),
  'CLUB_SWAP'
);
assert.ok(v3Plan.sectionMatrix.transitionQualityIndex >= 22 && v3Plan.sectionMatrix.transitionQualityIndex <= 99);
assert.equal(v3Plan.sectionMatrix.perBarHighCarveDb.length, v3Plan.transitionBars);
assert.ok(v3Plan.sectionMatrix.highTransientClashBars > 0, 'Busy tracks must engage high-transient carve');

const zeroAllocSample: ZeroAllocSectionSample = {
  lowCarveDb: 0,
  midCarveDb: 0,
  highCarveDb: 0,
  filterTensionHz: 20,
  fxSendScale: 1,
  confidence: 1,
};
sampleSectionMatrixInto(v3Plan.sectionMatrix, 4.5, zeroAllocSample);
assert.ok(zeroAllocSample.highCarveDb < 0, 'Sampled high-carve must attenuate clashing hi-hats');

const frameV3: TransitionControlFrame = {
  crossfaderTowardTarget: 0,
  srcLowDb: 0,
  srcLowKill: false,
  srcMidDb: 0,
  srcHighDb: 0,
  srcFilter01: 0.5,
  srcPreSwapHpfHz: 20,
  srcVolScale: 1,
  srcDelaySend: 0,
  srcReverbSend: 0,
  tgtLowDb: 0,
  tgtLowKill: false,
  tgtMidDb: 0,
  tgtHighDb: 0,
  tgtFilter01: 0.5,
  tgtVolScale: 1,
  tgtDelaySend: 0,
  tgtReverbSend: 0,
  inBassSwapPhase: false,
  inExitPhase: false,
};
evaluateTransitionProfileFrame('CLUB_SWAP', 0.35, 0.5, 0.5, frameV3, -3.5, 16, zeroAllocSample);
assert.ok(frameV3.srcHighDb < -1.0, 'V3 profile evaluator must apply highCarveDb sculpting');

// 8. PhaseLockServo V3 jitter & lock quality telemetry + ±0.30% cap
const servo = new PhaseLockServo();
const s1 = servo.step(8.0, 0.022);
assert.equal(s1.engaged, true);
assert.ok(Math.abs(s1.rateTrimRatio) <= 0.003);
assert.ok(s1.lockQuality01 >= 0 && s1.lockQuality01 <= 1);
const s2 = servo.step(0.6, 0.022);
assert.equal(s2.engaged, false, 'Servo must release inside 1.4ms hysteresis deadband');
assert.ok(servo.getJitterMs() >= 0);

console.log('ALL_STEP2_INVARIANTS_PASSED');
