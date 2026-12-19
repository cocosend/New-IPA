import assert from 'node:assert/strict';
import {
  evaluateLr4ThreeBandResponse,
  ISOLATOR_CROSSOVER_LOW_MID_HZ,
  ISOLATOR_CROSSOVER_MID_HIGH_HZ,
  Lr4ThreeBandIsolatorProcessor,
} from '../src/audio/dsp/lr4IsolatorDsp';
import {
  applyClubSoftClip,
  MASTER_CEILING_MINUS_0_5_DBFS,
  MasterBusDspCore,
  type MasterBlockMetrics,
  type MasterBusParams,
} from '../src/audio/dsp/masterBusDsp';
import {
  computeBeatPhaseErrorMs,
  PHASE_SERVO_ENGAGE_MS,
  PHASE_SERVO_MAX_TRIM,
  PHASE_SERVO_RELEASE_MS,
  PhaseLockServo,
} from '../src/automix/PhaseLockServo';

// ============================================================================
// TEST 1: Phase-Coherent 24 dB/oct Linkwitz-Riley (LR4) 3-Band Isolator
// ============================================================================
{
  for (const sr of [44100, 48000]) {
    let maxDevDb = 0;
    // Sweep 96 log-spaced frequencies across 20 Hz - 20 kHz + exact crossover frequencies
    const testFreqs: number[] = [
      20,
      50,
      100,
      ISOLATOR_CROSSOVER_LOW_MID_HZ,
      500,
      1000,
      ISOLATOR_CROSSOVER_MID_HIGH_HZ,
      5000,
      10000,
      18000,
      20000,
    ];
    for (let i = 0; i < 85; i++) {
      const f = 20 * Math.pow(1000, i / 84);
      testFreqs.push(f);
    }

    for (const freqHz of testFreqs) {
      const r = evaluateLr4ThreeBandResponse(freqHz, sr, 1.0, 1.0, 1.0);
      const dev = Math.abs(r.sumMagDb);
      if (dev > maxDevDb) maxDevDb = dev;
      assert.ok(
        dev <= 0.2,
        `LR4 unity sum deviated at ${freqHz.toFixed(1)}Hz (${sr}Hz): ${r.sumMagDb.toFixed(4)} dB`
      );
    }
    assert.ok(maxDevDb <= 0.02, `Expected ultra-flat LR4 magnitude <= 0.02 dB, got ${maxDevDb.toFixed(5)} dB`);

    // Verify exact -6.02 dB Linkwitz-Riley crossover points at 250 Hz and 2500 Hz
    const atLowMid = evaluateLr4ThreeBandResponse(ISOLATOR_CROSSOVER_LOW_MID_HZ, sr);
    assert.ok(
      Math.abs(atLowMid.lowMagDb - -6.0206) <= 0.08,
      `Low band at 250 Hz must be -6.02 dB, got ${atLowMid.lowMagDb.toFixed(3)} dB`
    );
    assert.ok(
      Math.abs(atLowMid.midMagDb - -6.0206) <= 0.12,
      `Mid band at 250 Hz must be -6.02 dB, got ${atLowMid.midMagDb.toFixed(3)} dB`
    );

    const atMidHigh = evaluateLr4ThreeBandResponse(ISOLATOR_CROSSOVER_MID_HIGH_HZ, sr);
    assert.ok(
      Math.abs(atMidHigh.midMagDb - -6.0206) <= 0.12,
      `Mid band at 2500 Hz must be -6.02 dB, got ${atMidHigh.midMagDb.toFixed(3)} dB`
    );
    assert.ok(
      Math.abs(atMidHigh.highMagDb - -6.0206) <= 0.12,
      `High band at 2500 Hz must be -6.02 dB, got ${atMidHigh.highMagDb.toFixed(3)} dB`
    );

    // Verify 24 dB/oct stopband roll-off slope (1 octave apart well into stopband)
    const low500 = evaluateLr4ThreeBandResponse(500, sr);
    const low1000 = evaluateLr4ThreeBandResponse(1000, sr);
    const lowSlopeDbPerOct = low500.lowMagDb - low1000.lowMagDb;
    assert.ok(
      lowSlopeDbPerOct >= 22.5,
      `Expected LR4 24 dB/oct slope on Low band, got ${lowSlopeDbPerOct.toFixed(2)} dB/oct`
    );

    // Verify surgical -∞ dB Low kill removes 50 Hz sub-bass cleanly while keeping 1 kHz & 8 kHz intact
    const killedSub50 = evaluateLr4ThreeBandResponse(50, sr, 0.0, 1.0, 1.0);
    const killedMid1k = evaluateLr4ThreeBandResponse(1000, sr, 0.0, 1.0, 1.0);
    const killedHigh8k = evaluateLr4ThreeBandResponse(8000, sr, 0.0, 1.0, 1.0);
    assert.ok(
      killedSub50.sumMagDb <= -50,
      `Low kill at 50 Hz must achieve >50 dB surgical cut, got ${killedSub50.sumMagDb.toFixed(2)} dB`
    );
    assert.ok(Math.abs(killedMid1k.sumMagDb) <= 0.2, `Low kill must preserve 1 kHz mid: ${killedMid1k.sumMagDb.toFixed(3)} dB`);
    assert.ok(Math.abs(killedHigh8k.sumMagDb) <= 0.05, `Low kill must preserve 8 kHz high: ${killedHigh8k.sumMagDb.toFixed(3)} dB`);
  }

  // Time-domain multi-tone verification (unity pass + surgical low kill)
  const sr = 48000;
  const iso = new Lr4ThreeBandIsolatorProcessor(sr);
  const nSamples = sr; // 1.0 second
  const freqs = [60, 250, 1000, 2500, 8000];
  let inSq = 0;
  let outSq = 0;
  for (let i = 0; i < nSamples; i++) {
    const t = i / sr;
    let x = 0;
    for (let k = 0; k < freqs.length; k++) x += Math.sin(2 * Math.PI * freqs[k] * t) * 0.2;
    const y = iso.processSample(x, 1.0, 1.0, 1.0);
    if (i >= sr * 0.25) {
      inSq += x * x;
      outSq += y * y;
    }
  }
  const tdDiffDb = 10 * Math.log10(outSq / Math.max(1e-12, inSq));
  assert.ok(Math.abs(tdDiffDb) <= 0.15, `Time-domain LR4 unity RMS error too high: ${tdDiffDb.toFixed(4)} dB`);

  // Time-domain Low-kill on pure 60 Hz sub-bass tone
  iso.reset();
  let subInSq = 0;
  let subKillSq = 0;
  for (let i = 0; i < nSamples; i++) {
    const x = Math.sin((2 * Math.PI * 60 * i) / sr);
    const y = iso.processSample(x, 0.0, 1.0, 1.0);
    if (i >= sr * 0.25) {
      subInSq += x * x;
      subKillSq += y * y;
    }
  }
  const subCutDb = 10 * Math.log10(Math.max(1e-12, subKillSq) / subInSq);
  assert.ok(subCutDb <= -44, `Time-domain Low kill on 60 Hz must be <= -44 dB, got ${subCutDb.toFixed(2)} dB`);
}

// ============================================================================
// TEST 2: Studio Master Bus (Soft-Knee Saturator + 3 ms Lookahead True-Peak Limiter)
// ============================================================================
{
  const sr = 48000;
  const dsp = new MasterBusDspCore(sr);

  // Lookahead must be strictly within 2-5 ms
  const lookaheadMs = (dsp.lookaheadSamples / sr) * 1000;
  assert.ok(
    lookaheadMs >= 2.0 && lookaheadMs <= 5.0,
    `Master lookahead must be within 2-5 ms, got ${lookaheadMs.toFixed(2)} ms`
  );

  // Soft-knee saturator: exact unity below knee (0.72), smooth peak rounding above knee
  assert.equal(applyClubSoftClip(0.5, 1.2), 0.5, 'Below soft knee must be 100% linear unity');
  assert.equal(applyClubSoftClip(-0.5, 1.2), -0.5, 'Negative below soft knee must be 100% linear unity');
  const satHigh = applyClubSoftClip(1.25, 1.2);
  assert.ok(satHigh > 0.72 && satHigh < 1.1, `Soft-knee saturator must smoothly round peaks, got ${satHigh}`);

  // Dual 0 dBFS Stress Test: sum TWO full-scale 0 dBFS signals (+6.02 dBFS total!)
  // including hot 55 Hz sub-bass, 997 Hz harmonic mid, 7.5 kHz hi-hat & sudden 2.0 impulse spikes
  const blockLen = 128; // Standard Web Audio AudioWorklet render quantum
  const inL = new Float32Array(blockLen);
  const inR = new Float32Array(blockLen);
  const outL = new Float32Array(blockLen);
  const outR = new Float32Array(blockLen);

  const params: MasterBusParams = {
    compThresholdDb: -11.5,
    compRatio: 2.6,
    compMakeupDb: 1.2,
    satDrive: 1.25,
    ceiling: MASTER_CEILING_MINUS_0_5_DBFS,
  };

  const metrics: MasterBlockMetrics = {
    peakL: 0,
    peakR: 0,
    truePeak: 0,
    compMinGain: 1.0,
    limMinGain: 1.0,
    clipped: false,
  };

  const totalBlocks = Math.ceil((sr * 2.0) / blockLen); // 2 full seconds
  let maxSamplePeak = 0;
  let globalTruePeak = 0;
  let sampleIdx = 0;

  for (let b = 0; b < totalBlocks; b++) {
    for (let i = 0; i < blockLen; i++) {
      const t = sampleIdx / sr;
      // Deck A at 0 dBFS + Deck B at 0 dBFS = +6.02 dBFS summed hot bus
      const deckA =
        0.55 * Math.sin(2 * Math.PI * 55 * t) +
        0.3 * Math.sin(2 * Math.PI * 997 * t) +
        0.15 * Math.sin(2 * Math.PI * 7500 * t);
      const deckB =
        0.55 * Math.sin(2 * Math.PI * 55 * t + 0.08) +
        0.3 * Math.sin(2 * Math.PI * 1320 * t) +
        0.15 * Math.sin(2 * Math.PI * 8400 * t);

      // Inject sudden worst-case full-scale +6 dBFS dual-transient impulse burst mid-stream
      const impulse = sampleIdx === sr || sampleIdx === sr + 1 ? 2.0 : 0;
      const sumL = deckA + deckB + impulse;
      const sumR = deckA * 0.96 + deckB * 1.04 - impulse;
      inL[i] = sumL;
      inR[i] = sumR;
      sampleIdx++;
    }

    dsp.processBlock(inL, inR, outL, outR, blockLen, params, metrics);

    for (let i = 0; i < blockLen; i++) {
      assert.equal(Number.isFinite(outL[i]), true, 'Master output L must be finite');
      assert.equal(Number.isFinite(outR[i]), true, 'Master output R must be finite');
      const aL = Math.abs(outL[i]);
      const aR = Math.abs(outR[i]);
      if (aL > maxSamplePeak) maxSamplePeak = aL;
      if (aR > maxSamplePeak) maxSamplePeak = aR;
    }
    if (metrics.truePeak > globalTruePeak) globalTruePeak = metrics.truePeak;
  }

  const maxSampleDbfs = 20 * Math.log10(Math.max(1e-9, maxSamplePeak));
  const maxTruePeakDbfs = 20 * Math.log10(Math.max(1e-9, globalTruePeak));
  assert.ok(
    maxSamplePeak <= MASTER_CEILING_MINUS_0_5_DBFS + 1e-6,
    `Dual 0 dBFS sum breached -0.5 dBFS ceiling: peak=${maxSampleDbfs.toFixed(3)} dBFS`
  );
  assert.ok(
    maxTruePeakDbfs <= -0.42,
    `Dual 0 dBFS sum 4x Hermite true-peak exceeded -0.42 dBFS guard: ${maxTruePeakDbfs.toFixed(3)} dBFS`
  );
  assert.ok(
    metrics.limMinGain < 0.95,
    `Expected limiter gain reduction on +6 dBFS dual sum, got minGain=${metrics.limMinGain}`
  );

  // Verify clean smooth release back toward unity when signal drops to silence
  inL.fill(0);
  inR.fill(0);
  for (let b = 0; b < Math.ceil((sr * 0.6) / blockLen); b++) {
    metrics.limMinGain = 1.0;
    dsp.processBlock(inL, inR, outL, outR, blockLen, params, metrics);
  }
  assert.ok(
    metrics.limMinGain > 0.96,
    `Limiter failed smooth release recovery after quiet window: minGain=${metrics.limMinGain.toFixed(3)}`
  );
}

// ============================================================================
// TEST 3: Micro-Phase Lock Servo Convergence (Zero Flamming on Long Blends)
// ============================================================================
{
  const servo = new PhaseLockServo();

  // 3a. Deadband check: <= 3.5 ms error must produce strictly 0 rate trim (no pitch flutter!)
  for (let i = 0; i < 10; i++) {
    const out = servo.step(2.4, 0.022);
    assert.equal(out.engaged, false, 'Servo must stay idle inside 3.5 ms deadband');
    assert.equal(out.rateTrimRatio, 0, 'Servo must emit 0 rate trim inside deadband');
  }

  // 3b. Closed-loop convergence on BOTH positive (+14 ms behind) and negative (-12.5 ms ahead) offsets
  for (const initialErrMs of [14.0, -12.5]) {
    servo.reset();
    const bpm = 128;
    const dtSec = 0.022; // Exact 22 ms LookaheadScheduler tick
    let srcSec = 60.0;
    // Target offset behind/ahead by initialErrMs
    let tgtSec = srcSec - initialErrMs / 1000;
    let maxAbsTrim = 0;
    let sawEngaged = false;

    // Simulate 16 seconds (~8 bars at 128 BPM)
    const ticks = Math.ceil(16 / dtSec);
    let finalErrMs = initialErrMs;

    for (let t = 0; t < ticks; t++) {
      const errMs = computeBeatPhaseErrorMs(srcSec, 0, bpm, tgtSec, 0, bpm, bpm);
      const res = servo.step(errMs, dtSec);
      if (res.engaged) sawEngaged = true;
      const absTrim = Math.abs(res.rateTrimRatio);
      if (absTrim > maxAbsTrim) maxAbsTrim = absTrim;
      assert.ok(
        absTrim <= PHASE_SERVO_MAX_TRIM + 1e-9,
        `Phase servo trim exceeded ±0.30% cap: ${(absTrim * 100).toFixed(4)}%`
      );

      srcSec += dtSec * 1.0;
      tgtSec += dtSec * (1.0 + res.rateTrimRatio);
      finalErrMs = computeBeatPhaseErrorMs(srcSec, 0, bpm, tgtSec, 0, bpm, bpm);
    }

    assert.equal(sawEngaged, true, `Servo must engage for ${initialErrMs} ms drift (> ${PHASE_SERVO_ENGAGE_MS} ms)`);
    assert.ok(
      Math.abs(finalErrMs) <= PHASE_SERVO_RELEASE_MS + 0.35,
      `Phase servo failed to converge from ${initialErrMs} ms: residual=${finalErrMs.toFixed(3)} ms`
    );
    assert.ok(
      maxAbsTrim >= 0.0014 && maxAbsTrim <= PHASE_SERVO_MAX_TRIM + 1e-9,
      `Expected micro-trim in [0.15%, 0.30%], got ${(maxAbsTrim * 100).toFixed(3)}%`
    );
  }

  // 3c. 32-bar sustained blend (60 seconds) with slight 0.08% BPM grid drift stays tightly phase-locked (< 4 ms)
  servo.reset();
  const srcBpm = 126.0;
  const tgtBpmTrue = 126.0;
  const dtSec = 0.022;
  let srcSec = 10.0;
  let tgtSec = 10.0;
  const baseRateMismatch = 0.9992; // -0.08% slight clock/analysis drift
  let worstErrMs = 0;

  for (let t = 0; t < Math.ceil(60 / dtSec); t++) {
    const errMs = computeBeatPhaseErrorMs(srcSec, 0, srcBpm, tgtSec, 0, tgtBpmTrue, srcBpm);
    if (Math.abs(errMs) > worstErrMs) worstErrMs = Math.abs(errMs);
    const res = servo.step(errMs, dtSec);
    srcSec += dtSec * 1.0;
    tgtSec += dtSec * (baseRateMismatch * (1.0 + res.rateTrimRatio));
  }
  assert.ok(
    worstErrMs <= 4.2,
    `32-bar sustained drift lock failed: worst error reached ${worstErrMs.toFixed(2)} ms`
  );
}

console.log('ALL_STEP6_INVARIANTS_PASSED');
