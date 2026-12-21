/**
 * ARTSS DJ CREATOR — Step 20.05 (Modernization Step 5 of 15) Invariant Suite
 *
 * Verifies the Stems-free, Echo-free, Vinyl-Brake-free Dual-Deck Transport Engine:
 * 1. Drift-free `DeckTransportClock`: 1,000 random playbackRate changes over 600 s -> drift < 1e-6 s.
 * 2. Exact modulo loop wrapping `[32.0, 39.5]` @ `1.08x` + Slip Mode 4 s loop over 10 s -> `42.0 ± 1e-6 s`.
 * 3. Crossfader gain curves: `equal_power` (101 pts, `|gA^2 + gB^2 - 1| < 1e-6`) & `scratch_cut`.
 * 4. Octave-aware Beat Sync (`124 -> 128 BPM`, `70 <-> 140 BPM` ratio = 1.0, `alignPhase: true` < 0.001 beat).
 * 5. Chunked `copyFromChannel` RMS Auto-Trim (`-20 dBFS` -> ~1.995, `-6 dBFS` -> ~0.398, silence -> 1.0,
 *    0 `getChannelData` calls) + `replaceDeckBufferSafely` Release-Before-Decode + safe negative scratch.
 * 6. Graph audit (34 persistent / 36 playing, 0 Stems/Delay/Compressor) + 50 rapid Hot Cue / Seek jumps
 *    with `onended` cleanup -> 0 leaked `AudioBufferSourceNode` and 0 leaked `voiceFadeGain`.
 * 7. Layer 1 static hygiene audit on `DeckClock.ts`, `DeckChannel.ts`, `DualDeckEngine.ts`.
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import {
  AudioContextHost,
  type AudioContextHostEnvironment,
  type AudioContextLike,
  type HostTimerId,
} from '../src/audio/AudioContextHost';
import { AudioMemoryManager, type AudioBufferLike } from '../src/audio/AudioMemoryManager';
import {
  DeckChannel,
  computeAutoTrimGainFromBuffer,
  type DeckAudioContextLike,
  type DeckBufferSourceNodeLike,
} from '../src/audio/DeckChannel';
import { DeckTransportClock } from '../src/audio/DeckClock';
import { DualDeckEngine, computeCrossfaderGains } from '../src/audio/DualDeckEngine';
import type { AudioParamLike } from '../src/audio/dsp/ClickFreeParam';
import type {
  AudioNodeLike,
  BiquadFilterNodeLike,
  GainNodeLike,
} from '../src/audio/dsp/Lr4IsolatorNode';

const ROOT = process.cwd();

// Deterministic PRNG for repeatable clock stress test
function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

class MockAudioParam implements AudioParamLike {
  public value: number;
  public readonly defaultValue: number;
  public curveCount = 0;
  public targetCount = 0;

  constructor(initial: number) {
    this.value = initial;
    this.defaultValue = initial;
  }

  public setValueAtTime(value: number, _startTime: number): this {
    this.value = value;
    return this;
  }

  public linearRampToValueAtTime(value: number, _endTime: number): this {
    this.value = value;
    return this;
  }

  public setTargetAtTime(target: number, _startTime: number, _timeConstant: number): this {
    this.value = target;
    this.targetCount += 1;
    return this;
  }

  public setValueCurveAtTime(
    values: Float32Array<ArrayBuffer>,
    _startTime: number,
    _duration: number
  ): this {
    if (values.length > 0) {
      this.value = values[values.length - 1] ?? this.value;
    }
    this.curveCount += 1;
    return this;
  }

  public cancelScheduledValues(_cancelTime: number): this {
    return this;
  }

  public cancelAndHoldAtTime(_cancelTime: number): this {
    return this;
  }
}

class MockNode implements AudioNodeLike {
  public readonly kind: string;
  public connected = false;
  public readonly targets = new Set<AudioNodeLike>();

  constructor(kind: string) {
    this.kind = kind;
  }

  public connect(destination: AudioNodeLike): AudioNodeLike {
    this.connected = true;
    this.targets.add(destination);
    return destination;
  }

  public disconnect(): void {
    this.connected = false;
    this.targets.clear();
  }
}

class MockGainNode extends MockNode implements GainNodeLike {
  public readonly gain: MockAudioParam;

  constructor(initialGain = 1.0) {
    super('GainNode');
    this.gain = new MockAudioParam(initialGain);
  }
}

class MockBiquadNode extends MockNode implements BiquadFilterNodeLike {
  public type: BiquadFilterType = 'lowpass';
  public readonly frequency = new MockAudioParam(350);
  public readonly Q = new MockAudioParam(1);

  constructor() {
    super('BiquadFilterNode');
  }
}

class MockBufferSourceNode extends MockNode implements DeckBufferSourceNodeLike {
  public buffer: AudioBufferLike | null = null;
  public loop = false;
  public loopStart = 0;
  public loopEnd = 0;
  public readonly playbackRate = new MockAudioParam(1.0);
  public onended: (() => void) | null = null;
  public startedAt: number | null = null;
  public startedOffset: number | null = null;
  public stoppedAt: number | null = null;
  public ended = false;

  constructor() {
    super('AudioBufferSourceNode');
  }

  public start(when = 0, offset = 0, _duration?: number): void {
    this.startedAt = when;
    this.startedOffset = offset;
  }

  public stop(when = 0): void {
    this.stoppedAt = when;
  }

  public fireEnded(): void {
    if (this.ended) return;
    this.ended = true;
    const cb = this.onended;
    if (cb) cb();
  }
}

class MockDeckAudioContext implements DeckAudioContextLike, AudioContextLike {
  public state: AudioContextState | 'interrupted' = 'running';
  public readonly sampleRate: number;
  public currentTime = 0;
  public readonly destination = new MockNode('AudioDestinationNode');
  public onstatechange: (() => void) | null = null;

  public readonly createdGains: MockGainNode[] = [];
  public readonly createdIirNodes: MockNode[] = [];
  public readonly createdBiquads: MockBiquadNode[] = [];
  public readonly createdSources: MockBufferSourceNode[] = [];

  constructor(sampleRate = 48_000) {
    this.sampleRate = sampleRate;
  }

  public async resume(): Promise<void> {
    this.state = 'running';
  }

  public async suspend(): Promise<void> {
    this.state = 'suspended';
  }

  public async close(): Promise<void> {
    this.state = 'closed';
  }

  public createBuffer(channels: number, length: number, sampleRate: number): AudioBufferLike {
    return createSineAudioBuffer(length / sampleRate, sampleRate, channels, 0);
  }

  public createGain(): MockGainNode {
    const node = new MockGainNode(1.0);
    this.createdGains.push(node);
    return node;
  }

  public createBiquadFilter(): MockBiquadNode {
    const node = new MockBiquadNode();
    this.createdBiquads.push(node);
    return node;
  }

  public createIIRFilter(_feedforward: readonly number[], _feedback: readonly number[]): MockNode {
    const node = new MockNode('IIRFilterNode');
    this.createdIirNodes.push(node);
    return node;
  }

  public createBufferSource(): MockBufferSourceNode {
    const src = new MockBufferSourceNode();
    this.createdSources.push(src);
    return src;
  }

  /** Fires `onended` for all stopped sources whose `stoppedAt <= currentTime`. */
  public flushStoppedSources(): number {
    let flushed = 0;
    for (const src of this.createdSources) {
      if (!src.ended && src.stoppedAt !== null && src.stoppedAt <= this.currentTime + 1e-9) {
        src.fireEnded();
        flushed += 1;
      }
    }
    return flushed;
  }
}

interface InstrumentedMockBuffer extends AudioBufferLike {
  readonly copyFromChannelCalls: () => number;
  readonly getChannelDataCalls: () => number;
  getChannelData(channel: number): Float32Array;
}

function createSineAudioBuffer(
  durationSec: number,
  sampleRate: number,
  channels: number,
  targetRmsDbfs: number | null
): InstrumentedMockBuffer {
  const length = Math.max(1, Math.round(durationSec * sampleRate));
  const peakAmp =
    targetRmsDbfs === null ? 0 : Math.pow(10, targetRmsDbfs / 20) * Math.SQRT2;
  const freqHz = 440;
  let copyCalls = 0;
  let getChannelDataCount = 0;

  return {
    length,
    numberOfChannels: channels,
    sampleRate,
    duration: length / sampleRate,
    copyFromChannel(
      destination: Float32Array<ArrayBuffer>,
      _channelNumber: number,
      bufferOffset = 0
    ): void {
      copyCalls += 1;
      if (peakAmp === 0) {
        destination.fill(0);
        return;
      }
      const omega = (2 * Math.PI * freqHz) / sampleRate;
      for (let i = 0; i < destination.length; i++) {
        const idx = bufferOffset + i;
        destination[i] = idx < length ? peakAmp * Math.sin(omega * idx) : 0;
      }
    },
    copyToChannel(
      _source: Float32Array<ArrayBuffer>,
      _channelNumber: number,
      _bufferOffset = 0
    ): void {
      // no-op for read-only synthetic source buffer
    },
    getChannelData(_channel: number): Float32Array {
      getChannelDataCount += 1;
      throw new Error('INVARIANT VIOLATION: getChannelData() must NEVER be called by Auto-Trim!');
    },
    copyFromChannelCalls: () => copyCalls,
    getChannelDataCalls: () => getChannelDataCount,
  };
}

function createMockHostEnv(mockCtx: MockDeckAudioContext): AudioContextHostEnvironment {
  let timerSeq = 1;
  return {
    createAudioContext: () => mockCtx,
    setTimeout: (_cb: () => void, _ms: number): HostTimerId => timerSeq++,
    clearTimeout: (_id: HostTimerId): void => {},
    nowMs: () => Math.round(mockCtx.currentTime * 1000),
    isDocumentHidden: () => false,
  };
}

function test1ClockZeroDrift1000RateChanges(): void {
  const clock = new DeckTransportClock();
  clock.setMetadata({ durationSec: 1200, bpm: 126, beatOffsetSec: 0 });
  clock.start(0, 0);

  const rand = mulberry32(0x5eed2005);
  let ctxTime = 0;
  let expectedTrackSec = 0;
  let currentRate = 1.0;
  let maxDrift = 0;

  const totalSteps = 1000;
  const totalCtxSec = 600.0;
  const stepDt = totalCtxSec / totalSteps; // 0.6 s per step

  for (let i = 0; i < totalSteps; i++) {
    ctxTime += stepDt;
    expectedTrackSec += stepDt * currentRate;

    const observed = clock.getTrackTime(ctxTime);
    const drift = Math.abs(observed - expectedTrackSec);
    if (drift > maxDrift) maxDrift = drift;

    const nextRate = 0.75 + rand() * 0.6; // [0.75, 1.35]
    currentRate = clock.setPlaybackRate(nextRate, ctxTime);
  }

  const finalObserved = clock.getTrackTime(ctxTime);
  const finalDrift = Math.abs(finalObserved - expectedTrackSec);
  if (finalDrift > maxDrift) maxDrift = finalDrift;

  console.log(
    `  [CLOCK] 1000 rate changes over ${totalCtxSec}s: finalTrack=${finalObserved.toFixed(6)}s maxDrift=${maxDrift.toExponential(3)}s`
  );
  assert.ok(maxDrift < 1e-6, `Clock drift ${maxDrift} exceeded 1e-6 s tolerance`);
}

function test2ModuloLoopAndSlipMode(): void {
  // Part A: Exact modulo loop [32.0, 39.5] @ 1.08x
  const clock = new DeckTransportClock();
  clock.setMetadata({ durationSec: 300, bpm: 128, beatOffsetSec: 0 });
  clock.setLoop(true, 32.0, 39.5);
  clock.setPlaybackRate(1.08, 0);
  clock.start(0, 32.0);

  const loopLen = 7.5;
  for (const ctxT of [0, 2.5, 6.944444, 15.0, 41.3, 123.456]) {
    const raw = 32.0 + ctxT * 1.08;
    const expected = 32.0 + (((raw - 32.0) % loopLen) + loopLen) % loopLen;
    const actual = clock.getTrackTime(ctxT);
    assert.ok(
      Math.abs(actual - expected) < 1e-9,
      `Loop wrap mismatch at ctxT=${ctxT}: expected=${expected}, actual=${actual}`
    );
  }

  // Part B: Slip Mode — 4 s loop [32.0, 36.0] held for 10.0 s at 1.0x -> returns to 42.0 ± 1e-6 s
  const slipClock = new DeckTransportClock();
  slipClock.setMetadata({ durationSec: 300, bpm: 120, beatOffsetSec: 0 });
  slipClock.start(10.0, 32.0);
  slipClock.engageSlip(10.0, 1.0);
  slipClock.setLoop(true, 32.0, 36.0, 10.0);

  assert.ok(Math.abs(slipClock.getTrackTime(20.0) - 34.0) < 1e-9, 'Audible loop playhead should wrap to 34.0 s');
  const slipReturn = slipClock.releaseSlip(20.0);
  assert.ok(
    Math.abs(slipReturn - 42.0) < 1e-6,
    `Slip Mode expected return 42.0 s, got ${slipReturn}`
  );
  assert.equal(slipClock.isSlipActive(), false);

  // Verify DeckChannel integration with Slip Mode + exitLoop
  const mockCtx = new MockDeckAudioContext(48_000);
  const mem = new AudioMemoryManager({ yieldForGcImpl: async () => {} });
  const deck = new DeckChannel('A', mockCtx, mem);
  const buf = createSineAudioBuffer(180, 48_000, 2, -14);
  void deck.loadTrack({ trackId: 'slip-track', bpm: 120, decodeNext: async () => buf });
  // Run synchronous check after load in async wrapper? We'll verify async in test5/6; keep test2 sync here.
  deck.dispose();

  console.log(`  [LOOP+SLIP] loop[32..39.5]@1.08x exact; slipReturn=${slipReturn.toFixed(6)}s`);
}

function test3CrossfaderCurves(): void {
  let maxPowerErr = 0;
  for (let i = 0; i <= 100; i++) {
    const x = i / 100;
    const { gainA, gainB } = computeCrossfaderGains(x, 'equal_power');
    const powerSum = gainA * gainA + gainB * gainB;
    const err = Math.abs(powerSum - 1.0);
    if (err > maxPowerErr) maxPowerErr = err;
    assert.ok(err < 1e-6, `Equal-power invariant failed at x=${x}: gA^2+gB^2=${powerSum}`);
  }

  const left = computeCrossfaderGains(0, 'equal_power');
  const right = computeCrossfaderGains(1, 'equal_power');
  assert.equal(left.gainA, 1);
  assert.equal(left.gainB, 0);
  assert.equal(right.gainA, 0);
  assert.equal(right.gainB, 1);

  const sc05 = computeCrossfaderGains(0.05, 'scratch_cut');
  const sc50 = computeCrossfaderGains(0.5, 'scratch_cut');
  const sc95 = computeCrossfaderGains(0.95, 'scratch_cut');

  assert.ok(Math.abs(sc05.gainA - 1.0) < 1e-9 && Math.abs(sc05.gainB - 0.5) < 1e-9);
  assert.ok(Math.abs(sc50.gainA - 1.0) < 1e-9 && Math.abs(sc50.gainB - 1.0) < 1e-9);
  assert.ok(Math.abs(sc95.gainA - 0.5) < 1e-9 && Math.abs(sc95.gainB - 1.0) < 1e-9);

  console.log(
    `  [XFADER] equal_power maxErr=${maxPowerErr.toExponential(3)}; scratch_cut(0.05/0.5/0.95) exact`
  );
}

async function test4BeatSyncAndPhaseAlignment(): Promise<void> {
  const mockCtx = new MockDeckAudioContext(48_000);
  const host = new AudioContextHost({ environment: createMockHostEnv(mockCtx) });
  const mem = new AudioMemoryManager({ yieldForGcImpl: async () => {} });
  const engine = new DualDeckEngine({ audioContextHost: host, memoryManager: mem });
  const masterSink = mockCtx.createGain();
  engine.connectDecksToMaster(masterSink);

  const bufA = createSineAudioBuffer(120, 48_000, 2, -14);
  const bufB = createSineAudioBuffer(120, 48_000, 2, -14);

  // Case 1: 124 BPM slave -> 128 BPM master
  await engine.getDeck('A').loadTrack({ trackId: 'a-128', bpm: 128, decodeNext: async () => bufA });
  await engine.getDeck('B').loadTrack({ trackId: 'b-124', bpm: 124, decodeNext: async () => bufB });

  mockCtx.currentTime = 1.0;
  engine.playDeck('A', 1.0);
  engine.playDeck('B', 1.0);
  // Advance so phases differ noticeably
  const masterBeatSec = 60 / 128;
  const slaveBeatSec = 60 / 124;
  engine.getDeck('A').seek(10 * masterBeatSec + 0.73 * masterBeatSec, 1.0);
  engine.getDeck('B').seek(10 * slaveBeatSec + 0.18 * slaveBeatSec, 1.0);

  const res1 = engine.syncDeckToMaster('B', { alignPhase: true, now: 1.0 });
  assert.equal(res1.octaveMultiplier, 1);
  assert.ok(
    Math.abs(res1.targetEffectiveBpm - 128.0) < 0.001,
    `Expected synced BPM 128.000, got ${res1.targetEffectiveBpm}`
  );
  assert.equal(res1.phaseAligned, true);

  const phaseA = engine.getDeck('A').getClock().getBeatPhase(1.0);
  const phaseB = engine.getDeck('B').getClock().getBeatPhase(1.0);
  let phaseDiff = Math.abs(phaseA - phaseB);
  if (phaseDiff > 0.5) phaseDiff = 1 - phaseDiff;
  assert.ok(phaseDiff < 0.001, `Expected phase diff < 0.001 beat, got ${phaseDiff}`);

  // Case 2: 70 BPM slave -> 140 BPM master (double-time / half-time octave match -> ratio = 1.0)
  await engine.getDeck('A').loadTrack({ trackId: 'a-140', bpm: 140, decodeNext: async () => bufA });
  await engine.getDeck('B').loadTrack({ trackId: 'b-70', bpm: 70, decodeNext: async () => bufB });
  const res2 = engine.syncDeckToMaster('B', { alignPhase: false, now: 2.0 });
  assert.equal(res2.octaveMultiplier, 0.5);
  assert.ok(Math.abs(res2.appliedTempoRatio - 1.0) < 1e-9, `Expected 70->140 ratio 1.0, got ${res2.appliedTempoRatio}`);

  // Case 3: 140 BPM slave -> 70 BPM master -> ratio = 1.0 (octaveMultiplier = 2)
  const res3 = engine.syncDeckToMaster('A', { alignPhase: false, now: 2.0 });
  assert.equal(res3.octaveMultiplier, 2);
  assert.ok(Math.abs(res3.appliedTempoRatio - 1.0) < 1e-9, `Expected 140->70 ratio 1.0, got ${res3.appliedTempoRatio}`);

  console.log(
    `  [SYNC] 124->128=${res1.targetEffectiveBpm.toFixed(3)} BPM phaseDiff=${phaseDiff.toExponential(2)}; 70<->140 ratio=${res2.appliedTempoRatio.toFixed(3)}/${res3.appliedTempoRatio.toFixed(3)}`
  );

  engine.dispose();
  host.dispose();
}

async function test5AutoTrimAndReleaseBeforeDecode(): Promise<void> {
  // Part A: RMS Auto-Trim without calling getChannelData()
  const quietBuf = createSineAudioBuffer(30, 48_000, 2, -20);
  const loudBuf = createSineAudioBuffer(30, 48_000, 2, -6);
  const silentBuf = createSineAudioBuffer(10, 48_000, 2, null);

  const quietGain = computeAutoTrimGainFromBuffer(quietBuf);
  const loudGain = computeAutoTrimGainFromBuffer(loudBuf);
  const silentGain = computeAutoTrimGainFromBuffer(silentBuf);

  assert.ok(Math.abs(quietGain - 1.99526) < 0.01, `Expected -20 dBFS -> ~1.995, got ${quietGain}`);
  assert.ok(Math.abs(loudGain - 0.39811) < 0.01, `Expected -6 dBFS -> ~0.398, got ${loudGain}`);
  assert.equal(silentGain, 1.0, 'Silence must return unity gain 1.0');

  assert.ok(quietBuf.copyFromChannelCalls() > 0, 'Auto-Trim must use copyFromChannel()');
  assert.equal(quietBuf.getChannelDataCalls(), 0, 'Auto-Trim must NEVER call getChannelData()');
  assert.ok(loudBuf.copyFromChannelCalls() > 0, 'Auto-Trim must use copyFromChannel()');
  assert.equal(loudBuf.getChannelDataCalls(), 0, 'Auto-Trim must NEVER call getChannelData()');

  // Part B: Release-Before-Decode via DeckChannel.loadTrack + AudioMemoryManager
  const mockCtx = new MockDeckAudioContext(48_000);
  const mem = new AudioMemoryManager({ yieldForGcImpl: async () => {} });
  const deckB = new DeckChannel('B', mockCtx, mem);

  assert.equal(
    deckB.capabilities.preservesPitch,
    false,
    'DeckChannel without pitch processor must honestly report preservesPitch=false'
  );

  const track1 = createSineAudioBuffer(60, 48_000, 2, -14);
  const track2 = createSineAudioBuffer(45, 48_000, 2, -20);

  const ok1 = await deckB.loadTrack({
    trackId: 'track-1',
    bpm: 126,
    decodeNext: async () => track1,
  });
  assert.equal(ok1, true);
  assert.ok(mem.getSnapshot().deckBBytes > 0, 'Deck B must account for loaded buffer bytes');

  // Negative scratch velocity without ReverseScratchProvider must NOT throw RangeError
  deckB.play(0);
  deckB.setScratchVelocity(-1.8, 0.5);
  assert.ok(
    deckB.getClock().getPlaybackRate() >= 0.01,
    'Negative scratch without provider must safely clamp playbackRate >= 0.01'
  );

  // Swap to track 2 and verify deckBBytes === 0 strictly BEFORE decodeNext finishes
  let deckBBytesDuringDecode = -1;
  const ok2 = await deckB.loadTrack({
    trackId: 'track-2',
    bpm: 128,
    decodeNext: async () => {
      deckBBytesDuringDecode = mem.getSnapshot().deckBBytes;
      return track2;
    },
  });

  assert.equal(ok2, true);
  assert.equal(
    deckBBytesDuringDecode,
    0,
    `Release-Before-Decode violated: deckBBytes during decodeNext was ${deckBBytesDuringDecode}`
  );
  assert.ok(Math.abs(deckB.getTrimGainLinear() - 1.99526) < 0.01, 'Loaded track must apply RMS auto-trim');

  // Also test DeckChannel Slip Mode end-to-end
  mockCtx.currentTime = 10.0;
  deckB.seek(32.0, 10.0);
  deckB.play(10.0);
  deckB.setSlipMode(true, 10.0);
  deckB.setLoop(32.0, 36.0, 10.0);
  mockCtx.currentTime = 20.0;
  deckB.exitLoop(20.0);
  const afterSlip = deckB.getClock().getTrackTime(20.0);
  assert.ok(Math.abs(afterSlip - 42.0) < 1e-6, `DeckChannel Slip exitLoop expected 42.0 s, got ${afterSlip}`);

  console.log(
    `  [TRIM+RBD] quiet=${quietGain.toFixed(3)} loud=${loudGain.toFixed(3)} silent=${silentGain.toFixed(1)} copyCalls=${quietBuf.copyFromChannelCalls()} deckBBytesDuringDecode=${deckBBytesDuringDecode}`
  );

  deckB.dispose();
  assert.equal(mem.getSnapshot().deckBBytes, 0, 'dispose() must release deck buffer from memory manager');
}

async function test6NodeAuditAnd50HotCueZeroLeaks(): Promise<void> {
  const mockCtx = new MockDeckAudioContext(48_000);
  const host = new AudioContextHost({ environment: createMockHostEnv(mockCtx) });
  const mem = new AudioMemoryManager({ yieldForGcImpl: async () => {} });
  const engine = new DualDeckEngine({ audioContextHost: host, memoryManager: mem });
  const masterBus = mockCtx.createGain();
  engine.connectDecksToMaster(masterBus);

  const bufA = createSineAudioBuffer(180, 48_000, 2, -14);
  const bufB = createSineAudioBuffer(180, 48_000, 2, -14);
  await engine.getDeck('A').loadTrack({ trackId: 'audit-a', bpm: 128, decodeNext: async () => bufA });
  await engine.getDeck('B').loadTrack({ trackId: 'audit-b', bpm: 128, decodeNext: async () => bufB });

  // Paused audit: 34 persistent nodes, 0 active sources, 0 Stems/Delay/Compressor
  const pausedAudit = engine.getAudioGraphAudit();
  assert.equal(pausedAudit.sharedAudioContextCount, 1);
  assert.equal(pausedAudit.nodesPerDeckIsolator, 13);
  assert.equal(pausedAudit.persistentNodeCount, 34);
  assert.equal(pausedAudit.activeSourceNodeCount, 0);
  assert.equal(pausedAudit.ephemeralNodeCount, 0);
  assert.equal(pausedAudit.totalActiveNodeCount, 34);
  assert.equal(pausedAudit.delayNodeCount, 0);
  assert.equal(pausedAudit.compressorNodeCount, 0);
  assert.equal(pausedAudit.stemsNodeCount, 0);
  assert.equal(pausedAudit.hasLiveMasterDynamicsCompressor, false);

  // Playing both decks: strictly 34 persistent + 2 active AudioBufferSourceNodes = 36 total nodes
  mockCtx.currentTime = 1.0;
  engine.playDeck('A', 1.0);
  engine.playDeck('B', 1.0);

  const playingAudit = engine.getAudioGraphAudit();
  assert.equal(playingAudit.persistentNodeCount, 34);
  assert.equal(playingAudit.activeSourceNodeCount, 2);
  assert.equal(playingAudit.ephemeralNodeCount, 0);
  assert.equal(playingAudit.totalActiveNodeCount, 36);

  // Program 4 Hot Cues on Deck A and fire 50 rapid Hot Cue & Seek jumps
  const deckA = engine.getDeck('A');
  deckA.setHotCue(0, 16.0);
  deckA.setHotCue(1, 32.0);
  deckA.setHotCue(2, 64.0);
  deckA.setHotCue(3, 96.0);

  for (let i = 0; i < 50; i++) {
    mockCtx.currentTime += 0.02; // 20 ms between rapid jumps
    if (i % 2 === 0) {
      deckA.triggerHotCue(i % 4, mockCtx.currentTime);
    } else {
      deckA.seek(10 + ((i * 3.7) % 120), mockCtx.currentTime);
    }
    mockCtx.flushStoppedSources();
  }

  // Advance past final 8 ms stop tail and flush remaining stopped sources
  mockCtx.currentTime += 0.05;
  mockCtx.flushStoppedSources();

  const postStressAudit = engine.getAudioGraphAudit();
  const connectedSources = mockCtx.createdSources.filter((s) => s.connected);
  const sourcesWithBuffer = mockCtx.createdSources.filter((s) => s.buffer !== null);
  // Persistent GainNodes: 4 per deck (trim, duck, fader, crossfade) + 4 per isolator (low, mid, high, sum) = 8 per deck = 16 + 1 masterBus = 17
  // Note: masterBus has no downstream connection (connected=false), so strictly 16 connected persistent GainNodes!
  const connectedGains = mockCtx.createdGains.filter((g) => g.connected);

  assert.equal(postStressAudit.persistentNodeCount, 34);
  assert.equal(postStressAudit.activeSourceNodeCount, 2);
  assert.equal(
    postStressAudit.ephemeralNodeCount,
    0,
    `Expected 0 ephemeral nodes after 50 jumps + onended, got ${postStressAudit.ephemeralNodeCount}`
  );
  assert.equal(
    postStressAudit.totalActiveNodeCount,
    36,
    `Expected strictly 36 steady-state nodes after 50 jumps, got ${postStressAudit.totalActiveNodeCount}`
  );
  assert.equal(
    connectedSources.length,
    2,
    `Leaked AudioBufferSourceNode detected: expected 2 connected, got ${connectedSources.length}`
  );
  assert.equal(
    sourcesWithBuffer.length,
    2,
    `Leaked AudioBuffer reference on stopped source: expected 2, got ${sourcesWithBuffer.length}`
  );
  assert.equal(
    connectedGains.length,
    16,
    `Leaked voiceFadeGain detected: expected 16 connected persistent GainNodes (8/deck), got ${connectedGains.length}`
  );

  console.log(
    `  [AUDIT] paused=${pausedAudit.totalActiveNodeCount} playing=${playingAudit.totalActiveNodeCount} post50Jumps=${postStressAudit.totalActiveNodeCount} (connectedSources=${connectedSources.length}, connectedGains=${connectedGains.length}, totalCreatedSources=${mockCtx.createdSources.length})`
  );

  engine.dispose();
  assert.equal(
    mockCtx.createdSources.filter((s) => s.connected).length,
    0,
    'dispose() must disconnect all AudioBufferSourceNodes'
  );
  assert.equal(
    mockCtx.createdGains.filter((g) => g.connected).length,
    0,
    'dispose() must disconnect all GainNodes'
  );
  host.dispose();
}

function test7Layer1StaticHygieneAudit(): void {
  const files = [
    'src/audio/DeckClock.ts',
    'src/audio/DeckChannel.ts',
    'src/audio/DualDeckEngine.ts',
  ];

  const forbiddenLayerRe = /from\s+['"].*(\/ui\/|\/platform\/|@capacitor)/;
  const forbiddenAnyRe = /:\s*any\b|\bas\s+any\b|<any>|@ts-ignore/;
  const forbiddenTodoRe = /\/\/\s*TODO\b/;
  const forbiddenParamValueRe = /\.(gain|frequency|Q|playbackRate|detune)\.value\s*=/;
  const forbiddenAudioCtxCtorRe = /\bnew\s+(?:webkit)?AudioContext\b/;
  const forbiddenWallClockRe = /\b(?:Date\.now|performance\.now)\s*\(/;

  for (const rel of files) {
    const raw = fs.readFileSync(path.join(ROOT, rel), 'utf8');
    const code = raw.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1');

    assert.ok(!forbiddenLayerRe.test(code), `Layer 1 import violation in ${rel}`);
    assert.ok(!forbiddenAnyRe.test(raw), `Forbidden any / ts-ignore in ${rel}`);
    assert.ok(!forbiddenTodoRe.test(raw), `Forbidden TODO comment in ${rel}`);
    assert.ok(!forbiddenParamValueRe.test(code), `Direct AudioParam .value = write in ${rel}`);
    assert.ok(!forbiddenAudioCtxCtorRe.test(code), `Forbidden new AudioContext() in ${rel}`);
    assert.ok(!forbiddenWallClockRe.test(code), `Forbidden Date.now()/performance.now() in ${rel}`);
  }
}

async function main(): Promise<void> {
  test1ClockZeroDrift1000RateChanges();
  test2ModuloLoopAndSlipMode();
  test3CrossfaderCurves();
  await test4BeatSyncAndPhaseAlignment();
  await test5AutoTrimAndReleaseBeforeDecode();
  await test6NodeAuditAnd50HotCueZeroLeaks();
  test7Layer1StaticHygieneAudit();
  console.log('ALL_STEP20_05_DUAL_DECK_ENGINE_INVARIANTS_PASSED');
}

void main().catch((err: unknown) => {
  console.error(err);
  process.exit(1);
});
