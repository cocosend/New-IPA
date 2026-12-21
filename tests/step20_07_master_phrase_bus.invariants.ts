/**
 * ARTSS DJ CREATOR — Step 20.07 (Modernization Step 7 of 15) Invariant Suite
 *
 * Verifies the complete Zero-Latency Output Path & Protected Phrase Sampler Bus:
 * 1. `MasterSoftClipper`: odd 4097-point curve (0 DC offset), exact Hann-DFT THD @ 1 kHz / 48 kHz
 *    (< 0.001% at -6 / -2.5 dBFS; [0.940..0.950] @ 0 dBFS; <= 0.9800 @ +3.5 / +6 dBFS, 0 samples > 1.0),
 *    default `oversample === 'none'`, `.curve` setter called strictly ONCE.
 * 2. Protected 110 Hz 24 dB/oct Butterworth HPF @ 44.1 kHz & 48 kHz: Float32 pole stability,
 *    exact attenuation at 40/55/110/400/1000 Hz, and calibrated `biquad_fallback` Q (-3.0103 dB).
 * 3. `PhraseSamplerBus`: Zero-Copy (0 extra RAM) vs Pinned (survives deck unload), tempo match
 *    clamped to [0.75, 1.35], mono choke groups, MAX_PHRASE_VOICES = 4 stealing, 0 leaked nodes.
 * 4. Ref-counted overlapping Auto-Ducking: stays ducked at -4.5 dB (~0.5957) until LAST voice ends.
 * 5. Full 2-deck graph audit: 39 persistent / 41 playing (<= 42), 0 Compressor/Delay/Stems,
 *    plus lazy VU/Clip meter attach/read/detach lifecycle.
 * 6. Layer 1 static hygiene audit on `MasterSoftClipper.ts` and `PhraseSamplerBus.ts`.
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
import type { DeckAudioContextLike, DeckBufferSourceNodeLike } from '../src/audio/DeckChannel';
import { DualDeckEngine } from '../src/audio/DualDeckEngine';
import {
  MAX_PHRASE_VOICES,
  PhraseSamplerBus,
  type DuckTarget,
} from '../src/audio/PhraseSamplerBus';
import type { AudioParamLike } from '../src/audio/dsp/ClickFreeParam';
import {
  BUTTERWORTH_Q_DB,
  computeButterworth2HP,
  computeMaxPoleRadius,
  evaluateCascadeComplexResponse,
  quantizeBiquadToFloat32,
} from '../src/audio/dsp/Lr4Coefficients';
import type {
  AudioNodeLike,
  BiquadFilterNodeLike,
  GainNodeLike,
} from '../src/audio/dsp/Lr4IsolatorNode';
import {
  MasterSoftClipper,
  evaluateSoftClipperSample,
  generateSoftClipperCurve,
  type AnalyserNodeLike,
  type MasterSoftClipperContextLike,
  type WaveShaperNodeLike,
} from '../src/audio/dsp/MasterSoftClipper';
import { ARCHITECTURE_LIMITS, type DeckId } from '../src/contracts';

const ROOT = process.cwd();

class MockAudioParam implements AudioParamLike {
  public value: number;
  public readonly defaultValue: number;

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
  public disconnectCalls = 0;
  public readonly targets = new Set<AudioNodeLike>();

  constructor(kind: string) {
    this.kind = kind;
  }

  public connect(destination: AudioNodeLike): AudioNodeLike {
    this.connected = true;
    this.targets.add(destination);
    return destination;
  }

  public disconnect(destination?: AudioNodeLike): void {
    this.disconnectCalls += 1;
    if (destination) {
      this.targets.delete(destination);
      this.connected = this.targets.size > 0;
      return;
    }
    this.targets.clear();
    this.connected = false;
  }
}

class MockGainNode extends MockNode implements GainNodeLike {
  public readonly gain: MockAudioParam;

  constructor(initial = 1.0) {
    super('GainNode');
    this.gain = new MockAudioParam(initial);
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

class MockWaveShaperNode extends MockNode implements WaveShaperNodeLike {
  private _curve: Float32Array<ArrayBuffer> | null = null;
  public curveSetCount = 0;
  public oversample: OverSampleType = 'none';

  constructor() {
    super('WaveShaperNode');
  }

  public get curve(): Float32Array<ArrayBuffer> | null {
    return this._curve;
  }

  public set curve(val: Float32Array<ArrayBuffer> | null) {
    this._curve = val;
    this.curveSetCount += 1;
  }
}

class MockAnalyserNode extends MockNode implements AnalyserNodeLike {
  public fftSize = 2048;
  public smoothingTimeConstant = 0.8;
  public injectedPostPreGainSignal = 0;
  public floatReadCalls = 0;

  constructor() {
    super('AnalyserNode');
  }

  public getFloatTimeDomainData(array: Float32Array<ArrayBuffer>): void {
    this.floatReadCalls += 1;
    const amp = this.injectedPostPreGainSignal;
    for (let i = 0; i < array.length; i++) {
      array[i] = amp * Math.sin((2 * Math.PI * i) / 32);
    }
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

  public start(when = 0, offset = 0): void {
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

class MockFullAudioContext
  implements DeckAudioContextLike, MasterSoftClipperContextLike, AudioContextLike
{
  public state: AudioContextState | 'interrupted' = 'running';
  public readonly sampleRate: number;
  public currentTime = 0;
  public readonly destination = new MockNode('AudioDestinationNode');
  public onstatechange: (() => void) | null = null;

  public readonly createdGains: MockGainNode[] = [];
  public readonly createdIirNodes: MockNode[] = [];
  public readonly createdBiquads: MockBiquadNode[] = [];
  public readonly createdWaveShapers: MockWaveShaperNode[] = [];
  public readonly createdAnalysers: MockAnalyserNode[] = [];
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
    return createWritableMockBuffer(channels, length, sampleRate);
  }

  public createGain(): MockGainNode {
    const n = new MockGainNode(1.0);
    this.createdGains.push(n);
    return n;
  }

  public createBiquadFilter(): MockBiquadNode {
    const n = new MockBiquadNode();
    this.createdBiquads.push(n);
    return n;
  }

  public createIIRFilter(): MockNode {
    const n = new MockNode('IIRFilterNode');
    this.createdIirNodes.push(n);
    return n;
  }

  public createWaveShaper(): MockWaveShaperNode {
    const n = new MockWaveShaperNode();
    this.createdWaveShapers.push(n);
    return n;
  }

  public createAnalyser(): MockAnalyserNode {
    const n = new MockAnalyserNode();
    this.createdAnalysers.push(n);
    return n;
  }

  public createBufferSource(): MockBufferSourceNode {
    const n = new MockBufferSourceNode();
    this.createdSources.push(n);
    return n;
  }

  public flushAllEndedSources(): void {
    for (const s of this.createdSources) {
      if (!s.ended && s.stoppedAt !== null) {
        s.fireEnded();
      }
    }
  }
}

function createWritableMockBuffer(
  channels: number,
  length: number,
  sampleRate: number,
  fillAmp = 0.25
): AudioBufferLike {
  const data: Float32Array[] = [];
  for (let ch = 0; ch < channels; ch++) {
    const arr = new Float32Array(length);
    if (fillAmp !== 0) {
      const omega = (2 * Math.PI * 220) / sampleRate;
      for (let i = 0; i < length; i++) {
        arr[i] = fillAmp * Math.sin(omega * i);
      }
    }
    data.push(arr);
  }
  return {
    length,
    numberOfChannels: channels,
    sampleRate,
    duration: length / sampleRate,
    copyFromChannel(
      destination: Float32Array<ArrayBuffer>,
      channelNumber: number,
      bufferOffset = 0
    ): void {
      const src = data[channelNumber];
      if (!src) {
        destination.fill(0);
        return;
      }
      for (let i = 0; i < destination.length; i++) {
        destination[i] = src[bufferOffset + i] ?? 0;
      }
    },
    copyToChannel(
      source: Float32Array<ArrayBuffer>,
      channelNumber: number,
      bufferOffset = 0
    ): void {
      const dst = data[channelNumber];
      if (!dst) return;
      for (let i = 0; i < source.length && bufferOffset + i < dst.length; i++) {
        dst[bufferOffset + i] = source[i] ?? 0;
      }
    },
  };
}

/**
 * Computes exact Hann-windowed DFT magnitude at integer bin `k` over `N` samples.
 */
function dftBinMagnitudeHann(samples: Float32Array, k: number): number {
  const n = samples.length;
  let re = 0;
  let im = 0;
  const twoPiOverN = (2 * Math.PI) / n;
  for (let i = 0; i < n; i++) {
    const w = 0.5 * (1 - Math.cos(twoPiOverN * i));
    const v = (samples[i] ?? 0) * w;
    const angle = twoPiOverN * k * i;
    re += v * Math.cos(angle);
    im -= v * Math.sin(angle);
  }
  return Math.hypot(re, im);
}

function measureSoftClipperSine(
  amp: number,
  curve: Float32Array
): { peak: number; thdPercent: number; overUnitySamples: number } {
  const fs = 48_000;
  const freqHz = 1000;
  const n = 4800; // Exactly 100 cycles at 48 kHz -> zero spectral leakage on Hann DFT bins 100*m
  const out = new Float32Array(n);
  let peak = 0;
  let overUnitySamples = 0;

  for (let i = 0; i < n; i++) {
    const x = amp * Math.sin((2 * Math.PI * freqHz * i) / fs);
    const y = evaluateSoftClipperSample(x, curve);
    out[i] = y;
    const ay = Math.abs(y);
    if (ay > peak) peak = ay;
    if (ay > 1.0) overUnitySamples += 1;
  }

  const fundamental = dftBinMagnitudeHann(out, 100);
  let harmonicPower = 0;
  for (let h = 2; h <= 9; h++) {
    const mag = dftBinMagnitudeHann(out, 100 * h);
    harmonicPower += mag * mag;
  }
  const thdPercent = fundamental > 1e-12 ? (Math.sqrt(harmonicPower) / fundamental) * 100 : 0;
  return { peak, thdPercent, overUnitySamples };
}

function test1SoftClipperCurveThdAndSingleCurveAssign(): void {
  assert.throws(() => generateSoftClipperCurve(4096), RangeError, 'Even curve length must throw');

  const curve = generateSoftClipperCurve(
    4097,
    ARCHITECTURE_LIMITS.SOFT_CLIP_KNEE,
    ARCHITECTURE_LIMITS.SOFT_CLIP_CEILING
  );
  assert.equal(curve.length, 4097);
  assert.equal(curve[2048], 0.0);
  assert.equal(Object.is(curve[2048], -0), false, 'Midpoint must be strict +0.0 (not -0.0)');

  const m050 = measureSoftClipperSine(0.5, curve);
  const m075 = measureSoftClipperSine(0.75, curve);
  const m100 = measureSoftClipperSine(1.0, curve);
  const m150 = measureSoftClipperSine(1.5, curve);
  const m200 = measureSoftClipperSine(2.0, curve);

  assert.ok(Math.abs(m050.peak - 0.5) < 1e-4, `amp=0.50 peak mismatch: ${m050.peak}`);
  assert.ok(m050.thdPercent < 0.001, `amp=0.50 THD ${m050.thdPercent}% >= 0.001%`);

  assert.ok(Math.abs(m075.peak - 0.75) < 1e-4, `amp=0.75 peak mismatch: ${m075.peak}`);
  assert.ok(m075.thdPercent < 0.001, `amp=0.75 THD ${m075.thdPercent}% >= 0.001%`);

  assert.ok(
    m100.peak >= 0.94 && m100.peak <= 0.95 && m100.peak <= 0.98,
    `amp=1.00 peak ${m100.peak} outside [0.940, 0.950]`
  );
  assert.ok(m150.peak <= 0.98, `amp=1.50 peak ${m150.peak} > 0.9800`);
  assert.ok(m200.peak <= 0.98, `amp=2.00 peak ${m200.peak} > 0.9800`);
  assert.equal(m200.overUnitySamples, 0, 'amp=2.00 (+6 dBFS) must have 0 samples > 1.0');

  // Verify default oversample === 'none' and .curve assigned strictly ONCE
  const mockCtx = new MockFullAudioContext(48_000);
  const clipper = new MasterSoftClipper(mockCtx);
  const shaper = mockCtx.createdWaveShapers[0];
  assert.ok(shaper, 'MasterSoftClipper must create 1 WaveShaperNode');
  assert.equal(clipper.getOversample(), 'none');
  assert.equal(shaper.oversample, 'none');
  assert.equal(shaper.curveSetCount, 1);

  clipper.setOversample('2x');
  clipper.setOversample('none');
  assert.equal(shaper.curveSetCount, 1, 'setOversample must NEVER reassign waveShaper.curve');
  clipper.dispose();

  console.log(
    `  [CLIPPER] @0.50(pk=${m050.peak.toFixed(4)}, thd=${m050.thdPercent.toFixed(5)}%) @0.75(pk=${m075.peak.toFixed(4)}, thd=${m075.thdPercent.toFixed(5)}%) @1.00(pk=${m100.peak.toFixed(4)}) @2.00(pk=${m200.peak.toFixed(4)}, over1=${m200.overUnitySamples}) curveSets=1`
  );
}

function test2PhraseHpf110HzResponseAndBiquadFallback(): void {
  for (const fs of [44_100, 48_000]) {
    const hp2F64 = computeButterworth2HP(ARCHITECTURE_LIMITS.PHRASE_HPF_HZ, fs);
    const hp2F32 = quantizeBiquadToFloat32(hp2F64);
    const maxPole = computeMaxPoleRadius(hp2F32.a);
    assert.ok(maxPole < 0.9999, `Float32 HPF @ ${fs} Hz pole unstable: ${maxPole}`);

    const cascade = [hp2F32, hp2F32];
    const r40 = evaluateCascadeComplexResponse(cascade, 40, fs).magDb;
    const r55 = evaluateCascadeComplexResponse(cascade, 55, fs).magDb;
    const r110 = evaluateCascadeComplexResponse(cascade, 110, fs).magDb;
    const r400 = evaluateCascadeComplexResponse(cascade, 400, fs).magDb;
    const r1000 = evaluateCascadeComplexResponse(cascade, 1000, fs).magDb;

    assert.ok(r40 <= -34.0, `@40 Hz (${fs} Hz): ${r40.toFixed(2)} dB > -34.0 dB`);
    assert.ok(r55 <= -24.0, `@55 Hz (${fs} Hz): ${r55.toFixed(2)} dB > -24.0 dB`);
    assert.ok(
      r110 >= -6.15 && r110 <= -5.9,
      `@110 Hz (${fs} Hz): ${r110.toFixed(2)} dB outside [-6.15, -5.90] dB`
    );
    assert.ok(r400 >= -0.15, `@400 Hz (${fs} Hz): ${r400.toFixed(3)} dB < -0.15 dB`);
    assert.ok(r1000 >= -0.05, `@1000 Hz (${fs} Hz): ${r1000.toFixed(4)} dB < -0.05 dB`);

    console.log(
      `  [HPF-110 @ ${fs} Hz] pole=${maxPole.toFixed(6)} | 40Hz=${r40.toFixed(2)}dB | 55Hz=${r55.toFixed(2)}dB | 110Hz=${r110.toFixed(2)}dB | 400Hz=${r400.toFixed(3)}dB | 1kHz=${r1000.toFixed(4)}dB`
    );
  }

  // Verify calibrated biquad_fallback Q = -3.0103 dB
  const mockCtx = new MockFullAudioContext(48_000);
  const mem = new AudioMemoryManager({ yieldForGcImpl: async () => {} });
  const bus = new PhraseSamplerBus(mockCtx, mem, { preferBiquadFallback: true });
  assert.equal(bus.getFilterBackend(), 'biquad_fallback');
  assert.equal(mockCtx.createdBiquads.length, 2);
  for (const bq of mockCtx.createdBiquads) {
    assert.equal(bq.type, 'highpass');
    assert.equal(bq.frequency.value, 110);
    assert.ok(
      Math.abs(bq.Q.value - BUTTERWORTH_Q_DB) <= 0.001,
      `Expected calibrated Q=${BUTTERWORTH_Q_DB} dB, got ${bq.Q.value}`
    );
  }
  bus.dispose();
}

async function test3ZeroCopyPinnedChokePolyphonyAndZeroLeaks(): Promise<void> {
  const mockCtx = new MockFullAudioContext(48_000);
  mockCtx.currentTime = 1.0;
  const hostEnv: AudioContextHostEnvironment = {
    createAudioContext: () => mockCtx,
    setTimeout: (_cb, _ms) => 1 as HostTimerId,
    clearTimeout: () => {},
    nowMs: () => 1000,
    isDocumentHidden: () => false,
  };
  const host = new AudioContextHost({ environment: hostEnv });
  const mem = new AudioMemoryManager({ yieldForGcImpl: async () => {} });
  const engine = new DualDeckEngine({ audioContextHost: host, memoryManager: mem });
  const phraseBus = new PhraseSamplerBus(mockCtx, mem);
  const masterSink = mockCtx.createGain();
  phraseBus.connectToMaster(masterSink);

  const deckBuf = createWritableMockBuffer(2, 48_000 * 20, 48_000); // 20 s stereo
  await engine.getDeck('A').loadTrack({
    trackId: 'zc-track',
    bpm: 120,
    decodeNext: async () => deckBuf,
  });

  // 1. Zero-Copy trigger: 0 extra RAM bytes, exact offset & tempo ratio
  const bytesBeforeZc = mem.getSnapshot().totalBytes;
  const zcHandle = phraseBus.triggerPhrase({
    source: { kind: 'zero_copy', buffer: deckBuf, sliceStartSec: 4.0, sliceEndSec: 8.0 },
    scheduledCtxTime: 1.0,
    slipOffsetSec: 0.02,
    originalBpm: 120,
    targetMasterBpm: 128,
    chokeGroup: 'pad-A',
  });
  assert.ok(zcHandle !== null);
  assert.equal(mem.getSnapshot().totalBytes, bytesBeforeZc, 'Zero-Copy must add 0 RAM bytes');
  assert.ok(Math.abs(zcHandle.startOffsetSec - 4.02) < 1e-9);
  assert.ok(Math.abs(zcHandle.playbackRate - 128 / 120) < 1e-6);
  const zcSrc = mockCtx.createdSources[mockCtx.createdSources.length - 1];
  assert.ok(zcSrc && zcSrc.buffer === deckBuf, 'Zero-Copy AudioBufferSourceNode must reference deckBuffer directly');

  // Extreme tempo clamp test: 200 / 100 -> strictly clamped to 1.35
  const extremeHandle = phraseBus.triggerPhrase({
    source: { kind: 'zero_copy', buffer: deckBuf, sliceStartSec: 0, sliceEndSec: 2.0 },
    scheduledCtxTime: 1.0,
    originalBpm: 100,
    targetMasterBpm: 200,
    chokeGroup: 'pad-A', // Also tests choke group replacement of zcHandle!
  });
  assert.ok(extremeHandle !== null);
  assert.equal(extremeHandle.playbackRate, 1.35);
  assert.equal(phraseBus.getActiveVoiceCount(), 1, 'Choke group must replace prior voice');
  assert.ok(zcSrc.stoppedAt !== null, 'Choked previous voice must be stopped');

  // 2. Pinned phrase survives full deck unload!
  const pinnedEntry = mem.extractPinnedSlice({
    pinnedId: 'pin-hook-1',
    sourceBuffer: deckBuf,
    startSec: 8.0,
    endSec: 12.0,
    createBuffer: (ch, len, sr) => mockCtx.createBuffer(ch, len, sr),
  });
  engine.getDeck('A').unloadTrack();
  assert.equal(mem.getSnapshot().deckABytes, 0, 'Deck A buffer must be completely unloaded');

  const pinHandle = phraseBus.triggerPhrase({
    source: { kind: 'pinned', pinnedId: 'pin-hook-1' },
    scheduledCtxTime: 1.5,
    chokeGroup: 'pad-pin',
  });
  assert.ok(pinHandle !== null, 'Pinned phrase must play even after source deck is unloaded');
  const pinSrc = mockCtx.createdSources[mockCtx.createdSources.length - 1];
  assert.ok(pinSrc && pinSrc.buffer === pinnedEntry.buffer);

  // 3. Global polyphony cap MAX_PHRASE_VOICES = 4 across 6 distinct choke groups
  for (let i = 0; i < 6; i++) {
    phraseBus.triggerPhrase({
      source: { kind: 'pinned', pinnedId: 'pin-hook-1' },
      scheduledCtxTime: 2.0 + i * 0.05,
      chokeGroup: `poly-${i}`,
      loop: true,
    });
    assert.ok(
      phraseBus.getActiveVoiceCount() <= MAX_PHRASE_VOICES,
      `Active phrase voices ${phraseBus.getActiveVoiceCount()} exceeded MAX_PHRASE_VOICES=${MAX_PHRASE_VOICES}`
    );
  }
  assert.equal(phraseBus.getActiveVoiceCount(), 4);

  // Stop all & fire all onended callbacks -> strictly 0 leaked ephemeral nodes or sources
  phraseBus.stopAll(3.0);
  mockCtx.flushAllEndedSources();

  const postNodes = phraseBus.getNodeCount();
  assert.equal(phraseBus.getActiveVoiceCount(), 0);
  assert.equal(postNodes.persistent, 3);
  assert.equal(postNodes.ephemeral, 0);
  assert.equal(postNodes.total, 3);
  assert.equal(
    mockCtx.createdSources.filter((s) => s.connected || s.buffer !== null).length,
    0,
    'Zero leaked PhraseSamplerBus AudioBufferSourceNodes allowed'
  );

  console.log(
    `  [PHRASE] zeroCopyExtraBytes=0 extremeRate=${extremeHandle.playbackRate} pinnedAfterUnload=OK polyCap=${MAX_PHRASE_VOICES} postCleanupEphemeral=${postNodes.ephemeral}`
  );

  phraseBus.dispose();
  engine.dispose();
  host.dispose();
}

function test4OverlappingRefCountedAutoDucking(): void {
  const mockCtx = new MockFullAudioContext(48_000);
  mockCtx.currentTime = 1.0;
  const mem = new AudioMemoryManager({ yieldForGcImpl: async () => {} });
  const phraseBus = new PhraseSamplerBus(mockCtx, mem);
  const buf = createWritableMockBuffer(2, 48_000 * 4, 48_000);

  let currentDeckADuckGain = 1.0;
  const duckHistory: Array<{ gain: number; tau?: number }> = [];
  const deckATarget: DuckTarget = {
    deckId: 'A' as DeckId,
    setDuckGain(gain: number, _atCtxTime?: number, tau?: number): void {
      currentDeckADuckGain = gain;
      duckHistory.push({ gain, tau });
    },
  };

  const expectedDuckLinear = Math.pow(10, -4.5 / 20); // ~0.59566

  // Trigger Voice 1 (pad-1) & Voice 2 (pad-2) overlapping on Deck A
  const v1 = phraseBus.triggerPhrase({
    source: { kind: 'zero_copy', buffer: buf, sliceStartSec: 0, sliceEndSec: 2 },
    scheduledCtxTime: 1.0,
    chokeGroup: 'pad-1',
    duckTargets: [deckATarget],
  });
  const src1 = mockCtx.createdSources[mockCtx.createdSources.length - 1];
  assert.ok(v1 && src1);
  assert.ok(
    Math.abs(currentDeckADuckGain - expectedDuckLinear) < 1e-4,
    `Expected Deck A ducked to ~0.5957, got ${currentDeckADuckGain}`
  );

  const v2 = phraseBus.triggerPhrase({
    source: { kind: 'zero_copy', buffer: buf, sliceStartSec: 0, sliceEndSec: 3 },
    scheduledCtxTime: 1.2,
    chokeGroup: 'pad-2',
    duckTargets: [deckATarget],
  });
  const src2 = mockCtx.createdSources[mockCtx.createdSources.length - 1];
  assert.ok(v2 && src2);
  assert.ok(Math.abs(currentDeckADuckGain - expectedDuckLinear) < 1e-4);

  // Voice 1 finishes first -> Deck A MUST STAY ducked!
  src1.fireEnded();
  assert.ok(
    Math.abs(currentDeckADuckGain - expectedDuckLinear) < 1e-4,
    `Deck A unducked prematurely while Voice 2 still active (got ${currentDeckADuckGain})`
  );

  // Voice 2 finishes -> Deck A smoothly releases back to 1.0!
  src2.fireEnded();
  assert.equal(currentDeckADuckGain, 1.0, 'Deck A must return to 1.0 after last overlapping voice ends');

  console.log(
    `  [DUCKING] overlapDepth=${expectedDuckLinear.toFixed(4)} (-4.5 dB) afterV1End=STAYED_DUCKED afterV2End=${currentDeckADuckGain.toFixed(1)} transitions=${duckHistory.length}`
  );
  phraseBus.dispose();
}

async function test5EndToEndGraphAuditAndLazyVuMeter(): Promise<void> {
  const mockCtx = new MockFullAudioContext(48_000);
  const hostEnv: AudioContextHostEnvironment = {
    createAudioContext: () => mockCtx,
    setTimeout: (_cb, _ms) => 1 as HostTimerId,
    clearTimeout: () => {},
    nowMs: () => 0,
    isDocumentHidden: () => false,
  };
  const host = new AudioContextHost({ environment: hostEnv });
  const mem = new AudioMemoryManager({ yieldForGcImpl: async () => {} });

  const masterClipper = new MasterSoftClipper(mockCtx);
  masterClipper.connectOutputTo(mockCtx.destination);

  const engine = new DualDeckEngine({
    audioContextHost: host,
    memoryManager: mem,
    masterInputNode: masterClipper.getInputNode(),
  });
  const phraseBus = new PhraseSamplerBus(mockCtx, mem);
  phraseBus.connectToMaster(masterClipper.getInputNode());

  // Paused baseline audit: 34 + 3 + 2 = 39 persistent nodes, 0 AnalyserNode while hidden
  const pausedDual = engine.getAudioGraphAudit();
  const pausedPhrase = phraseBus.getNodeCount();
  const pausedMaster = masterClipper.getNodeCount();
  const totalPaused = pausedDual.persistentNodeCount + pausedPhrase.persistent + pausedMaster.core;

  assert.equal(pausedDual.persistentNodeCount, 34);
  assert.equal(pausedPhrase.persistent, 3);
  assert.equal(pausedMaster.core, 2);
  assert.equal(pausedMaster.meter, 0);
  assert.equal(mockCtx.createdAnalysers.length, 0, 'AnalyserNode must NOT be created while meter is hidden');
  assert.equal(totalPaused, 39);
  assert.equal(pausedDual.compressorNodeCount, 0);
  assert.equal(pausedDual.delayNodeCount, 0);
  assert.equal(pausedDual.stemsNodeCount, 0);

  // Load & play both decks -> strictly 41 active nodes (<= 42!)
  const bufA = createWritableMockBuffer(2, 48_000 * 30, 48_000);
  const bufB = createWritableMockBuffer(2, 48_000 * 30, 48_000);
  await engine.getDeck('A').loadTrack({ trackId: 'a', bpm: 128, decodeNext: async () => bufA });
  await engine.getDeck('B').loadTrack({ trackId: 'b', bpm: 128, decodeNext: async () => bufB });
  engine.playDeck('A', 0);
  engine.playDeck('B', 0);

  const playingDual = engine.getAudioGraphAudit();
  const totalPlaying = playingDual.totalActiveNodeCount + pausedPhrase.total + pausedMaster.total;
  assert.equal(totalPlaying, 41, `Expected 41 total nodes for 2 playing decks, got ${totalPlaying}`);
  assert.ok(totalPlaying <= 42);

  // Lazy VU / Clip meter lifecycle
  const silentBeforeAttach = masterClipper.readMeterSnapshot();
  assert.equal(silentBeforeAttach.peakLinear, 0);
  assert.equal(silentBeforeAttach.isSoftClipping, false);

  assert.equal(masterClipper.attachMeterTap(), true);
  assert.equal(masterClipper.getNodeCount().meter, 1);
  assert.equal(mockCtx.createdAnalysers.length, 1);

  const analyser = mockCtx.createdAnalysers[0];
  assert.ok(analyser);
  assert.equal(analyser.fftSize, 256);
  // Post-pre-gain 0.55 => bus peak = 1.10 > knee (0.80) and > 1.0 (ceiling active)
  analyser.injectedPostPreGainSignal = 0.55;
  const hotSnap = masterClipper.readMeterSnapshot();
  assert.ok(Math.abs(hotSnap.peakLinear - 1.1) < 0.01, `Expected bus peak ~1.10, got ${hotSnap.peakLinear}`);
  assert.equal(hotSnap.isSoftClipping, true);
  assert.equal(hotSnap.isCeilingActive, true);
  assert.equal(analyser.floatReadCalls, 1);

  masterClipper.detachMeterTap();
  assert.equal(masterClipper.getNodeCount().meter, 0);
  assert.ok(analyser.disconnectCalls >= 1, 'detachMeterTap must call analyser.disconnect()');

  console.log(
    `  [FULL-GRAPH] persistent=${totalPaused} (34+3+2) playing=${totalPlaying} (<=42) comp=0 delay=0 stems=0 lazyMeterPeak=${hotSnap.peakLinear.toFixed(2)} clip=${hotSnap.isSoftClipping}`
  );

  phraseBus.dispose();
  engine.dispose();
  masterClipper.dispose();
  host.dispose();
}

function test6Layer1StaticHygieneAudit(): void {
  const files = [
    'src/audio/dsp/MasterSoftClipper.ts',
    'src/audio/PhraseSamplerBus.ts',
  ];

  const forbiddenLayerRe = /from\s+['"].*(\/ui\/|\/platform\/|@capacitor)/;
  const forbiddenAnyRe = /:\s*any\b|\bas\s+any\b|<any>|@ts-ignore/;
  const forbiddenTodoRe = /\/\/\s*TODO\b/;
  const forbiddenParamValueRe = /\.(gain|frequency|Q|playbackRate|detune)\.value\s*=/;
  const forbiddenCompOrDelayRe = /\b(?:createDynamicsCompressor|DynamicsCompressorNode|createDelay)\b/;

  for (const rel of files) {
    const raw = fs.readFileSync(path.join(ROOT, rel), 'utf8');
    const code = raw.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1');

    assert.ok(!forbiddenLayerRe.test(code), `Layer 1 import violation in ${rel}`);
    assert.ok(!forbiddenAnyRe.test(raw), `Forbidden any / ts-ignore in ${rel}`);
    assert.ok(!forbiddenTodoRe.test(raw), `Forbidden TODO comment in ${rel}`);
    assert.ok(!forbiddenParamValueRe.test(code), `Direct AudioParam .value = write in ${rel}`);
    assert.ok(!forbiddenCompOrDelayRe.test(raw), `Forbidden Compressor/Delay reference in ${rel}`);
  }
}

async function main(): Promise<void> {
  test1SoftClipperCurveThdAndSingleCurveAssign();
  test2PhraseHpf110HzResponseAndBiquadFallback();
  await test3ZeroCopyPinnedChokePolyphonyAndZeroLeaks();
  test4OverlappingRefCountedAutoDucking();
  await test5EndToEndGraphAuditAndLazyVuMeter();
  test6Layer1StaticHygieneAudit();
  console.log('ALL_STEP20_07_MASTER_PHRASE_BUS_INVARIANTS_PASSED');
}

void main().catch((err: unknown) => {
  console.error(err);
  process.exit(1);
});
