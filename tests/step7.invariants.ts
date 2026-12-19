import assert from 'node:assert/strict';
import {
  ANALYSIS_SCHEMA_VERSION,
  type UnifiedTrackAnalysis,
} from '../src/audio/dsp/trackAnalysisCore';
import {
  planTransition,
  type PlannerTrackSnapshot,
} from '../src/automix/TransitionPlanner';
import {
  evaluateTransitionProfileFrame,
  interpolateVocalPocketDb,
  type TransitionControlFrame,
} from '../src/automix/TransitionProfiles';
import {
  buildCrossfadedLoopBuffer,
  planSafetyPhraseLoop,
} from '../src/automix/SafetyPhraseLoop';
import {
  scoreSmartOrderRoute,
  sortQueueSmartOrder,
  type SmartOrderAnchor,
  type SortableTrackItem,
} from '../src/automix/SmartQueueSorter';
import type { StructureSegment } from '../src/types';

function makeSyntheticAnalysis(opts: {
  bpm?: number;
  totalBars?: number;
  camelotKey?: string;
  keyConfidence?: number;
  vocalByBar: (bar: number) => number;
  bassByBar: (bar: number) => number;
  energyByBar: (bar: number) => number;
  segments: StructureSegment[];
  fadeOutStartBar?: number;
}): UnifiedTrackAnalysis {
  const bpm = opts.bpm ?? 126;
  const totalBars = opts.totalBars ?? 96;
  const barSec = (60 / bpm) * 4;
  const durationSec = totalBars * barSec;

  const barEnergy = new Float32Array(totalBars);
  const barBass = new Float32Array(totalBars);
  const barVocal = new Float32Array(totalBars);
  const vocalMidDensity = new Float32Array(totalBars);
  const barCentroid = new Float32Array(totalBars);
  const barNovelty = new Float32Array(totalBars);

  let eSum = 0;
  let vSum = 0;
  let bSum = 0;
  for (let b = 0; b < totalBars; b++) {
    const e = opts.energyByBar(b);
    const ba = opts.bassByBar(b);
    const v = opts.vocalByBar(b);
    barEnergy[b] = e;
    barBass[b] = ba;
    barVocal[b] = v;
    vocalMidDensity[b] = v;
    barCentroid[b] = 0.45;
    barNovelty[b] = 0.1;
    eSum += e;
    vSum += v;
    bSum += ba;
  }

  const avgEnergy = eSum / totalBars;
  const fadeOutStartSec =
    opts.fadeOutStartBar !== undefined ? opts.fadeOutStartBar * barSec : durationSec * 0.92;

  return {
    version: ANALYSIS_SCHEMA_VERSION,
    analysisSchemaVersion: ANALYSIS_SCHEMA_VERSION,
    bpm,
    bpmConfidence: 0.94,
    beatPhaseDriftMs: 0.4,
    barDurationSec: barSec,
    firstDownbeatSec: 0,
    fadeOutStartSec,
    durationSec,
    musicalKey: 'A minor',
    camelotKey: opts.camelotKey ?? '8A',
    keyConfidence: opts.keyConfidence ?? 0.88,
    chromaProfile: new Float32Array(12),
    integratedLufs: -9.5,
    rmsDbfs: -10.5,
    truePeakDbtp: -0.6,
    autoGainDb: -4.5,
    vocalPresence: vSum / totalBars,
    subEnergy: bSum / totalBars,
    energyTag: avgEnergy > 0.7 ? 'HIGH' : 'MID',
    bandProfile: { low: bSum / totalBars, mid: vSum / totalBars, high: 0.45, full: avgEnergy },
    phraseMarkers: [],
    structureSegments: opts.segments,
    barEnergy,
    barBass,
    barVocal,
    vocalMidDensity,
    barCentroid,
    barNovelty,
    spectral: {
      bins: 16,
      low: new Float32Array(16),
      mid: new Float32Array(16),
      high: new Float32Array(16),
      peak: new Float32Array(16),
      avgEnergy,
      energyTag: avgEnergy > 0.7 ? 'HIGH' : 'MID',
      duration: durationSec,
    },
  };
}

function makeSnapshot(
  analysis: UnifiedTrackAnalysis,
  overrides: Partial<PlannerTrackSnapshot> = {}
): PlannerTrackSnapshot {
  return {
    analysis,
    bpm: analysis.bpm,
    originalBpm: analysis.bpm,
    camelotKey: analysis.camelotKey,
    durationSec: analysis.durationSec,
    currentTimeSec: 0,
    isPlaying: false,
    beatGridOffsetSec: analysis.firstDownbeatSec,
    energy: analysis.bandProfile.full,
    vocalPresence: analysis.vocalPresence,
    subEnergy: analysis.subEnergy,
    mixInSec: 0,
    mixOutSec: analysis.durationSec * 0.75,
    bpmConfidence: analysis.bpmConfidence,
    keyConfidence: analysis.keyConfidence,
    ...overrides,
  };
}

function makeEmptyFrame(): TransitionControlFrame {
  return {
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
}

// ============================================================================
// 1. VOCAL-AWARE EQ SCULPTING: ±4/±8 BAR PHRASE SHIFT + DYNAMIC 3-6 dB POCKET
// ============================================================================
{
  const barSec = (60 / 126) * 4;

  // Case 1A: Outgoing track has dense vocals on nominal Outro bars 64..71,
  // clean instrumental on bars 72..87 (shift +8) and 56..63. Incoming track has vocals on bars 0..7
  // and clean groove on bars 8..23. Planner must shift onto a clean non-clashing window!
  const outAnalysis = makeSyntheticAnalysis({
    bpm: 126,
    totalBars: 96,
    camelotKey: '8A',
    vocalByBar: (b) => (b >= 64 && b < 72 ? 0.86 : 0.14),
    bassByBar: (b) => (b < 76 ? 0.72 : 0.45),
    energyByBar: (b) => (b < 72 ? 0.74 : 0.52),
    segments: [
      { startBar: 0, endBar: 16, startSec: 0, endSec: 16 * barSec, type: 'intro', energy: 0.45, vocalDensity: 0.14, bassDensity: 0.5 },
      { startBar: 16, endBar: 64, startSec: 16 * barSec, endSec: 64 * barSec, type: 'drop', energy: 0.78, vocalDensity: 0.25, bassDensity: 0.78 },
      { startBar: 64, endBar: 96, startSec: 64 * barSec, endSec: 96 * barSec, type: 'outro', energy: 0.52, vocalDensity: 0.35, bassDensity: 0.5 },
    ],
  });

  const inAnalysis = makeSyntheticAnalysis({
    bpm: 126,
    totalBars: 96,
    camelotKey: '8A',
    vocalByBar: (b) => (b < 8 ? 0.84 : 0.15),
    bassByBar: (b) => (b < 16 ? 0.35 : 0.82),
    energyByBar: (b) => (b < 16 ? 0.52 : 0.78),
    segments: [
      { startBar: 0, endBar: 16, startSec: 0, endSec: 16 * barSec, type: 'intro', energy: 0.5, vocalDensity: 0.45, bassDensity: 0.35 },
      { startBar: 16, endBar: 72, startSec: 16 * barSec, endSec: 72 * barSec, type: 'drop', energy: 0.8, vocalDensity: 0.18, bassDensity: 0.82 },
      { startBar: 72, endBar: 96, startSec: 72 * barSec, endSec: 96 * barSec, type: 'outro', energy: 0.45, vocalDensity: 0.15, bassDensity: 0.45 },
    ],
  });

  const shiftPlan = planTransition(makeSnapshot(outAnalysis), makeSnapshot(inAnalysis), 'CLUB_SWAP');
  assert.equal(
    shiftPlan.cuePlan.vocalClashAvoided,
    true,
    'Planner must shift Mix-Out/Mix-In onto a clean non-clashing phrase when vocal clash is avoidable'
  );
  assert.ok(
    shiftPlan.cuePlan.avgDualVocalOverlap < 0.25,
    `Shifted window dual vocal overlap must be low, got ${shiftPlan.cuePlan.avgDualVocalOverlap}`
  );
  assert.equal(
    shiftPlan.cuePlan.mixOutBar % 4,
    0,
    `Shifted mixOutBar must remain on Bar-1 4-bar phrase boundary, got ${shiftPlan.cuePlan.mixOutBar}`
  );
  assert.equal(
    shiftPlan.cuePlan.mixInBar % 4,
    0,
    `Shifted mixInBar must remain on Bar-1 4-bar phrase boundary, got ${shiftPlan.cuePlan.mixInBar}`
  );

  // Strict determinism check: identical input -> identical plan
  const shiftPlanRepeat = planTransition(makeSnapshot(outAnalysis), makeSnapshot(inAnalysis), 'CLUB_SWAP');
  assert.deepEqual(
    shiftPlanRepeat,
    shiftPlan,
    'TransitionPlanner V2 must be 100% deterministic across repeated invocations'
  );

  // Case 1B: Unavoidable dual vocals across bars 4..11 of the transition window ->
  // must activate dynamic 3–6 dB Mid-pocket strictly on clashing bars and 0 dB on clean bars!
  const denseVocalOut = makeSyntheticAnalysis({
    bpm: 126,
    totalBars: 96,
    camelotKey: '8A',
    vocalByBar: () => 0.78, // Continuous vocal throughout outro
    bassByBar: () => 0.65,
    energyByBar: () => 0.68,
    segments: [
      { startBar: 0, endBar: 64, startSec: 0, endSec: 64 * barSec, type: 'drop', energy: 0.72, vocalDensity: 0.78, bassDensity: 0.7 },
      { startBar: 64, endBar: 96, startSec: 64 * barSec, endSec: 96 * barSec, type: 'outro', energy: 0.62, vocalDensity: 0.78, bassDensity: 0.6 },
    ],
  });

  const selectiveVocalIn = makeSyntheticAnalysis({
    bpm: 126,
    totalBars: 96,
    camelotKey: '8A',
    // Incoming track has vocals ONLY on bars [4..11] modulo 16 -> unavoidable clash on those exact bars, clean on [0..3]
    vocalByBar: (b) => {
      const m = b % 16;
      return m >= 4 && m < 12 ? 0.85 : 0.12;
    },
    bassByBar: (b) => (b < 8 ? 0.3 : 0.8),
    energyByBar: (b) => (b < 8 ? 0.55 : 0.76),
    segments: [
      { startBar: 0, endBar: 16, startSec: 0, endSec: 16 * barSec, type: 'intro', energy: 0.58, vocalDensity: 0.52, bassDensity: 0.45 },
      { startBar: 16, endBar: 72, startSec: 16 * barSec, endSec: 72 * barSec, type: 'drop', energy: 0.78, vocalDensity: 0.52, bassDensity: 0.8 },
      { startBar: 72, endBar: 96, startSec: 72 * barSec, endSec: 96 * barSec, type: 'outro', energy: 0.48, vocalDensity: 0.2, bassDensity: 0.45 },
    ],
  });

  const pocketPlan = planTransition(
    makeSnapshot(denseVocalOut),
    makeSnapshot(selectiveVocalIn),
    'CLUB_SWAP'
  );
  assert.equal(pocketPlan.dynamicVocalPocketActive, true, 'Unavoidable vocal overlap must activate dynamic Mid-pocket');
  assert.ok(
    pocketPlan.maxVocalPocketDb >= 3.0 && pocketPlan.maxVocalPocketDb <= 6.0,
    `Dynamic vocal Mid-pocket cut must stay within 3..6 dB, got ${pocketPlan.maxVocalPocketDb} dB`
  );

  // Verify exact bar-level selectivity (pocket applies ONLY on clashing bars, 0 dB on clean bars)
  const cleanIdx = pocketPlan.vocalPocketDb.findIndex((v) => v === 0);
  const clashIdx = pocketPlan.vocalPocketDb.findIndex((v) => v <= -3.0 && v >= -6.0);
  assert.ok(cleanIdx >= 0, 'Clean instrumental bars must receive 0 dB dynamic vocal pocket');
  assert.ok(clashIdx >= 0, 'Vocal overlap bars must receive -3..-6 dB dynamic vocal pocket');

  // Verify TransitionProfiles applies pocket cleanly to outgoing srcMidDb
  const fClean = makeEmptyFrame();
  const fClash = makeEmptyFrame();
  const clashProgress = (clashIdx + 0.5) / pocketPlan.transitionBars;
  const swapFrac = pocketPlan.bassSwapBar / pocketPlan.transitionBars;
  const clashPocketDb = interpolateVocalPocketDb(pocketPlan.vocalPocketDb, clashIdx + 0.5);
  assert.ok(clashPocketDb <= -3.0 && clashPocketDb >= -6.0, `Interpolated pocket must be in [-6,-3] dB, got ${clashPocketDb}`);
  evaluateTransitionProfileFrame('CLUB_SWAP', clashProgress, swapFrac, 0, fClean, 0, pocketPlan.transitionBars);
  evaluateTransitionProfileFrame('CLUB_SWAP', clashProgress, swapFrac, 0, fClash, clashPocketDb, pocketPlan.transitionBars);
  assert.ok(
    fClash.srcMidDb <= fClean.srcMidDb - 2.9,
    `Dynamic vocal pocket must attenuate outgoing srcMidDb by >= 3 dB (clean=${fClean.srcMidDb}, clash=${fClash.srcMidDb})`
  );
}

// ============================================================================
// 2. ADAPTIVE BASS SWAP (REAL INCOMING DROP/BASS) + CLUB_SWAP PRE-SWAP HPF LIFT
// ============================================================================
{
  const barSec = (60 / 128) * 4;

  // Outgoing track plays steady drop until bar 76, then eases into outro
  const outTrack = makeSyntheticAnalysis({
    bpm: 128,
    totalBars: 96,
    camelotKey: '9A',
    vocalByBar: () => 0.15,
    bassByBar: (b) => (b < 76 ? 0.78 : 0.42),
    energyByBar: (b) => (b < 76 ? 0.78 : 0.48),
    segments: [
      { startBar: 0, endBar: 16, startSec: 0, endSec: 16 * barSec, type: 'intro', energy: 0.45, vocalDensity: 0.15, bassDensity: 0.4 },
      { startBar: 16, endBar: 76, startSec: 16 * barSec, endSec: 76 * barSec, type: 'drop', energy: 0.78, vocalDensity: 0.15, bassDensity: 0.78 },
      { startBar: 76, endBar: 96, startSec: 76 * barSec, endSec: 96 * barSec, type: 'outro', energy: 0.48, vocalDensity: 0.15, bassDensity: 0.42 },
    ],
  });

  // Incoming track has a 12-bar bassless intro (barBass=0.14), then FULL BASS DROP strictly at Bar 12!
  const inLateBass = makeSyntheticAnalysis({
    bpm: 128,
    totalBars: 96,
    camelotKey: '9A',
    vocalByBar: () => 0.15,
    bassByBar: (b) => (b < 12 ? 0.14 : 0.90),
    energyByBar: (b) => (b < 12 ? 0.36 : 0.86),
    segments: [
      { startBar: 0, endBar: 12, startSec: 0, endSec: 12 * barSec, type: 'intro', energy: 0.36, vocalDensity: 0.15, bassDensity: 0.14 },
      { startBar: 12, endBar: 72, startSec: 12 * barSec, endSec: 72 * barSec, type: 'drop', energy: 0.86, vocalDensity: 0.15, bassDensity: 0.90 },
      { startBar: 72, endBar: 96, startSec: 72 * barSec, endSec: 96 * barSec, type: 'outro', energy: 0.42, vocalDensity: 0.15, bassDensity: 0.42 },
    ],
  });

  const adaptiveClubPlan = planTransition(
    makeSnapshot(outTrack),
    makeSnapshot(inLateBass),
    'CLUB_SWAP'
  );
  const expectedDropOffset = 12 - adaptiveClubPlan.cuePlan.mixInBar;
  assert.equal(
    adaptiveClubPlan.bassSwapBar,
    expectedDropOffset,
    `CLUB_SWAP bassSwapBar must lock to real incoming Drop/full-bass Bar 1 (${expectedDropOffset}), got ${adaptiveClubPlan.bassSwapBar}`
  );
  assert.equal(adaptiveClubPlan.bassSwapBar % 4, 0, 'Adaptive bassSwapBar must lie on a Bar-1 4-bar boundary');

  // Verify subtle pre-Bass-Swap CLUB_SWAP HPF tension micro-lift (30Hz -> 95Hz) & clean Bar-1 reset to 20Hz!
  const fPreFar = makeEmptyFrame();
  const fPreMid = makeEmptyFrame();
  const fPrePeak = makeEmptyFrame();
  const fOnSwap = makeEmptyFrame();
  const swapFrac = 0.5; // Bar 9 on 16B (pre-lift spans Bars 7..8 => p in [0.375, 0.50))

  evaluateTransitionProfileFrame('CLUB_SWAP', 0.25, swapFrac, 0, fPreFar, 0, 16);
  evaluateTransitionProfileFrame('CLUB_SWAP', 0.4375, swapFrac, 0, fPreMid, 0, 16);
  evaluateTransitionProfileFrame('CLUB_SWAP', 0.495, swapFrac, 0, fPrePeak, 0, 16);
  evaluateTransitionProfileFrame('CLUB_SWAP', 0.50, swapFrac, 0, fOnSwap, 0, 16);

  assert.equal(fPreFar.srcFilter01, 0.5, 'Far before Bass Swap, outgoing filter must remain flat (0.5)');
  assert.ok(
    fPreMid.srcPreSwapHpfHz >= 45 && fPreMid.srcPreSwapHpfHz <= 80 && fPreMid.srcFilter01 > 0.525,
    `Midway through pre-swap tension window, HPF must gently lift (got ${fPreMid.srcPreSwapHpfHz} Hz)`
  );
  assert.ok(
    fPrePeak.srcPreSwapHpfHz >= 85 && fPrePeak.srcPreSwapHpfHz <= 96,
    `Right before Bar-1 swap, HPF micro-lift must peak near 95 Hz (got ${fPrePeak.srcPreSwapHpfHz} Hz)`
  );
  assert.equal(fOnSwap.srcPreSwapHpfHz, 20, 'At exact Bar-1 Bass Swap beat, pre-swap HPF lift must reset cleanly to flat (20 Hz)');
  assert.equal(fOnSwap.srcFilter01, 0.5, 'At exact Bar-1 Bass Swap beat, outgoing bipolar filter must reset cleanly to 0.5');
}

// ============================================================================
// 3. SAFETY PHRASE LOOP ON SHORT/ABRUPT OUTRO + CLICK-FREE SEAM CROSSFADE
// ============================================================================
{
  const bpm = 125;
  const barSec = (60 / bpm) * 4;
  // Track with abrupt outro: total 64 bars, live playhead at bar 56 (only 8 bars left -> short by 8 bars for a 16B blend!),
  // bars 52..55 are dense vocal (0.88), bars 56..59 are clean instrumental (0.12), bars 60..63 are vocal again (0.85).
  const abruptOut = makeSyntheticAnalysis({
    bpm,
    totalBars: 64,
    camelotKey: '8A',
    vocalByBar: (b) => (b >= 56 && b < 60 ? 0.12 : 0.85),
    bassByBar: () => 0.65,
    energyByBar: () => 0.68,
    fadeOutStartBar: 63,
    segments: [
      { startBar: 0, endBar: 56, startSec: 0, endSec: 56 * barSec, type: 'drop', energy: 0.72, vocalDensity: 0.85, bassDensity: 0.7 },
      { startBar: 56, endBar: 64, startSec: 56 * barSec, endSec: 64 * barSec, type: 'outro', energy: 0.65, vocalDensity: 0.45, bassDensity: 0.62 },
    ],
  });

  const snapAbrupt = makeSnapshot(abruptOut, {
    isPlaying: true,
    currentTimeSec: 56 * barSec,
    mixOutSec: 56 * barSec,
  });

  const loopPlan = planSafetyPhraseLoop(snapAbrupt, 56, 56 * barSec, 16);
  assert.equal(loopPlan.required, true, 'Short/abrupt outro missing 8 bars must require Safety Phrase Loop');
  assert.equal(loopPlan.loopBars, 4, 'Safety Phrase Loop must select a 4-bar phrase');
  assert.equal(loopPlan.loopBeats, 16, 'Safety Phrase Loop must be 16 beats');
  assert.equal(
    loopPlan.loopStartBar,
    56,
    `Safety Phrase Loop must select the clean instrumental bars 56..59 (got bar ${loopPlan.loopStartBar})`
  );
  assert.ok(
    loopPlan.avgVocalDensity < 0.25,
    `Safety Phrase Loop must avoid vocal bars (avgVocalDensity=${loopPlan.avgVocalDensity})`
  );

  // Verify click-free crossfaded loop seam eliminates step discontinuity!
  const sr = 44100;
  const totalSec = 14.0;
  const len = Math.floor(sr * totalSec);
  const srcL = new Float32Array(len);
  const srcR = new Float32Array(len);
  const loopStartSec = 2.0;
  const loopLenSec = 4 * barSec; // 4 bars @ 125 BPM = 7.68s
  const loopEndSec = loopStartSec + loopLenSec;
  // Exact half-integer cycle frequencies over loopLenSec produce a true worst-case 180° opposite-polarity click!
  const f1 = 870.5 / loopLenSec;
  const f2 = 2280.5 / loopLenSec;
  for (let i = 0; i < len; i++) {
    const t = i / sr;
    srcL[i] = 0.5 * Math.cos(2 * Math.PI * f1 * (t - loopStartSec)) + 0.3 * Math.cos(2 * Math.PI * f2 * (t - loopStartSec));
    srcR[i] = 0.5 * Math.cos(2 * Math.PI * f1 * (t - loopStartSec) + 0.25) + 0.3 * Math.cos(2 * Math.PI * f2 * (t - loopStartSec));
  }

  const rawStart = Math.round(loopStartSec * sr);
  const rawEnd = Math.round(loopEndSec * sr);
  const rawSeamJumpL = Math.abs(srcL[rawEnd - 1] - srcL[rawStart]);
  const rawSeamJumpR = Math.abs(srcR[rawEnd - 1] - srcR[rawStart]);
  assert.ok(
    rawSeamJumpL > 0.8 && rawSeamJumpR > 0.8,
    `Test signal must have a real worst-case raw seam discontinuity (>0.8) before crossfading (L=${rawSeamJumpL}, R=${rawSeamJumpR})`
  );

  const baked = buildCrossfadedLoopBuffer([srcL, srcR], sr, loopStartSec, loopEndSec, 18);
  assert.equal(baked.channels.length, 2);
  assert.ok(baked.crossfadeSamples >= 400, 'Crossfade window should be ~18ms (~794 samples @ 44.1kHz)');
  const bakedL = baked.channels[0];
  const bakedR = baked.channels[1];
  const bakedJumpL = Math.abs(bakedL[bakedL.length - 1] - bakedL[0]);
  const bakedJumpR = Math.abs(bakedR[bakedR.length - 1] - bakedR[0]);
  assert.ok(
    bakedJumpL < 0.04 && bakedJumpR < 0.04,
    `Crossfaded loop seam must be click-free (< 0.04 amplitude step), got L=${bakedJumpL.toFixed(4)}, R=${bakedJumpR.toFixed(4)}`
  );
}

// ============================================================================
// 4. SMART ORDER V2: GLOBAL ROUTE OPTIMIZATION (24-TRACK & 200-TRACK BENCHMARK)
// ============================================================================
{
  // Deterministic LCG PRNG for reproducible "random" shuffle baseline (zero Math.random!)
  let seed = 0x1337c0de;
  const nextRand = (): number => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 0x100000000;
  };

  const camelotWheel = [
    '7A', '8A', '8B', '9A', '9B', '10A', '10B', '11A', '12A', '1A', '2A', '3A',
    '4A', '5A', '6A', '7B', '11B', '12B', '1B', '2B', '3B', '4B', '5B', '6B',
  ];

  const playlist24: SortableTrackItem[] = [];
  for (let i = 0; i < 24; i++) {
    // Mix of normal house/techno (120..134), a half-time 64 BPM breakbeat, and 2 atonal percussive tools
    const isHalfTime = i === 7;
    const isAtonal = i === 14 || i === 21;
    playlist24.push({
      id: `trk_${i}`,
      origIndex: i,
      bpm: isHalfTime ? 64 : 120 + (i % 15),
      energy: Number((0.34 + ((i * 7) % 24) * 0.025).toFixed(2)),
      camelotKey: camelotWheel[(i * 5) % camelotWheel.length],
      keyConfidence: isAtonal ? 0.18 : 0.85,
    });
  }

  // Deterministic random shuffle of the 24-track playlist
  const shuffled24 = playlist24.slice();
  for (let i = shuffled24.length - 1; i > 0; i--) {
    const j = Math.floor(nextRand() * (i + 1));
    const tmp = shuffled24[i];
    shuffled24[i] = shuffled24[j];
    shuffled24[j] = tmp;
  }

  const anchor: SmartOrderAnchor = {
    bpm: 122,
    energy: 0.42,
    camelotKey: '8A',
    keyConfidence: 0.9,
  };

  const randomScore = scoreSmartOrderRoute(shuffled24, anchor);
  const smart24 = sortQueueSmartOrder(shuffled24, anchor);
  const smartScore = scoreSmartOrderRoute(smart24, anchor);

  assert.equal(smart24.length, shuffled24.length, 'Smart Order V2 must preserve exact track count');
  assert.equal(new Set(smart24.map((t) => t.id)).size, 24, 'Smart Order V2 must contain zero duplicates');
  assert.ok(
    smartScore.totalCost < randomScore.totalCost * 0.65,
    `Smart Order V2 must cut total set cost by >35% vs random order (smart=${smartScore.totalCost}, random=${randomScore.totalCost})`
  );
  assert.ok(
    smartScore.qualityScore > randomScore.qualityScore + 15,
    `Smart Order V2 qualityScore must beat random by >15 pts (smart=${smartScore.qualityScore}, random=${randomScore.qualityScore})`
  );
  assert.ok(
    smartScore.harmonicCost < randomScore.harmonicCost,
    `Smart Order V2 must reduce harmonic clashes (smart=${smartScore.harmonicCost}, random=${randomScore.harmonicCost})`
  );
  assert.ok(
    smartScore.bpmCost < randomScore.bpmCost,
    `Smart Order V2 must reduce BPM jumps (smart=${smartScore.bpmCost}, random=${randomScore.bpmCost})`
  );
  assert.ok(
    smartScore.energyArcCost < randomScore.energyArcCost,
    `Smart Order V2 must improve set dramaturgy energy arc (smart=${smartScore.energyArcCost}, random=${randomScore.energyArcCost})`
  );

  // Strict determinism check on Smart Order V2
  const smart24Repeat = sortQueueSmartOrder(shuffled24, anchor);
  assert.deepEqual(
    smart24Repeat.map((t) => t.id),
    smart24.map((t) => t.id),
    'Smart Order V2 must be 100% deterministic'
  );

  // 200-track stress & speed benchmark (must be fast & strictly improve global score)
  const playlist200: SortableTrackItem[] = [];
  for (let i = 0; i < 200; i++) {
    const num = ((i * 7) % 12) + 1;
    const mode = i % 3 === 0 ? 'B' : 'A';
    playlist200.push({
      id: `big_${i}`,
      origIndex: i,
      bpm: 118 + Math.floor(nextRand() * 22),
      energy: Number((0.3 + nextRand() * 0.68).toFixed(2)),
      camelotKey: `${num}${mode}`,
      keyConfidence: i % 19 === 0 ? 0.2 : 0.86,
    });
  }

  const raw200Score = scoreSmartOrderRoute(playlist200, anchor);
  const t0 = performance.now();
  const smart200 = sortQueueSmartOrder(playlist200, anchor);
  const elapsedMs = performance.now() - t0;
  const smart200Score = scoreSmartOrderRoute(smart200, anchor);

  assert.equal(smart200.length, 200);
  assert.equal(new Set(smart200.map((t) => t.id)).size, 200);
  assert.ok(
    elapsedMs < 600,
    `Smart Order V2 for 200 tracks must complete instantaneously (<600ms), took ${elapsedMs.toFixed(1)}ms`
  );
  assert.ok(
    smart200Score.totalCost < raw200Score.totalCost * 0.55,
    `Smart Order V2 on 200 tracks must slash total cost by >45% (smart=${smart200Score.totalCost}, raw=${raw200Score.totalCost})`
  );
}

console.log('ALL_STEP7_INVARIANTS_PASSED');
