import assert from 'node:assert/strict';
import {
  ANALYSIS_SCHEMA_VERSION,
  runUnifiedTrackAnalysis,
} from '../src/audio/dsp/trackAnalysisCore';
import {
  evaluateHarmonicPair,
  LOW_KEY_CONFIDENCE_THRESHOLD,
} from '../src/automix/HarmonicEngine';
import { planTransition, type PlannerTrackSnapshot } from '../src/automix/TransitionPlanner';
import {
  deserializeAnalysisRecord,
  serializeAnalysisRecord,
  type StoredAnalysisRecord,
} from '../src/storage/AnalysisCacheDB';

const SR = 22050; // Matches AnalysisWorker mono PCM stream rate (<= 24 kHz)

function deterministicNoise(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return (s / 0xffffffff) * 2 - 1;
  };
}

function addKick(buf: Float32Array, startSample: number, sr: number, amp = 0.85): void {
  const len = Math.floor(sr * 0.14);
  for (let i = 0; i < len && startSample + i < buf.length; i++) {
    const t = i / sr;
    // Classic 40-140 Hz club kick pitch sweep (135 Hz -> 52 Hz)
    const freq = 52 + 83 * Math.exp(-t * 32);
    const phase = 2 * Math.PI * (52 * t + (83 / 32) * (1 - Math.exp(-t * 32)));
    const env = Math.exp(-t * 22) * Math.min(1, t * 400);
    buf[startSample + i] += Math.sin(phase) * env * amp;
    void freq;
  }
}

function addHiHat(
  buf: Float32Array,
  startSample: number,
  sr: number,
  rand: () => number,
  amp = 0.25
): void {
  const len = Math.floor(sr * 0.045);
  let prev = 0;
  for (let i = 0; i < len && startSample + i < buf.length; i++) {
    const t = i / sr;
    const white = rand();
    // Simple 1st-order HPF pushes energy into 2–8 kHz percussion band
    const hp = white - prev * 0.85;
    prev = white;
    const env = Math.exp(-t * 65);
    buf[startSample + i] += hp * env * amp;
  }
}

function addChordSpan(
  buf: Float32Array,
  startSec: number,
  endSec: number,
  sr: number,
  freqsHz: readonly number[],
  amp = 0.18
): void {
  const s0 = Math.max(0, Math.floor(startSec * sr));
  const s1 = Math.min(buf.length, Math.floor(endSec * sr));
  const fade = Math.floor(sr * 0.015);
  for (let i = s0; i < s1; i++) {
    const t = i / sr;
    let v = 0;
    for (let f = 0; f < freqsHz.length; f++) {
      v += Math.sin(2 * Math.PI * freqsHz[f] * t);
    }
    const edgeIn = Math.min(1, (i - s0) / Math.max(1, fade));
    const edgeOut = Math.min(1, (s1 - i) / Math.max(1, fade));
    buf[i] += (v / Math.max(1, freqsHz.length)) * amp * edgeIn * edgeOut;
  }
}

// ============================================================================
// TEST 1: Multiband Beatgrid & Zero-Drift Phase Tracking on 4-Minute Track
// ============================================================================
{
  const targetBpm = 126.4;
  const durSec = 240; // Full 4-minute club track
  const pcm = new Float32Array(Math.floor(SR * durSec));
  const rand = deterministicNoise(42);
  const beatSec = 60 / targetBpm;

  for (let t = 0; t < durSec - 0.2; t += beatSec) {
    addKick(pcm, Math.round(t * SR), SR, 0.82);
    const offbeat = t + beatSec * 0.5;
    if (offbeat < durSec - 0.1) {
      addHiHat(pcm, Math.round(offbeat * SR), SR, rand, 0.28);
    }
  }

  const res = runUnifiedTrackAnalysis(pcm, pcm, SR, durSec);
  assert.equal(res.analysisSchemaVersion, ANALYSIS_SCHEMA_VERSION);
  assert.ok(
    Math.abs(res.bpm - targetBpm) <= 0.12,
    `4-min drift-free BPM check failed: expected ${targetBpm}, got ${res.bpm}`
  );
  assert.ok(res.bpmConfidence >= 0.60, `Expected high bpmConfidence, got ${res.bpmConfidence}`);
  assert.ok(
    res.beatPhaseDriftMs < 12,
    `Expected residual beatPhaseDriftMs < 12 ms over 4 min, got ${res.beatPhaseDriftMs} ms`
  );
}

// ============================================================================
// TEST 2: True Shifted Downbeat (Bar 1) via 4-Bar Harmonic & Timbral Novelty
// ============================================================================
{
  const bpm = 120; // beat = 0.500s, bar = 2.000s
  const beatSec = 60 / bpm;
  const barSec = beatSec * 4;
  const pickupBeats = 2; // Bar 1 truly starts at t = 1.000s (shifted by +2 beats!)
  const downbeatShiftSec = pickupBeats * beatSec;
  const numBars = 24;
  const durSec = downbeatShiftSec + numBars * barSec;
  const pcm = new Float32Array(Math.floor(SR * durSec));
  const rand = deterministicNoise(108);

  // Identical amplitude kick on EVERY beat so simple kick-loudness cannot cheat
  for (let t = 0; t < durSec - 0.2; t += beatSec) {
    addKick(pcm, Math.round(t * SR), SR, 0.65);
  }

  // Distinct harmonic chords + timbral brightness shifts strictly at 4-bar phrase windows
  // anchored to the shifted Bar 1 (t = 1.000s + k * 4 * barSec)
  const chordCycle: ReadonlyArray<readonly number[]> = [
    [220.0, 261.63, 329.63, 440.0], // Am
    [174.61, 220.0, 261.63, 349.23], // F
    [196.0, 246.94, 293.66, 392.0], // G
    [164.81, 246.94, 329.63, 659.25], // Em bright
  ];

  // Pickup beats before Bar 1 use neutral low drone
  addChordSpan(pcm, 0, downbeatShiftSec, SR, [146.83, 293.66], 0.14);

  for (let bar = 0; bar < numBars; bar++) {
    const startSec = downbeatShiftSec + bar * barSec;
    const endSec = startSec + barSec;
    const phraseIdx = Math.floor(bar / 4);
    const chord = chordCycle[phraseIdx % chordCycle.length];
    addChordSpan(pcm, startSec, endSec, SR, chord, phraseIdx % 2 === 0 ? 0.24 : 0.34);

    // Add 2–8 kHz percussion layer only on odd 4-bar phrases for timbral novelty on shifted Bar 1
    if (phraseIdx % 2 === 1) {
      for (let b = 0; b < 4; b++) {
        addHiHat(pcm, Math.round((startSec + (b + 0.5) * beatSec) * SR), SR, rand, 0.36);
      }
    }
  }

  const res = runUnifiedTrackAnalysis(pcm, pcm, SR, durSec);
  assert.ok(Math.abs(res.bpm - bpm) <= 0.15, `Shifted Bar-1 track BPM mismatch: ${res.bpm}`);
  const distToShiftedBar1 = Math.min(
    Math.abs(res.firstDownbeatSec - downbeatShiftSec),
    Math.abs(res.firstDownbeatSec - (downbeatShiftSec + barSec))
  );
  assert.ok(
    distToShiftedBar1 <= 0.08,
    `Shifted Bar-1 downbeat detection failed: expected ~${downbeatShiftSec.toFixed(3)}s, got ${res.firstDownbeatSec.toFixed(3)}s`
  );
}

// ============================================================================
// TEST 3: Chromagram (65Hz-2kHz) + Krumhansl-Schmuckler / Temperley Camelot Key
// ============================================================================
{
  const durSec = 12;
  // 3a. Pure C Major sinusoidal chord (C3=130.81, E3=164.81, G3=196.00, C4=261.63, E4=329.63, G4=392.00)
  const cMajPcm = new Float32Array(Math.floor(SR * durSec));
  addChordSpan(cMajPcm, 0, durSec, SR, [130.81, 164.81, 196.0, 261.63, 329.63, 392.0], 0.6);
  const cMajRes = runUnifiedTrackAnalysis(cMajPcm, cMajPcm, SR, durSec);
  assert.equal(cMajRes.camelotKey, '8B', `Expected C major = 8B, got ${cMajRes.camelotKey} (${cMajRes.musicalKey})`);
  assert.equal(cMajRes.musicalKey, 'C');
  assert.ok(cMajRes.keyConfidence >= 0.65, `Expected high C major confidence >= 0.65, got ${cMajRes.keyConfidence}`);
  assert.equal(cMajRes.chromaProfile.length, 12);
  assert.ok(cMajRes.chromaProfile[0] > 0.7 && cMajRes.chromaProfile[4] > 0.5 && cMajRes.chromaProfile[7] > 0.5);

  // 3b. Pure A Minor sinusoidal chord (A2=110, C3=130.81, E3=164.81, A3=220, C4=261.63, E4=329.63)
  const aMinPcm = new Float32Array(Math.floor(SR * durSec));
  addChordSpan(aMinPcm, 0, durSec, SR, [110.0, 130.81, 164.81, 220.0, 261.63, 329.63], 0.6);
  const aMinRes = runUnifiedTrackAnalysis(aMinPcm, aMinPcm, SR, durSec);
  assert.equal(aMinRes.camelotKey, '8A', `Expected A minor = 8A, got ${aMinRes.camelotKey} (${aMinRes.musicalKey})`);
  assert.equal(aMinRes.musicalKey, 'Am');
  assert.ok(aMinRes.keyConfidence >= 0.65, `Expected high A minor confidence >= 0.65, got ${aMinRes.keyConfidence}`);
}

// ============================================================================
// TEST 4: Atonal Techno Percussion -> Low keyConfidence & HarmonicEngine V2 Neutral
// ============================================================================
{
  const durSec = 24;
  const pcm = new Float32Array(Math.floor(SR * durSec));
  const rand = deterministicNoise(9001);
  const beatSec = 60 / 132;

  // Broadband noise bed + percussive hits + atonal kick sweeps (zero pitched melody)
  for (let i = 0; i < pcm.length; i++) {
    pcm[i] = rand() * 0.16;
  }
  for (let t = 0; t < durSec - 0.15; t += beatSec) {
    addKick(pcm, Math.round(t * SR), SR, 0.55);
    addHiHat(pcm, Math.round((t + beatSec * 0.5) * SR), SR, rand, 0.35);
  }

  const atonalRes = runUnifiedTrackAnalysis(pcm, pcm, SR, durSec);
  assert.ok(
    atonalRes.keyConfidence < LOW_KEY_CONFIDENCE_THRESHOLD,
    `Atonal percussive track must have keyConfidence < ${LOW_KEY_CONFIDENCE_THRESHOLD}, got ${atonalRes.keyConfidence}`
  );

  // Even against a nominally clashing Camelot code (8A vs 2B), low confidence => NEUTRAL, NOT CLASH!
  const pairEval = evaluateHarmonicPair('8A', '2B', 0.90, atonalRes.keyConfidence);
  assert.equal(pairEval.relation, 'ATONAL_NEUTRAL');
  assert.equal(pairEval.tag, 'NEUTRAL');
  assert.equal(pairEval.isClash, false);
  assert.equal(pairEval.compatible, true);

  // Verify TransitionPlanner does not force TENSION_EXIT due to false key clash
  const snapA: PlannerTrackSnapshot = {
    analysis: null,
    bpm: 130,
    originalBpm: 130,
    camelotKey: '8A',
    keyConfidence: 0.9,
    durationSec: 220,
    currentTimeSec: 0,
    isPlaying: false,
    beatGridOffsetSec: 0,
    energy: 0.72,
    vocalPresence: 0.2,
    subEnergy: 0.7,
    mixInSec: 16,
    mixOutSec: 180,
    bpmConfidence: 0.9,
  };
  const snapB: PlannerTrackSnapshot = {
    ...snapA,
    camelotKey: '2B',
    keyConfidence: atonalRes.keyConfidence,
  };
  const plan = planTransition(snapA, snapB, 'AUTO');
  assert.equal(plan.harmonic.isClash, false);
  assert.notEqual(plan.profile, 'TENSION_EXIT', 'Atonal neutral pair should not trigger clash TENSION_EXIT');
}

// ============================================================================
// TEST 5: SSM Checkerboard Phrase Map (INTRO/DROP/BREAKDOWN/OUTRO) + vocalMidDensity
// ============================================================================
{
  const bpm = 128;
  const beatSec = 60 / bpm;
  const barSec = beatSec * 4;
  const totalBars = 32;
  const durSec = totalBars * barSec;
  const pcm = new Float32Array(Math.floor(SR * durSec));
  const rand = deterministicNoise(777);

  for (let bar = 0; bar < totalBars; bar++) {
    const barStart = bar * barSec;
    const barEnd = barStart + barSec;

    if (bar < 8) {
      // Bars 0–7: INTRO (sparse light kick + crisp hi-hats, ZERO vocal/mid density)
      for (let b = 0; b < 4; b++) {
        addKick(pcm, Math.round((barStart + b * beatSec) * SR), SR, 0.26);
        addHiHat(pcm, Math.round((barStart + (b + 0.5) * beatSec) * SR), SR, rand, 0.14);
      }
    } else if (bar < 16) {
      // Bars 8–15: DROP 1 (heavy kick + dense tonal 900Hz/1450Hz vocal-mid lead!)
      for (let b = 0; b < 4; b++) {
        addKick(pcm, Math.round((barStart + b * beatSec) * SR), SR, 0.90);
        addHiHat(pcm, Math.round((barStart + (b + 0.5) * beatSec) * SR), SR, rand, 0.22);
      }
      addChordSpan(pcm, barStart, barEnd, SR, [880, 1320], 0.52);
    } else if (bar < 24) {
      // Bars 16–23: BREAKDOWN (kickless atmospheric pause — strong novelty at Bar 16 & Bar 24)
      addChordSpan(pcm, barStart, barEnd, SR, [440, 523.25], 0.10);
    } else if (bar < 28) {
      // Bars 24–27: DROP 2 (heavy sub-bass return, clean instrumental groove)
      for (let b = 0; b < 4; b++) {
        addKick(pcm, Math.round((barStart + b * beatSec) * SR), SR, 0.92);
        addHiHat(pcm, Math.round((barStart + (b + 0.5) * beatSec) * SR), SR, rand, 0.25);
      }
    } else {
      // Bars 28–31: OUTRO (sparse wind-down)
      for (let b = 0; b < 4; b++) {
        addKick(pcm, Math.round((barStart + b * beatSec) * SR), SR, 0.24);
      }
    }
  }

  const res = runUnifiedTrackAnalysis(pcm, pcm, SR, durSec);
  const segTypes = new Set(res.structureSegments.map((s) => s.type));
  assert.ok(segTypes.has('intro'), `Expected 'intro' in phrase map, got ${Array.from(segTypes).join(',')}`);
  assert.ok(segTypes.has('drop'), `Expected 'drop' in phrase map, got ${Array.from(segTypes).join(',')}`);
  assert.ok(segTypes.has('breakdown'), `Expected 'breakdown' in phrase map, got ${Array.from(segTypes).join(',')}`);
  assert.ok(segTypes.has('outro'), `Expected 'outro' in phrase map, got ${Array.from(segTypes).join(',')}`);

  // Verify SSM checkerboard novelty clearly peaks around structural boundary Bar 16 (drop -> breakdown)
  const novNearBreak = Math.max(res.barNovelty[15] ?? 0, res.barNovelty[16] ?? 0, res.barNovelty[17] ?? 0);
  assert.ok(novNearBreak >= 0.45, `Expected strong SSM novelty near breakdown boundary, got ${novNearBreak}`);

  // Verify vocalMidDensity cleanly separates dense tonal mid bars (8–15) from instrumental intro (0–7)
  let introVocalAvg = 0;
  for (let b = 1; b < 7; b++) introVocalAvg += res.vocalMidDensity[b];
  introVocalAvg /= 6;

  let vocalDropAvg = 0;
  for (let b = 9; b < 15; b++) vocalDropAvg += res.vocalMidDensity[b];
  vocalDropAvg /= 6;

  assert.equal(res.vocalMidDensity, res.barVocal, 'vocalMidDensity and barVocal must share zero-copy buffer');
  assert.ok(introVocalAvg < 0.28, `Instrumental intro vocalMidDensity should be < 0.28, got ${introVocalAvg.toFixed(3)}`);
  assert.ok(vocalDropAvg > 0.50, `Dense mid/vocal section vocalMidDensity should be > 0.50, got ${vocalDropAvg.toFixed(3)}`);
  assert.ok(vocalDropAvg > introVocalAvg * 2.2, 'vocalMidDensity contrast ratio must be >= 2.2x');
}

// ============================================================================
// TEST 6: IndexedDB Cache Schema Versioning (analysisSchemaVersion invalidation)
// ============================================================================
{
  const pcm = new Float32Array(SR * 4);
  addChordSpan(pcm, 0, 4, SR, [261.63, 329.63, 392.0], 0.5);
  const fresh = runUnifiedTrackAnalysis(pcm, pcm, SR, 4);

  const stored = serializeAnalysisRecord('sig_test_v6', fresh);
  assert.equal(stored.analysisSchemaVersion, ANALYSIS_SCHEMA_VERSION);
  assert.equal(stored.version, ANALYSIS_SCHEMA_VERSION);

  const restored = deserializeAnalysisRecord(stored);
  assert.ok(restored !== null, 'Current schema record must deserialize cleanly');
  if (!restored) throw new Error('Current schema record failed to deserialize');
  assert.equal(restored.analysisSchemaVersion, ANALYSIS_SCHEMA_VERSION);
  assert.equal(restored.camelotKey, fresh.camelotKey);
  assert.equal(restored.chromaProfile.length, 12);
  assert.equal(restored.barCentroid.length, fresh.barCentroid.length);
  assert.equal(restored.barNovelty.length, fresh.barNovelty.length);
  assert.equal(restored.vocalMidDensity, restored.barVocal);

  // Legacy schema v5 record MUST return null (forcing safe recalculation without throwing)
  const legacyV5: Partial<StoredAnalysisRecord> = {
    ...stored,
    version: 5,
    analysisSchemaVersion: 5,
  };
  assert.equal(deserializeAnalysisRecord(legacyV5), null, 'Outdated schema v5 record must invalidate cleanly');

  // Legacy record without analysisSchemaVersion field MUST also return null
  const legacyNoField: Partial<StoredAnalysisRecord> = {
    ...stored,
    analysisSchemaVersion: undefined,
  };
  assert.equal(deserializeAnalysisRecord(legacyNoField), null, 'Missing analysisSchemaVersion must invalidate cleanly');
}

console.log('ALL_STEP5_INVARIANTS_PASSED');
