import assert from 'node:assert/strict';
import {
  normalizeLufsGainDb,
  runUnifiedTrackAnalysis,
} from '../src/audio/dsp/trackAnalysisCore';
import { WavBufferPool } from '../src/audio/WavBufferPool';
import { planTransition, type PlannerTrackSnapshot } from '../src/automix/TransitionPlanner';
import { EngineStateStore } from '../src/core/EngineStateStore';
import { PerformanceGuard } from '../src/core/PerformanceGuard';

// 1. NaN / Infinity / empty PCM hardening in runUnifiedTrackAnalysis
const dirtyPcm = new Float32Array(44100);
dirtyPcm[0] = Number.NaN;
dirtyPcm[10] = Number.POSITIVE_INFINITY;
dirtyPcm[20] = Number.NEGATIVE_INFINITY;
const dirtyRes = runUnifiedTrackAnalysis(dirtyPcm, dirtyPcm, 44100, 1.0);
assert.equal(Number.isFinite(dirtyRes.bpm), true);
assert.equal(Number.isFinite(dirtyRes.keyConfidence), true);
assert.equal(Number.isFinite(dirtyRes.integratedLufs), true);
assert.equal(Number.isFinite(dirtyRes.autoGainDb), true);
for (let i = 0; i < dirtyRes.spectral.peak.length; i++) {
  assert.equal(Number.isFinite(dirtyRes.spectral.peak[i]), true, 'spectral peak must never leak Infinity/NaN');
}

const emptyRes = runUnifiedTrackAnalysis(new Float32Array(0), new Float32Array(0), 0, 0);
assert.equal(Number.isFinite(emptyRes.bpm), true);
assert.equal(emptyRes.bpmConfidence, 0);

// 2. LUFS auto-gain true-peak ceiling protection
const hotGain = normalizeLufsGainDb(-6.0, -0.2, -14, 0.0);
assert.ok(hotGain <= -7.5 && hotGain >= -12, `hot master trim expected <= -7.5dB, got ${hotGain}`);
const quietPeakyGain = normalizeLufsGainDb(-20.0, -0.1, -14, 0.0);
assert.ok(quietPeakyGain <= 0.15, `peaky track must respect true-peak ceiling, got ${quietPeakyGain}`);

// 3. TransitionPlanner edge-case hardening (0 BPM, NaN, low BPM confidence)
const badTrack: PlannerTrackSnapshot = {
  analysis: null,
  bpm: Number.NaN,
  originalBpm: 0,
  camelotKey: '8A',
  durationSec: 20,
  currentTimeSec: Number.NaN,
  isPlaying: false,
  beatGridOffsetSec: Number.NaN,
  energy: Number.POSITIVE_INFINITY,
  vocalPresence: Number.NaN,
  subEnergy: Number.NaN,
  mixInSec: 0,
  mixOutSec: 0,
  bpmConfidence: 0.12,
};
const safePlan = planTransition(badTrack, badTrack, 'AUTO');
assert.equal(safePlan.profile, 'TENSION_EXIT');
assert.equal(safePlan.lowBpmConfidence, true);
assert.equal(safePlan.tempoGlideMode, 'none');
assert.equal(Number.isFinite(safePlan.harmonyScore), true);

// 4. WavBufferPool mobile LRU cap (<= 2 buffers) + pinned deck protection
const pool = new WavBufferPool(2);
const fakeBuf = (n: number): AudioBuffer =>
  ({
    length: n,
    numberOfChannels: 2,
    sampleRate: 44100,
    duration: n / 44100,
  }) as unknown as AudioBuffer;

pool.assignToDeck('A', 'sigA', fakeBuf(44100));
pool.assignToDeck('B', 'sigB', fakeBuf(44100));
assert.ok(pool.get('sigA') !== null, 'Pinned Deck A buffer must survive');
assert.ok(pool.get('sigB') !== null, 'Pinned Deck B buffer must survive');
assert.equal(pool.getStats().count, 2);

// Replacing Deck B unpins sigB -> LRU immediately evicts sigB to hold mobile cap <= 2
pool.assignToDeck('B', 'sigC', fakeBuf(44100));
assert.ok(pool.get('sigA') !== null, 'Pinned Deck A buffer must survive eviction');
assert.ok(pool.get('sigC') !== null, 'Newly pinned Deck B buffer must exist');
assert.equal(pool.get('sigB'), null, 'Unpinned old Deck B buffer must be evicted under cap <= 2');
assert.ok(pool.getStats().count <= 2, `Mobile pool cap <= 2 violated: count=${pool.getStats().count}`);
pool.clearDeck('B');
pool.assignToDeck('B', 'sigD', fakeBuf(44100));
assert.ok(pool.getStats().count <= 2, `Mobile pool cap <= 2 violated after clearDeck: count=${pool.getStats().count}`);
pool.dispose();

// 5. EngineStateStore subscribe/unsubscribe/dispose leak check
const store = new EngineStateStore();
let notifyCount = 0;
const unsub = store.subscribe(() => {
  notifyCount++;
});
store.notify();
const countAtUnsub = notifyCount;
unsub();
store.notify();
assert.equal(notifyCount, countAtUnsub, 'Unsubscribed listener must not be invoked');
store.dispose();

// 6. PerformanceGuard automatic tier adaptation
const guard = new PerformanceGuard();
assert.equal(guard.tier, 'ultra');
for (let i = 0; i < 60; i++) {
  guard.recordSampleForTest(34, 18); // sustained slow frames -> auto-degrade
}
assert.notEqual(guard.tier, 'ultra', 'PerformanceGuard must auto-degrade under sustained frame drops');

console.log('ALL_STEP3_INVARIANTS_PASSED');
