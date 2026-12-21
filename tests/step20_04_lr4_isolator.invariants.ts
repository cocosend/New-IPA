/**
 * ARTSS DJ CREATOR — Step 20.04 (Modernization Step 4 of 15) Invariant Suite
 *
 * Verifies:
 * 1. LR4 + Low All-Pass magnitude flatness across 1000 log-spaced frequencies (20 Hz - 20 kHz)
 *    at 44.1 kHz & 48 kHz: Float64 (< 0.0001 dB), Float32 IIR (< 0.002 dB, |p| < 0.9999),
 *    negative control 1 (missing AP2 causes > 0.05 dB dip), negative control 2 (Q = 0.7071 bug > +7.0 dB).
 * 2. True Kill isolation depth at 48 kHz & 44.1 kHz (Low @ 80 Hz <= -38 dB, Mid @ 1 kHz <= -33 dB,
 *    High @ 10 kHz <= -48 dB).
 * 3. Time-domain 100 Hz bass peak kill @ 48 kHz (t = 0.0525 s, sin = +1.0) through 4th-order 2 kHz HPF:
 *    hard step > -10 dBFS vs 10 ms Hann half-cosine < -75.0 dBFS.
 * 4. Authentic Pioneer DJM Isolator vs EQ knob curves.
 * 5. Exact 13-node topology audit, calibrated Biquad fallback (-3.0103 dB Q LP/HP, 0.7071 AP),
 *    Firefox fallback without cancelAndHoldAtTime, 10 rapid setKill toggles, band isolation, and dispose().
 * 6. Layer 1 static hygiene audit (0 /ui/, /platform/, @capacitor imports, 0 any / @ts-ignore / TODO).
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import { ARCHITECTURE_LIMITS } from '../src/contracts';
import {
  HANN_DOWN_CURVE,
  HANN_UP_CURVE,
  cancelParamSafely,
  computeHannFadeEnvelope,
  type AudioParamLike,
} from '../src/audio/dsp/ClickFreeParam';
import {
  BUTTERWORTH_Q_DB,
  BUTTERWORTH_Q_LINEAR,
  assertBiboStable,
  computeAllPass2,
  computeBiquadHighpassWithQDb,
  computeBiquadLowpassWithQDb,
  computeButterworth2HP,
  computeButterworth2LP,
  computeEqKnobGain,
  computeMaxPoleRadius,
  evaluateCascadeComplexResponse,
  quantizeBiquadToFloat32,
  type BiquadCoefficients,
} from '../src/audio/dsp/Lr4Coefficients';
import {
  Lr4IsolatorNode,
  type AudioNodeLike,
  type BiquadFilterNodeLike,
  type GainNodeLike,
  type Lr4AudioContextLike,
} from '../src/audio/dsp/Lr4IsolatorNode';

const ROOT = process.cwd();
const F1_HZ = ARCHITECTURE_LIMITS.LR4_CROSSOVER_HZ.lowMid; // 250 Hz
const F2_HZ = ARCHITECTURE_LIMITS.LR4_CROSSOVER_HZ.midHigh; // 2800 Hz

function sumThreeBandMagDb(
  lowSections: readonly BiquadCoefficients[],
  midSections: readonly BiquadCoefficients[],
  highSections: readonly BiquadCoefficients[],
  freqHz: number,
  fs: number,
  gLow = 1,
  gMid = 1,
  gHigh = 1
): number {
  const hL = evaluateCascadeComplexResponse(lowSections, freqHz, fs);
  const hM = evaluateCascadeComplexResponse(midSections, freqHz, fs);
  const hH = evaluateCascadeComplexResponse(highSections, freqHz, fs);
  const re = hL.re * gLow + hM.re * gMid + hH.re * gHigh;
  const im = hL.im * gLow + hM.im * gMid + hH.im * gHigh;
  return 20 * Math.log10(Math.max(1e-12, Math.hypot(re, im)));
}

function buildBandSections(fs: number, quantizeF32: boolean, includeLowAllPass = true): {
  readonly low: readonly BiquadCoefficients[];
  readonly mid: readonly BiquadCoefficients[];
  readonly high: readonly BiquadCoefficients[];
  readonly allUnique: readonly BiquadCoefficients[];
} {
  const q = (c: BiquadCoefficients): BiquadCoefficients =>
    quantizeF32 ? quantizeBiquadToFloat32(c) : c;
  const lp1 = q(computeButterworth2LP(F1_HZ, fs));
  const hp1 = q(computeButterworth2HP(F1_HZ, fs));
  const ap2 = q(computeAllPass2(F2_HZ, fs, BUTTERWORTH_Q_LINEAR));
  const lp2 = q(computeButterworth2LP(F2_HZ, fs));
  const hp2 = q(computeButterworth2HP(F2_HZ, fs));

  return {
    low: includeLowAllPass ? [lp1, lp1, ap2] : [lp1, lp1],
    mid: [hp1, hp1, lp2, lp2],
    high: [hp1, hp1, hp2, hp2],
    allUnique: [lp1, hp1, ap2, lp2, hp2],
  };
}

function testFrequencyResponseAndNegativeControls(): void {
  const rates = [44_100, 48_000] as const;
  const numPoints = 1_000;
  const minLog = Math.log10(20);
  const maxLog = Math.log10(20_000);

  for (const fs of rates) {
    const f64 = buildBandSections(fs, false, true);
    const f32 = buildBandSections(fs, true, true);
    const noAp = buildBandSections(fs, false, false);

    // Every Float32 quantized pole must be strictly inside unit circle (< 0.9999)
    let worstPoleRadius = 0;
    for (const sec of f32.allUnique) {
      assertBiboStable(sec.a);
      const r = computeMaxPoleRadius(sec.a);
      if (r > worstPoleRadius) worstPoleRadius = r;
      assert.ok(r < 0.9999, `Float32 pole radius too close to unit circle at ${fs} Hz: ${r}`);
    }

    let maxRippleF64Db = 0;
    let maxRippleF32Db = 0;
    let maxNoApDipDb = 0;

    for (let i = 0; i < numPoints; i++) {
      const freq = Math.pow(10, minLog + ((maxLog - minLog) * i) / (numPoints - 1));
      const db64 = Math.abs(sumThreeBandMagDb(f64.low, f64.mid, f64.high, freq, fs));
      const db32 = Math.abs(sumThreeBandMagDb(f32.low, f32.mid, f32.high, freq, fs));
      const noApDb = sumThreeBandMagDb(noAp.low, noAp.mid, noAp.high, freq, fs);

      if (db64 > maxRippleF64Db) maxRippleF64Db = db64;
      if (db32 > maxRippleF32Db) maxRippleF32Db = db32;
      if (-noApDb > maxNoApDipDb) maxNoApDipDb = -noApDb;
    }

    assert.ok(
      maxRippleF64Db < 0.0001,
      `Float64 LR4+AP2 max ripple at ${fs} Hz must be < 0.0001 dB, got ${maxRippleF64Db.toFixed(6)} dB`
    );
    assert.ok(
      maxRippleF32Db < 0.002,
      `Float32 LR4+AP2 max ripple at ${fs} Hz must be < 0.002 dB, got ${maxRippleF32Db.toFixed(6)} dB`
    );
    assert.ok(
      maxNoApDipDb > 0.05,
      `Negative control 1 (missing AP2) at ${fs} Hz must show phase dip > 0.05 dB, got ${maxNoApDipDb.toFixed(4)} dB`
    );

    console.log(
      `  [LR4 @ ${fs} Hz] f64_ripple=${maxRippleF64Db.toExponential(2)} dB | f32_ripple=${maxRippleF32Db.toFixed(6)} dB | max_pole=${worstPoleRadius.toFixed(6)} | no_ap2_dip=-${maxNoApDipDb.toFixed(4)} dB`
    );
  }

  // Negative control 2: passing linear Q = 0.7071 to Web Audio BiquadFilterNode LP/HP causes > +7.0 dB resonant hump
  const fsBug = 48_000;
  const buggyLp1 = computeBiquadLowpassWithQDb(F1_HZ, 0.7071, fsBug);
  const buggyHp1 = computeBiquadHighpassWithQDb(F1_HZ, 0.7071, fsBug);
  const ap2 = computeAllPass2(F2_HZ, fsBug, BUTTERWORTH_Q_LINEAR);
  const buggyLp2 = computeBiquadLowpassWithQDb(F2_HZ, 0.7071, fsBug);
  const buggyHp2 = computeBiquadHighpassWithQDb(F2_HZ, 0.7071, fsBug);

  let maxBugHumpDb = -100;
  for (let i = 0; i < numPoints; i++) {
    const freq = Math.pow(10, minLog + ((maxLog - minLog) * i) / (numPoints - 1));
    const sumDb = sumThreeBandMagDb(
      [buggyLp1, buggyLp1, ap2],
      [buggyHp1, buggyHp1, buggyLp2, buggyLp2],
      [buggyHp1, buggyHp1, buggyHp2, buggyHp2],
      freq,
      fsBug
    );
    if (sumDb > maxBugHumpDb) maxBugHumpDb = sumDb;
  }
  assert.ok(
    maxBugHumpDb > 7.0,
    `Negative control 2 (Q=0.7071 bug) must produce > +7.0 dB hump, got +${maxBugHumpDb.toFixed(3)} dB`
  );
  console.log(`  [LR4 NEG-CTRL] Q=0.7071 WebAudio bug resonant hump = +${maxBugHumpDb.toFixed(3)} dB`);

  // Verify assertBiboStable rejects an unstable denominator (pole radius >= 1.0)
  assert.throws(() => assertBiboStable([1, -2.1, 1.05]), /Unstable IIR biquad/);
}

function testKillIsolationDepth(): void {
  for (const fs of [48_000, 44_100] as const) {
    const bands = buildBandSections(fs, true, true);
    const lowKillAt80 = sumThreeBandMagDb(bands.low, bands.mid, bands.high, 80, fs, 0, 1, 1);
    const midKillAt1000 = sumThreeBandMagDb(bands.low, bands.mid, bands.high, 1_000, fs, 1, 0, 1);
    const highKillAt10000 = sumThreeBandMagDb(bands.low, bands.mid, bands.high, 10_000, fs, 1, 1, 0);

    assert.ok(
      lowKillAt80 <= -38.0,
      `Low Kill @ 80 Hz (${fs} Hz) must be <= -38.0 dB, got ${lowKillAt80.toFixed(2)} dB`
    );
    assert.ok(
      midKillAt1000 <= -33.0,
      `Mid Kill @ 1000 Hz (${fs} Hz) must be <= -33.0 dB, got ${midKillAt1000.toFixed(2)} dB`
    );
    assert.ok(
      highKillAt10000 <= -48.0,
      `High Kill @ 10000 Hz (${fs} Hz) must be <= -48.0 dB, got ${highKillAt10000.toFixed(2)} dB`
    );

    console.log(
      `  [KILL @ ${fs} Hz] Low@80Hz=${lowKillAt80.toFixed(2)} dB | Mid@1kHz=${midKillAt1000.toFixed(2)} dB | High@10kHz=${highKillAt10000.toFixed(2)} dB`
    );
  }
}

function applyBiquadDf2t(input: Float64Array, sec: BiquadCoefficients): Float64Array {
  const out = new Float64Array(input.length);
  const [b0, b1, b2] = sec.b;
  const [, a1, a2] = sec.a;
  let z1 = 0;
  let z2 = 0;

  for (let i = 0; i < input.length; i++) {
    const x = input[i] ?? 0;
    const y = b0 * x + z1;
    z1 = b1 * x - a1 * y + z2;
    z2 = b2 * x - a2 * y;
    out[i] = y;
  }
  return out;
}

function measureHfClickDbfs(signal: Float64Array, killIdx: number, fs: number): number {
  const hpf2k = computeButterworth2HP(2_000, fs);
  // 4th-order Butterworth HPF @ 2000 Hz (two cascaded 2nd-order sections)
  const stage1 = applyBiquadDf2t(signal, hpf2k);
  const stage2 = applyBiquadDf2t(stage1, hpf2k);

  const start = Math.max(0, killIdx - 100);
  const end = Math.min(stage2.length - 1, killIdx + 2_400);
  let peak = 0;
  for (let i = start; i <= end; i++) {
    const abs = Math.abs(stage2[i] ?? 0);
    if (abs > peak) peak = abs;
  }
  return 20 * Math.log10(Math.max(1e-12, peak));
}

function testTimeDomainBassKillHfClick(): void {
  const fs = 48_000;
  const totalSamples = Math.round(0.120 * fs); // 120 ms = 5,760 samples
  const killTimeSec = 0.0525; // 100 Hz * 0.0525 s = 5.25 cycles -> sin(+pi/2) = +1.0 exact peak
  const killIdx = Math.round(killTimeSec * fs); // 2,520

  const peakVerify = Math.sin((2 * Math.PI * 100 * killIdx) / fs);
  assert.ok(Math.abs(peakVerify - 1.0) < 1e-12, `Expected exact +1.0 sine peak at idx=${killIdx}`);

  const hardStepSignal = new Float64Array(totalSamples);
  const hannCosineSignal = new Float64Array(totalSamples);
  const rampSamples = Math.round(0.010 * fs); // 10 ms = 480 samples
  const hannEnv = computeHannFadeEnvelope(rampSamples, 1.0, 0.0);

  for (let n = 0; n < totalSamples; n++) {
    const sample = Math.sin((2 * Math.PI * 100 * n) / fs);

    // Hard step (0 ms)
    hardStepSignal[n] = n < killIdx ? sample : 0;

    // 10 ms Hann half-cosine ramp
    if (n < killIdx) {
      hannCosineSignal[n] = sample;
    } else if (n < killIdx + rampSamples) {
      hannCosineSignal[n] = sample * (hannEnv[n - killIdx] ?? 0);
    } else {
      hannCosineSignal[n] = 0;
    }
  }

  const hardClickDbfs = measureHfClickDbfs(hardStepSignal, killIdx, fs);
  const hannClickDbfs = measureHfClickDbfs(hannCosineSignal, killIdx, fs);

  assert.ok(
    hardClickDbfs > -10.0,
    `Hard step kill detector control must exceed -10 dBFS, got ${hardClickDbfs.toFixed(2)} dBFS`
  );
  assert.ok(
    hannClickDbfs < -75.0,
    `10 ms Hann half-cosine kill HF click must be < -75.0 dBFS, got ${hannClickDbfs.toFixed(2)} dBFS`
  );

  // Verify precomputed immutable LUTs endpoints
  assert.equal(HANN_DOWN_CURVE.length, 256);
  assert.equal(HANN_UP_CURVE.length, 256);
  assert.equal(HANN_DOWN_CURVE[0], 1.0);
  assert.equal(HANN_DOWN_CURVE[255], 0.0);
  assert.equal(HANN_UP_CURVE[0], 0.0);
  assert.equal(HANN_UP_CURVE[255], 1.0);

  console.log(
    `  [CLICK @ 100Hz Peak] hard_step=${hardClickDbfs.toFixed(2)} dBFS | hann_10ms=${hannClickDbfs.toFixed(2)} dBFS (limit < -75.0 dBFS)`
  );
}

function testPioneerIsolatorVsEqCurves(): void {
  // Unity (0.0) & +6 dB (+1.0)
  assert.equal(computeEqKnobGain(0, 'eq'), 1.0);
  assert.equal(computeEqKnobGain(0, 'isolator'), 1.0);
  assert.ok(Math.abs(computeEqKnobGain(1, 'eq') - 1.9952623149688795) < 0.001);
  assert.ok(Math.abs(computeEqKnobGain(1, 'isolator') - 1.9952623149688795) < 0.001);

  // First half of cut (-0.35): EQ cuts deeper than Isolator
  const eqAtMinus35 = computeEqKnobGain(-0.35, 'eq');
  const isoAtMinus35 = computeEqKnobGain(-0.35, 'isolator');
  assert.ok(
    eqAtMinus35 < isoAtMinus35,
    `At knob=-0.35, EQ (${eqAtMinus35.toFixed(4)}) must cut deeper than Isolator (${isoAtMinus35.toFixed(4)})`
  );

  // Deep cut (-0.90): Isolator overtakes EQ toward true kill
  const eqAtMinus90 = computeEqKnobGain(-0.90, 'eq');
  const isoAtMinus90 = computeEqKnobGain(-0.90, 'isolator');
  assert.ok(
    isoAtMinus90 < eqAtMinus90,
    `At knob=-0.90, Isolator (${isoAtMinus90.toFixed(4)}) must be deeper than EQ (${eqAtMinus90.toFixed(4)})`
  );

  // Bottom stop (-1.0): Isolator === 0.0 (-inf dB), EQ === -26 dB (~0.05012)
  assert.equal(computeEqKnobGain(-1.0, 'isolator'), 0.0);
  const eqFloor = computeEqKnobGain(-1.0, 'eq');
  assert.ok(
    Math.abs(eqFloor - 0.05011872336272722) < 0.0005,
    `EQ bottom stop must be -26 dB (~0.05012), got ${eqFloor}`
  );
}

interface MockAudioParam extends AudioParamLike {
  value: number;
  readonly events: string[];
  curveCalls: number;
  targetCalls: number;
  cancelAndHoldCalls: number;
  cancelScheduledCalls: number;
}

function createMockParam(initialValue: number, supportsCancelAndHold: boolean): MockAudioParam {
  const param: MockAudioParam = {
    value: initialValue,
    defaultValue: initialValue,
    events: [],
    curveCalls: 0,
    targetCalls: 0,
    cancelAndHoldCalls: 0,
    cancelScheduledCalls: 0,
    setValueAtTime(val: number, t: number): void {
      param.value = val;
      param.events.push(`set:${val.toFixed(4)}@${t.toFixed(3)}`);
    },
    linearRampToValueAtTime(val: number, t: number): void {
      param.value = val;
      param.events.push(`lin:${val.toFixed(4)}@${t.toFixed(3)}`);
    },
    setTargetAtTime(val: number, t: number, tau: number): void {
      param.value = val;
      param.targetCalls += 1;
      param.events.push(`target:${val.toFixed(4)}@${t.toFixed(3)}:${tau.toFixed(4)}`);
    },
    setValueCurveAtTime(values: Float32Array<ArrayBuffer>, t: number, dur: number): void {
      param.value = values[values.length - 1] ?? param.value;
      param.curveCalls += 1;
      param.events.push(`curve:${values.length}@${t.toFixed(3)}:${dur.toFixed(4)}`);
    },
    cancelScheduledValues(t: number): void {
      param.cancelScheduledCalls += 1;
      param.events.push(`cancel@${t.toFixed(3)}`);
    },
  };

  if (supportsCancelAndHold) {
    param.cancelAndHoldAtTime = (t: number): void => {
      param.cancelAndHoldCalls += 1;
      param.events.push(`hold@${t.toFixed(3)}`);
    };
  }

  return param;
}

interface MockTrackedNode extends AudioNodeLike {
  readonly kind: 'gain' | 'biquad' | 'iir';
  readonly connectedTo: AudioNodeLike[];
  disconnected: boolean;
}

interface MockContextBundle {
  readonly ctx: Lr4AudioContextLike;
  readonly allCreatedNodes: MockTrackedNode[];
  readonly createdBiquads: BiquadFilterNodeLike[];
  readonly createdGains: GainNodeLike[];
  readonly createdIirs: Array<{ readonly ff: readonly number[]; readonly fb: readonly number[] }>;
}

function createMockLr4Context(options: {
  readonly supportsIir: boolean;
  readonly supportsCancelAndHold: boolean;
}): MockContextBundle {
  const allCreatedNodes: MockTrackedNode[] = [];
  const createdBiquads: BiquadFilterNodeLike[] = [];
  const createdGains: GainNodeLike[] = [];
  const createdIirs: Array<{ readonly ff: readonly number[]; readonly fb: readonly number[] }> = [];

  const ctx: Lr4AudioContextLike = {
    sampleRate: 48_000,
    currentTime: 1.0,
    createGain(): GainNodeLike {
      const node: GainNodeLike & MockTrackedNode = {
        kind: 'gain',
        connectedTo: [],
        disconnected: false,
        gain: createMockParam(1.0, options.supportsCancelAndHold),
        connect(dest: AudioNodeLike): AudioNodeLike {
          node.connectedTo.push(dest);
          return dest;
        },
        disconnect(): void {
          node.disconnected = true;
        },
      };
      allCreatedNodes.push(node);
      createdGains.push(node);
      return node;
    },
    createBiquadFilter(): BiquadFilterNodeLike {
      const node: BiquadFilterNodeLike & MockTrackedNode = {
        kind: 'biquad',
        connectedTo: [],
        disconnected: false,
        type: 'lowpass',
        frequency: createMockParam(350, options.supportsCancelAndHold),
        Q: createMockParam(1, options.supportsCancelAndHold),
        connect(dest: AudioNodeLike): AudioNodeLike {
          node.connectedTo.push(dest);
          return dest;
        },
        disconnect(): void {
          node.disconnected = true;
        },
      };
      allCreatedNodes.push(node);
      createdBiquads.push(node);
      return node;
    },
  };

  if (options.supportsIir) {
    ctx.createIIRFilter = (ff: readonly number[], fb: readonly number[]): AudioNodeLike => {
      createdIirs.push({ ff, fb });
      const node: MockTrackedNode = {
        kind: 'iir',
        connectedTo: [],
        disconnected: false,
        connect(dest: AudioNodeLike): AudioNodeLike {
          node.connectedTo.push(dest);
          return dest;
        },
        disconnect(): void {
          node.disconnected = true;
        },
      };
      allCreatedNodes.push(node);
      return node;
    };
  }

  return { ctx, allCreatedNodes, createdBiquads, createdGains, createdIirs };
}

function test13NodeTopologyBiquadFallbackFirefoxAndDispose(): void {
  // 1. Primary IIR backend: strictly 13 nodes (9 x 2nd-order IIR + 4 Gains)
  const iirBundle = createMockLr4Context({ supportsIir: true, supportsCancelAndHold: true });
  const iirIso = new Lr4IsolatorNode(iirBundle.ctx);
  assert.equal(iirIso.getFilterBackend(), 'iir');
  assert.equal(iirIso.getNodeCount(), ARCHITECTURE_LIMITS.LR4_ISOLATOR_NODES_PER_DECK);
  assert.equal(iirBundle.allCreatedNodes.length, 13, 'Must create strictly 13 AudioNodes (0 hidden GainNodes)');
  assert.equal(iirBundle.createdIirs.length, 9, 'IIR backend must create 9 separate 2nd-order IIRFilterNodes');
  assert.equal(iirBundle.createdGains.length, 4, 'Must create 3 band gains + 1 output summing gain');
  for (const spec of iirBundle.createdIirs) {
    assert.equal(spec.ff.length, 3, 'Each IIR section must be strictly 2nd-order (length 3)');
    assert.equal(spec.fb.length, 3, 'Each IIR section must be strictly 2nd-order (length 3)');
  }

  // Verify upstream direct fan-out connects directly to lpLow1 and hpTrunk1 (2 connections)
  const upstreamConnections: AudioNodeLike[] = [];
  const upstream: AudioNodeLike = {
    connect(dest: AudioNodeLike): void {
      upstreamConnections.push(dest);
    },
    disconnect(): void {},
  };
  iirIso.connectInputFrom(upstream);
  assert.equal(upstreamConnections.length, 2, 'connectInputFrom must fan out directly to lpLow1 and hpTrunk1');

  // Verify killing LOW does NOT touch MID or HIGH GainNode AudioParams
  const lowParam = iirBundle.createdGains[0]!.gain as MockAudioParam;
  const midParam = iirBundle.createdGains[1]!.gain as MockAudioParam;
  const highParam = iirBundle.createdGains[2]!.gain as MockAudioParam;
  const midEventsBefore = midParam.events.length;
  const highEventsBefore = highParam.events.length;

  for (let i = 0; i < 10; i++) {
    iirIso.setKill('low', i % 2 === 0, 1.0 + i * 0.004);
  }
  assert.equal(lowParam.curveCalls, 10, '10 rapid setKill toggles must schedule 10 cosine curves');
  assert.equal(lowParam.cancelAndHoldCalls, 10, 'cancelAndHoldAtTime must be used when supported');
  assert.equal(midParam.events.length, midEventsBefore, 'Killing LOW must NOT touch MID AudioParam');
  assert.equal(highParam.events.length, highEventsBefore, 'Killing LOW must NOT touch HIGH AudioParam');

  // dispose() must disconnect ALL 13 nodes
  iirIso.dispose();
  assert.equal(
    iirBundle.allCreatedNodes.every((n) => n.disconnected),
    true,
    'dispose() must call disconnect() on all 13 nodes'
  );

  // 2. Biquad fallback + Firefox (no cancelAndHoldAtTime) verification
  const biquadBundle = createMockLr4Context({ supportsIir: true, supportsCancelAndHold: false });
  const biquadIso = new Lr4IsolatorNode(biquadBundle.ctx, { preferBiquadFallback: true });
  assert.equal(biquadIso.getFilterBackend(), 'biquad_fallback');
  assert.equal(biquadIso.getNodeCount(), 13);
  assert.equal(biquadBundle.allCreatedNodes.length, 13);
  assert.equal(biquadBundle.createdBiquads.length, 9);

  let lpHpCount = 0;
  let apCount = 0;
  for (const f of biquadBundle.createdBiquads) {
    if (f.type === 'lowpass' || f.type === 'highpass') {
      lpHpCount += 1;
      assert.ok(
        Math.abs(f.Q.value - BUTTERWORTH_Q_DB) < 0.001,
        `Biquad ${f.type} Q must be -3.0103 dB, got ${f.Q.value}`
      );
    } else if (f.type === 'allpass') {
      apCount += 1;
      assert.ok(
        Math.abs(f.Q.value - BUTTERWORTH_Q_LINEAR) < 0.001,
        `Biquad allpass Q must be linear 0.7071, got ${f.Q.value}`
      );
    }
  }
  assert.equal(lpHpCount, 8);
  assert.equal(apCount, 1);

  // 10 rapid setKill toggles on Firefox fallback (no cancelAndHoldAtTime) -> 0 throws
  const ffLowParam = biquadBundle.createdGains[0]!.gain as MockAudioParam;
  for (let i = 0; i < 10; i++) {
    biquadIso.setKill('low', i % 2 === 0, 2.0 + i * 0.003);
  }
  assert.equal(ffLowParam.cancelScheduledCalls, 10, 'Firefox fallback must invoke cancelScheduledValues');
  assert.equal(ffLowParam.curveCalls, 10);

  // Direct cancelParamSafely Firefox test
  const standaloneParam = createMockParam(0.75, false);
  const held = cancelParamSafely(standaloneParam, 3.0);
  assert.equal(held, 0.75);
  assert.equal(standaloneParam.cancelScheduledCalls, 1);

  biquadIso.dispose();
  assert.equal(biquadBundle.allCreatedNodes.every((n) => n.disconnected), true);
}

function testLayer1StaticAudit(): void {
  const files = [
    'src/audio/dsp/ClickFreeParam.ts',
    'src/audio/dsp/Lr4Coefficients.ts',
    'src/audio/dsp/Lr4IsolatorNode.ts',
  ];
  const forbiddenImportRe = /from\s+['"][^'"]*(\/ui\/|\/platform\/|@capacitor)/;
  const forbiddenCodeRe = /:\s*any\b|\bas\s+any\b|<any>|@ts-ignore|\/\/\s*TODO\b/;
  const forbiddenDirectParamRe = /\.(gain|frequency|Q|playbackRate|detune)\.value\s*=/;

  for (const rel of files) {
    const raw = fs.readFileSync(path.join(ROOT, rel), 'utf8');
    const codeOnly = raw.replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, '');
    assert.equal(forbiddenImportRe.test(codeOnly), false, `Layer 1 import violation in ${rel}`);
    assert.equal(forbiddenCodeRe.test(codeOnly), false, `Forbidden any / @ts-ignore / TODO in ${rel}`);
    assert.equal(forbiddenDirectParamRe.test(codeOnly), false, `Forbidden direct AudioParam .value = in ${rel}`);
  }
}

function main(): void {
  testFrequencyResponseAndNegativeControls();
  testKillIsolationDepth();
  testTimeDomainBassKillHfClick();
  testPioneerIsolatorVsEqCurves();
  test13NodeTopologyBiquadFallbackFirefoxAndDispose();
  testLayer1StaticAudit();
  console.log('ALL_STEP20_04_LR4_ISOLATOR_INVARIANTS_PASSED');
}

main();
