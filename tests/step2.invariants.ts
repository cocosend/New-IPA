import assert from 'node:assert/strict';
import {
  evaluateHarmonicPair,
  resolveBeatmatchSolution,
} from '../src/automix/HarmonicEngine';
import {
  planTransition,
  type PlannerTrackSnapshot,
} from '../src/automix/TransitionPlanner';
import { sortQueueSmartOrder } from '../src/automix/SmartQueueSorter';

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

// 5. SmartQueueSorter places close BPM + harmonic match first
const sorted = sortQueueSmartOrder(
  [
    { id: 'far', origIndex: 0, bpm: 145, energy: 0.95, camelotKey: '2B' },
    { id: 'close', origIndex: 1, bpm: 127, energy: 0.74, camelotKey: '9A' },
    { id: 'mid', origIndex: 2, bpm: 130, energy: 0.78, camelotKey: '10A' },
  ],
  { bpm: 126, energy: 0.72, camelotKey: '8A' }
);
assert.equal(sorted[0].id, 'close');

console.log('ALL_STEP2_INVARIANTS_PASSED');
