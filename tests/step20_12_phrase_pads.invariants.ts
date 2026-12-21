/**
 * ARTSS DJ CREATOR — Step 12 Invariant Suite: Tab «ФРАЗЫ» (Auto-Phrase Pads,
 * Pin-Bank Survival, Alternatives Cycling, Quantize Bar & Live Sync)
 *
 * Strictly headless Node verification (0 browser/jsdom dependencies, 0 `any`).
 */

import fs from 'node:fs';
import path from 'node:path';
import type {
  DeckId,
  PhraseCandidate,
  PhraseSlot,
  PhraseSlotIndex,
  QuantizeDivision,
  TrackAnalysisResult,
} from '../src/contracts';
import {
  AudioContextHost,
  type AudioContextLike,
} from '../src/audio/AudioContextHost';
import {
  AudioMemoryManager,
  type AudioBufferLike,
} from '../src/audio/AudioMemoryManager';
import type {
  DeckAudioContextLike,
  DeckBufferSourceNodeLike,
} from '../src/audio/DeckChannel';
import { DualDeckEngine } from '../src/audio/DualDeckEngine';
import { PhrasePadController } from '../src/audio/PhrasePadController';
import { PhraseSamplerBus } from '../src/audio/PhraseSamplerBus';
import {
  QuantizedLookaheadScheduler,
  type LookaheadSchedulerEnv,
} from '../src/audio/QuantizedLookaheadScheduler';
import type { AudioParamLike } from '../src/audio/dsp/ClickFreeParam';
import type {
  AudioNodeLike,
  BiquadFilterNodeLike,
  GainNodeLike,
} from '../src/audio/dsp/Lr4IsolatorNode';
import type {
  CapacitorHapticsImpactStyle,
  CapacitorHapticsPluginLike,
} from '../src/platform/capacitorRuntime';
import {
  PhrasePadViewController,
  type PhraseDomElementLike,
  type PhrasePadElementRefs,
  type PhraseTextElementLike,
} from '../src/ui/controls/PhrasePadViewController';
import { QuantizeBarController } from '../src/ui/controls/QuantizeBarController';
import { HapticsController } from '../src/ui/input/HapticsController';
import {
  MultiTouchManager,
  type PointerEventLike,
  type PointerEventTypeName,
  type SurfaceRectLike,
} from '../src/ui/input/MultiTouchManager';

function assert(condition: boolean, message: string): void {
  if (!condition) {
    throw new Error(`[STEP20_12_ASSERT_FAIL] ${message}`);
  }
}

function assertApprox(actual: number, expected: number, tol: number, label: string): void {
  if (!Number.isFinite(actual) || Math.abs(actual - expected) > tol) {
    throw new Error(
      `[STEP20_12_ASSERT_FAIL] ${label}: expected ${expected} ± ${tol}, got ${actual}`
    );
  }
}

// =============================================================================
// Headless Web Audio & Pointer Fakes
// =============================================================================

class FakeAudioParam implements AudioParamLike {
  public value: number;
  constructor(initial = 0) {
    this.value = initial;
  }
  setValueAtTime(v: number): AudioParamLike {
    this.value = v;
    return this;
  }
  linearRampToValueAtTime(v: number): AudioParamLike {
    this.value = v;
    return this;
  }
  exponentialRampToValueAtTime(v: number): AudioParamLike {
    this.value = v;
    return this;
  }
  setTargetAtTime(v: number): AudioParamLike {
    this.value = v;
    return this;
  }
  setValueCurveAtTime(values: Float32Array | number[]): AudioParamLike {
    const last = values[values.length - 1];
    if (typeof last === 'number') this.value = last;
    return this;
  }
  cancelScheduledValues(): AudioParamLike {
    return this;
  }
  cancelAndHoldAtTime(): AudioParamLike {
    return this;
  }
}

class FakeAudioNode implements AudioNodeLike {
  connect(dest: AudioNodeLike): AudioNodeLike | void {
    return dest;
  }
  disconnect(): void {
    // no-op
  }
}

class FakeGainNode extends FakeAudioNode implements GainNodeLike {
  public readonly gain = new FakeAudioParam(1);
}

class FakeBiquadFilterNode extends FakeAudioNode implements BiquadFilterNodeLike {
  public type: BiquadFilterType = 'lowpass';
  public readonly frequency = new FakeAudioParam(350);
  public readonly Q = new FakeAudioParam(1);
  public readonly gain = new FakeAudioParam(0);
}

class FakeAudioBuffer implements AudioBufferLike {
  public readonly length: number;
  public readonly numberOfChannels: number;
  public readonly sampleRate: number;
  public readonly duration: number;
  private readonly channels: Float32Array<ArrayBuffer>[];

  constructor(channels: number, length: number, sampleRate: number, fillValue = 0.25) {
    this.numberOfChannels = channels;
    this.length = length;
    this.sampleRate = sampleRate;
    this.duration = length / sampleRate;
    this.channels = [];
    for (let c = 0; c < channels; c++) {
      const arr = new Float32Array(new ArrayBuffer(length * 4));
      if (fillValue !== 0 && length <= 200_000) {
        arr.fill(fillValue);
      }
      this.channels.push(arr);
    }
  }

  copyFromChannel(
    destination: Float32Array<ArrayBuffer>,
    channelNumber: number,
    bufferOffset = 0
  ): void {
    const src = this.channels[channelNumber];
    if (!src) return;
    const end = Math.min(src.length, bufferOffset + destination.length);
    const count = Math.max(0, end - bufferOffset);
    if (count > 0) {
      destination.set(src.subarray(bufferOffset, bufferOffset + count), 0);
    }
  }

  copyToChannel(
    source: Float32Array<ArrayBuffer>,
    channelNumber: number,
    bufferOffset = 0
  ): void {
    const dst = this.channels[channelNumber];
    if (!dst) return;
    const count = Math.min(source.length, Math.max(0, dst.length - bufferOffset));
    if (count > 0) {
      dst.set(source.subarray(0, count), bufferOffset);
    }
  }
}

class FakeBufferSourceNode extends FakeAudioNode implements DeckBufferSourceNodeLike {
  public buffer: AudioBufferLike | null = null;
  public loop = false;
  public loopStart = 0;
  public loopEnd = 0;
  public readonly playbackRate = new FakeAudioParam(1);
  public onended: (() => void) | null = null;
  public startedAt: number | null = null;
  public startOffset = 0;
  public stoppedAt: number | null = null;

  start(when = 0, offset = 0): void {
    this.startedAt = when;
    this.startOffset = offset;
  }

  stop(when = 0): void {
    this.stoppedAt = when;
  }

  fireEnded(): void {
    const cb = this.onended;
    this.onended = null;
    cb?.();
  }
}

class FakeAudioContext implements DeckAudioContextLike, AudioContextLike {
  public state: AudioContextState | 'interrupted' = 'running';
  public readonly sampleRate = 48_000;
  public currentTime = 10.0;
  public readonly baseLatency = 0.005;
  public readonly outputLatency = 0.01;
  public readonly destination = new FakeAudioNode();
  public onstatechange: (() => void) | null = null;
  public readonly createdSources: FakeBufferSourceNode[] = [];
  public resumeCount = 0;

  async resume(): Promise<void> {
    this.resumeCount += 1;
    this.state = 'running';
  }
  async suspend(): Promise<void> {
    this.state = 'suspended';
  }
  async close(): Promise<void> {
    this.state = 'closed';
  }
  createBuffer(channels: number, length: number, sampleRate: number): FakeAudioBuffer {
    return new FakeAudioBuffer(channels, length, sampleRate, 0);
  }
  createGain(): GainNodeLike {
    return new FakeGainNode();
  }
  createBiquadFilter(): BiquadFilterNodeLike {
    return new FakeBiquadFilterNode();
  }
  createIIRFilter(): AudioNodeLike {
    return new FakeAudioNode();
  }
  createBufferSource(): FakeBufferSourceNode {
    const src = new FakeBufferSourceNode();
    this.createdSources.push(src);
    return src;
  }
}

class VirtualTimerQueue {
  private nextId = 1;
  private readonly timers = new Map<number, { fn: () => void; ms: number }>();

  public setTimeout = (fn: () => void, ms: number): number => {
    const id = this.nextId++;
    this.timers.set(id, { fn, ms });
    return id;
  };

  public clearTimeout = (handle: unknown): void => {
    if (typeof handle === 'number') {
      this.timers.delete(handle);
    }
  };

  public flushOne(): boolean {
    const first = this.timers.entries().next();
    if (first.done) return false;
    const [id, entry] = first.value;
    this.timers.delete(id);
    entry.fn();
    return true;
  }

  public size(): number {
    return this.timers.size;
  }
}

class FakeDomElement implements PhraseDomElementLike, PhraseTextElementLike {
  private readonly listeners = new Map<
    PointerEventTypeName,
    Set<(ev: PointerEventLike) => void>
  >();
  public readonly attrs = new Map<string, string>();
  public readonly styleProps = new Map<string, string>();
  public styleWriteCount = 0;
  public textContent: string | null = '';

  public readonly style = {
    setProperty: (name: string, value: string): void => {
      this.styleProps.set(name, value);
      this.styleWriteCount += 1;
    },
  };

  addEventListener(
    type: PointerEventTypeName,
    listener: (ev: PointerEventLike) => void
  ): void {
    let set = this.listeners.get(type);
    if (!set) {
      set = new Set();
      this.listeners.set(type, set);
    }
    set.add(listener);
  }

  removeEventListener(
    type: PointerEventTypeName,
    listener: (ev: PointerEventLike) => void
  ): void {
    this.listeners.get(type)?.delete(listener);
  }

  getBoundingClientRect(): SurfaceRectLike {
    return { left: 0, top: 0, width: 160, height: 60 };
  }

  setAttribute(name: string, value: string): void {
    this.attrs.set(name, value);
  }

  dispatch(type: PointerEventTypeName, pointerId: number): void {
    const ev: PointerEventLike = { pointerId, clientX: 20, clientY: 20, button: 0 };
    const set = this.listeners.get(type);
    if (!set) return;
    for (const fn of [...set]) {
      fn(ev);
    }
  }
}

function makeFakeAnalysis(trackId: string, bpm: number, durationSec: number): TrackAnalysisResult {
  const barSec = (4 * 60) / bpm;

  const makeCandidates = (
    archetype: 'vocal' | 'hook' | 'riser' | 'groove',
    label: 'ВОКАЛ' | 'ХУК' | 'РАЗГОН' | 'ГРУВ',
    baseBar: number
  ): readonly PhraseCandidate[] => [
    {
      id: `${trackId}-${archetype}-0`,
      archetype,
      label,
      startSec: baseBar * barSec,
      endSec: (baseBar + 4) * barSec,
      startBar: baseBar,
      endBar: baseBar + 4,
      bars: 4,
      score: 0.92,
      vocalModulation4Hz: 0.8,
      noveltyPeak: 0.5,
      chromaRepeatScore: 0.6,
    },
    {
      id: `${trackId}-${archetype}-1`,
      archetype,
      label,
      startSec: (baseBar + 4) * barSec,
      endSec: (baseBar + 8) * barSec,
      startBar: baseBar + 4,
      endBar: baseBar + 8,
      bars: 4,
      score: 0.84,
      vocalModulation4Hz: 0.7,
      noveltyPeak: 0.45,
      chromaRepeatScore: 0.55,
    },
    {
      id: `${trackId}-${archetype}-2`,
      archetype,
      label,
      startSec: (baseBar + 8) * barSec,
      endSec: (baseBar + 12) * barSec,
      startBar: baseBar + 8,
      endBar: baseBar + 12,
      bars: 4,
      score: 0.78,
      vocalModulation4Hz: 0.65,
      noveltyPeak: 0.4,
      chromaRepeatScore: 0.5,
    },
    {
      id: `${trackId}-${archetype}-3`,
      archetype,
      label,
      startSec: (baseBar + 12) * barSec,
      endSec: (baseBar + 16) * barSec,
      startBar: baseBar + 12,
      endBar: baseBar + 16,
      bars: 4,
      score: 0.71,
      vocalModulation4Hz: 0.6,
      noveltyPeak: 0.35,
      chromaRepeatScore: 0.45,
    },
  ];

  const makeSlot = (
    slotIndex: PhraseSlotIndex,
    archetype: 'vocal' | 'hook' | 'riser' | 'groove',
    label: 'ВОКАЛ' | 'ХУК' | 'РАЗГОН' | 'ГРУВ',
    baseBar: number
  ): PhraseSlot => {
    const alts = makeCandidates(archetype, label, baseBar);
    const primary = alts[0];
    if (!primary) throw new Error('Expected primary candidate');
    return {
      slotIndex,
      archetype,
      label,
      startSec: primary.startSec,
      endSec: primary.endSec,
      startBar: primary.startBar,
      endBar: primary.endBar,
      bars: primary.bars,
      score: primary.score,
      isPinned: false,
      pinnedId: null,
      pinnedBytes: 0,
      triggerMode: 'latch',
      state: 'ready',
      alternatives: alts,
    };
  };

  return {
    trackId,
    schemaVersion: 1,
    durationSec,
    sampleRate: 48_000,
    bpm,
    bpmConfidence: 0.96,
    beatOffsetSec: 0,
    firstDownbeatSec: 0,
    barDurationSec: barSec,
    numBars: Math.floor(durationSec / barSec),
    camelotKey: '8A',
    keyConfidence: 0.9,
    integratedLufs: -11.5,
    autoGainDb: -2.5,
    truePeakDbfs: -0.6,
    phraseSlots: [
      makeSlot(0, 'vocal', 'ВОКАЛ', 2),
      makeSlot(1, 'hook', 'ХУК', 6),
      makeSlot(2, 'riser', 'РАЗГОН', 10),
      makeSlot(3, 'groove', 'ГРУВ', 14),
    ],
    waveform: {
      columns: 128,
      durationSec,
      bands: new Uint8Array(new ArrayBuffer(128 * 3)),
    },
    analysisTimeMs: 120,
    ssmBytes: 36_864,
  };
}

interface Harness {
  ctx: FakeAudioContext;
  timers: VirtualTimerQueue;
  host: AudioContextHost;
  memory: AudioMemoryManager;
  engine: DualDeckEngine;
  bus: PhraseSamplerBus;
  scheduler: QuantizedLookaheadScheduler;
  controller: PhrasePadController;
}

function createHarness(pinnedPoolLimitBytes?: number): Harness {
  const ctx = new FakeAudioContext();
  const timers = new VirtualTimerQueue();
  const host = new AudioContextHost({
    environment: {
      createAudioContext: () => ctx,
      setTimeout: timers.setTimeout,
      clearTimeout: timers.clearTimeout,
    },
  });
  host.ensureContext();

  const memory = new AudioMemoryManager({
    profile: 'iphone_400mb',
    pinnedPoolLimitBytes,
    yieldForGcImpl: async () => {},
  });
  const engine = new DualDeckEngine({
    audioContextHost: host,
    memoryManager: memory,
    context: ctx,
  });
  const bus = new PhraseSamplerBus(ctx, memory);
  const schedulerEnv: LookaheadSchedulerEnv = {
    getCurrentTime: () => ctx.currentTime,
    setTimeout: timers.setTimeout,
    clearTimeout: timers.clearTimeout,
    isClockActive: () => host.isClockActive(),
    onClockActiveChange: (cb) => host.onClockActiveChange(cb),
  };
  const scheduler = new QuantizedLookaheadScheduler(schedulerEnv);
  const controller = new PhrasePadController({
    audioContextHost: host,
    dualDeckEngine: engine,
    scheduler,
    phraseBus: bus,
    memoryManager: memory,
    createAudioBuffer: (ch, len, sr) => new FakeAudioBuffer(ch, len, sr, 0),
  });

  return { ctx, timers, host, memory, engine, bus, scheduler, controller };
}

async function loadDeckTrack(
  h: Harness,
  deckId: DeckId,
  trackId: string,
  bpm: number,
  durationSec: number
): Promise<TrackAnalysisResult> {
  const buf = new FakeAudioBuffer(2, Math.round(durationSec * 48_000), 48_000, 0.25);
  await h.engine.getDeck(deckId).loadTrack({
    trackId,
    bpm,
    beatOffsetSec: 0,
    decodeNext: async () => buf,
  });
  const analysis = makeFakeAnalysis(trackId, bpm, durationSec);
  h.controller.applyTrackAnalysis(deckId, trackId, analysis);
  return analysis;
}

// =============================================================================
// Test 1: Lifecycle (empty->analyzing->ready->queued->playing->ready),
//         Competing Pad Cancellation, 30 ms Late-Tap Grace & Tempo Reschedule
// =============================================================================
async function test1LifecycleGraceAndReschedule(): Promise<void> {
  const h = createHarness();
  assert(h.controller.getSlot('A', 0).state === 'empty', 'Initial pad state must be empty');

  h.controller.markDeckAnalyzing('A', 'track-128');
  assert(h.controller.getSlot('A', 0).state === 'analyzing', 'Pad must transition to analyzing');

  await loadDeckTrack(h, 'A', 'track-128', 128, 60);
  assert(h.controller.getSlot('A', 0).state === 'ready', 'Pad must transition to ready');

  // Start Deck A playing at t = 10.000 s (128 BPM => 1 beat = 0.46875 s; beat 1 = 10.46875 s)
  h.ctx.currentTime = 10.0;
  h.engine.playDeck('A', 10.0);

  // Tap Pad 0 at t = 10.200 s (> 30 ms past beat 0, > 100 ms before beat 1) -> queued
  h.ctx.currentTime = 10.2;
  const tap0 = h.controller.onPadPointerDown('A', 0);
  assert(tap0.accepted && tap0.action === 'queued', 'Pad 0 should queue for next beat');
  assert(h.controller.getSlot('A', 0).state === 'queued', 'Pad 0 state must be queued');
  assertApprox(
    h.controller.getSlot('A', 0).queuedTargetCtxTime ?? 0,
    10.46875,
    1e-6,
    'Pad 0 queued target beat 1'
  );

  // Tap competing Pad 1 on same deck A at t = 10.250 s -> Pad 0 cancelled back to ready, Pad 1 queued
  h.ctx.currentTime = 10.25;
  const tap1 = h.controller.onPadPointerDown('A', 1);
  assert(tap1.accepted && tap1.action === 'queued', 'Competing Pad 1 should queue');
  assert(
    h.controller.getSlot('A', 0).state === 'ready' &&
      h.controller.getSlot('A', 0).queuedTargetCtxTime === null,
    'Competing tap must cancel Pad 0 back to ready'
  );
  assert(h.controller.getSlot('A', 1).state === 'queued', 'Pad 1 must now be queued');

  // Test live master tempo change while Pad 1 is queued: 1.0x -> 1.25x at t = 10.25 s
  // Remaining track time to beat 1 = 0.46875 - 0.25 = 0.21875 s; at 1.25x real wait = 0.175 s => target = 10.425 s
  h.engine.getDeck('A').setTempoRatio(1.25, 10.25);
  const rescheduled = h.controller.onMasterTempoChanged('A');
  assert(rescheduled === 1, `Expected 1 rescheduled queued pad, got ${rescheduled}`);
  const newTarget = h.controller.getSlot('A', 1).queuedTargetCtxTime ?? 0;
  assertApprox(newTarget, 10.425, 1e-6, 'Rescheduled targetCtxTime at 1.25x');

  // Restore tempo 1.0x and advance into 100 ms lookahead horizon to dispatch Pad 1
  h.ctx.currentTime = 10.34; // within 100 ms of 10.425
  assert(h.timers.flushOne(), 'Scheduler timer should be armed for Pad 1');
  assert(h.controller.getSlot('A', 1).state === 'playing', 'Pad 1 must enter playing on dispatch');
  assertApprox(
    h.controller.getSlot('A', 1).playingStartedCtxTime ?? 0,
    10.425,
    1e-6,
    'Pad 1 playingStartedCtxTime'
  );

  // Natural voice end returns Pad 1 to ready
  const pad1VoiceSrc = h.ctx.createdSources[h.ctx.createdSources.length - 1];
  assert(Boolean(pad1VoiceSrc), 'Expected created BufferSourceNode for Pad 1');
  pad1VoiceSrc?.fireEnded();
  assert(h.controller.getSlot('A', 1).state === 'ready', 'Pad 1 must return to ready on voice end');

  // 30 ms Late-Tap Grace Window: reset Deck A cleanly to 1.0x at beat 0 = 20.000 s, tap at +20 ms (20.020 s)
  h.engine.pauseDeck('A', 20.0);
  h.engine.getDeck('A').setTempoRatio(1.0, 20.0);
  h.engine.getDeck('A').seek(0, 20.0);
  h.ctx.currentTime = 20.0;
  h.engine.playDeck('A', 20.0);

  h.ctx.currentTime = 20.02; // +20 ms late (inside 30 ms grace)
  const lateTap = h.controller.onPadPointerDown('A', 2);
  assert(lateTap.accepted && lateTap.action === 'launched', 'Late tap +20 ms must launch immediately');
  assert(
    lateTap.mode === 'LATE_GRACE_IMMEDIATE',
    `Expected LATE_GRACE_IMMEDIATE, got ${lateTap.mode}`
  );
  assertApprox(lateTap.slipOffsetSec ?? -1, 0.02, 1e-6, 'Late-Tap Grace slipOffsetSec');
  assert(h.controller.getSlot('A', 2).state === 'playing', 'Late-grace Pad 2 must be playing');

  console.log(
    `[METRIC] Test1: reschedule=${newTarget.toFixed(4)}s lateGraceSlip=${(lateTap.slipOffsetSec ?? 0).toFixed(4)}s mode=${lateTap.mode}`
  );

  h.controller.dispose();
  h.scheduler.dispose();
  h.bus.dispose();
  h.engine.dispose();
  h.host.dispose();
}

// =============================================================================
// Test 2: IRONCLAD PIN-Bank Survival Across Track Unload/Change & 32 MiB Overflow
// =============================================================================
async function test2PinSurvivalAndPoolOverflow(): Promise<void> {
  const h = createHarness();
  await loadDeckTrack(h, 'A', 'track-1', 128, 60);

  // Pin Pad 0 (ВОКАЛ, 4 bars at 128 BPM = 7.5 s stereo 48kHz float32 = 2,880,000 bytes)
  const pinRes = h.controller.togglePin('A', 0);
  assert(pinRes.ok && pinRes.pinned, 'Pinning Pad 0 must succeed');
  const expectedPinnedBytes = pinRes.pinnedBytes;
  const expectedPinnedId = pinRes.pinnedId;
  assert(expectedPinnedBytes > 2_000_000, `Expected >2MB pinned slice, got ${expectedPinnedBytes}`);
  assert(
    h.memory.getSnapshot().pinnedPoolBytes === expectedPinnedBytes,
    'AudioMemoryManager pinnedPoolBytes must match pinned pad'
  );

  // Unload Track 1 completely
  h.memory.releaseDeck('A');
  h.controller.onDeckTrackUnloaded('A');

  assert(h.controller.getSlot('A', 1).state === 'empty', 'Unpinned Pad 1 must clear on unload');
  assert(h.controller.getSlot('A', 2).state === 'empty', 'Unpinned Pad 2 must clear on unload');
  assert(h.controller.getSlot('A', 3).state === 'empty', 'Unpinned Pad 3 must clear on unload');
  const pinnedAfterUnload = h.controller.getSlot('A', 0);
  assert(
    pinnedAfterUnload.isPinned &&
      pinnedAfterUnload.state === 'ready' &&
      pinnedAfterUnload.pinnedId === expectedPinnedId &&
      pinnedAfterUnload.sourceTrackId === 'track-1',
    'PINNED Pad 0 MUST survive track unload untouched'
  );

  // Begin analyzing Track 2
  h.controller.markDeckAnalyzing('A', 'track-2');
  assert(h.controller.getSlot('A', 1).state === 'analyzing', 'Unpinned Pad 1 must enter analyzing');
  assert(
    h.controller.getSlot('A', 0).isPinned && h.controller.getSlot('A', 0).state === 'ready',
    'PINNED Pad 0 MUST NOT reset to analyzing'
  );

  // Load Track 2 (132 BPM) & apply MIR analysis
  await loadDeckTrack(h, 'A', 'track-2', 132, 60);
  assert(
    h.controller.getSlot('A', 1).sourceTrackId === 'track-2' &&
      h.controller.getSlot('A', 1).sourceBpm === 132,
    'Unpinned Pad 1 must adopt Track 2 MIR'
  );
  const pinnedAfterTrack2 = h.controller.getSlot('A', 0);
  assert(
    pinnedAfterTrack2.isPinned &&
      pinnedAfterTrack2.sourceTrackId === 'track-1' &&
      pinnedAfterTrack2.sourceBpm === 128 &&
      pinnedAfterTrack2.pinnedId === expectedPinnedId,
    'PINNED Pad 0 MUST survive Track 2 MIR analysis untouched'
  );

  // Play Track 2 at 132 BPM and fire PINNED Pad 0 (128 BPM) over it -> tempo match = 132/128
  h.controller.setQuantizeDivision(0);
  h.ctx.currentTime = 30.0;
  h.engine.playDeck('A', 30.0);
  const playPinned = h.controller.onPadPointerDown('A', 0);
  assert(
    playPinned.accepted && playPinned.action === 'launched',
    'Pinned Pad 0 must play cleanly over Track 2'
  );
  const pinnedVoiceSrc = h.ctx.createdSources[h.ctx.createdSources.length - 1];
  assertApprox(
    pinnedVoiceSrc?.playbackRate.value ?? 0,
    132 / 128,
    1e-4,
    'Pinned phrase tempo-match rate over Track 2'
  );

  // Unpin Pad 0 -> stops voice, frees 100% of pinned bytes, restores Track 2 MIR slot 0!
  const unpinRes = h.controller.togglePin('A', 0);
  assert(
    unpinRes.ok && !unpinRes.pinned && unpinRes.restoredFromLatestMir,
    'Unpin must succeed and restore latest Track 2 MIR slot'
  );
  assert(
    h.memory.getSnapshot().pinnedPoolBytes === 0,
    `Expected 0 pinnedPoolBytes after unpin, got ${h.memory.getSnapshot().pinnedPoolBytes}`
  );
  const restoredSlot = h.controller.getSlot('A', 0);
  assert(
    !restoredSlot.isPinned &&
      restoredSlot.sourceTrackId === 'track-2' &&
      restoredSlot.sourceBpm === 132 &&
      restoredSlot.state === 'ready',
    'Restored Pad 0 must reflect Track 2 MIR analysis'
  );

  // Pool Overflow Guard (bounded pool cap -> typed error result, 0 leaked bytes, slot stays unpinned)
  const tinyCapBytes = 1 * 1024 * 1024; // 1 MiB cap < 2.88 MB slice
  const hCap = createHarness(tinyCapBytes);
  await loadDeckTrack(hCap, 'A', 'track-big', 128, 60);
  let overflowEventCount = 0;
  hCap.controller.onEvent((ev) => {
    if (ev.type === 'pin_pool_full') overflowEventCount += 1;
  });
  const overflowRes = hCap.controller.togglePin('A', 0);
  assert(
    !overflowRes.ok && overflowRes.reason === 'pinned_pool_full',
    'Exceeding pinned pool cap must return typed pinned_pool_full error'
  );
  assert(overflowEventCount === 1, 'Expected exactly 1 pin_pool_full event');
  assert(
    !hCap.controller.getSlot('A', 0).isPinned && hCap.memory.getSnapshot().pinnedPoolBytes === 0,
    'Failed pin must leave slot unpinned with 0 leaked bytes'
  );

  console.log(
    `[METRIC] Test2: pinnedBytes=${expectedPinnedBytes} tempoMatch=${(132 / 128).toFixed(5)} unpinnedPoolBytes=${h.memory.getSnapshot().pinnedPoolBytes} overflowHandled=true`
  );

  h.controller.dispose();
  h.scheduler.dispose();
  h.bus.dispose();
  h.engine.dispose();
  h.host.dispose();
  hCap.controller.dispose();
  hCap.scheduler.dispose();
  hCap.bus.dispose();
  hCap.engine.dispose();
  hCap.host.dispose();
}

// =============================================================================
// Test 3: Alternatives Cycling, Extreme ±100 Bar Nudging, 2/4/8 Bar Scaling,
//         Gate vs Latch & PointerCancel
// =============================================================================
async function test3AlternativesNudgeScaleAndGateLatch(): Promise<void> {
  const h = createHarness();
  await loadDeckTrack(h, 'A', 'track-edit', 128, 60);
  const barSec = (4 * 60) / 128; // 1.875 s

  // Cycle alternatives 0 -> 1 -> 2 -> 3 -> 0
  const s0 = h.controller.getSlot('A', 1);
  const s1 = h.controller.cycleAlternative('A', 1, 1);
  const s2 = h.controller.cycleAlternative('A', 1, 1);
  const s3 = h.controller.cycleAlternative('A', 1, 1);
  const sWrap = h.controller.cycleAlternative('A', 1, 1);
  assert(s1.activeAlternativeIndex === 1 && s1.startSec !== s0.startSec, 'Alt 1 must shift slice');
  assert(s2.activeAlternativeIndex === 2, 'Alt 2 index');
  assert(s3.activeAlternativeIndex === 3, 'Alt 3 index');
  assert(
    sWrap.activeAlternativeIndex === 0 && Math.abs(sWrap.startSec - s0.startSec) < 1e-6,
    'Alt cycling must wrap cleanly to index 0'
  );
  assert(h.memory.getSnapshot().pinnedPoolBytes === 0, 'Alt cycling uses 0 extra RAM');

  // Extreme ±100 bar nudge clamping
  const nudgedMin = h.controller.nudgePhraseBars('A', 1, -100);
  assert(
    nudgedMin.startSec === 0 &&
      nudgedMin.endSec > nudgedMin.startSec &&
      nudgedMin.endSec - nudgedMin.startSec >= 0.5,
    'Nudge -100 bars must clamp cleanly to 0'
  );
  const nudgedMax = h.controller.nudgePhraseBars('A', 1, 100);
  assert(
    nudgedMax.endSec <= 60 &&
      nudgedMax.startSec >= 0 &&
      nudgedMax.endSec - nudgedMax.startSec >= 0.5,
    'Nudge +100 bars must clamp cleanly to track duration'
  );

  // Scale length 2 / 4 / 8 bars
  const len2 = h.controller.scalePhraseLength('A', 1, 2);
  assertApprox(len2.endSec - len2.startSec, 2 * barSec, 1e-6, '2-bar scaled duration');
  const len4 = h.controller.scalePhraseLength('A', 1, 4);
  assertApprox(len4.endSec - len4.startSec, 4 * barSec, 1e-6, '4-bar scaled duration');
  const len8 = h.controller.scalePhraseLength('A', 1, 8);
  assertApprox(len8.endSec - len8.startSec, 8 * barSec, 1e-6, '8-bar scaled duration');
  assert(len8.endSec <= 60 && len8.startSec >= 0, '8-bar scale stays inside track bounds');

  // Latch vs Gate + PointerCancel
  h.controller.setQuantizeDivision(0);
  h.controller.setPadTriggerMode('A', 0, 'latch');
  h.controller.onPadPointerDown('A', 0);
  assert(h.controller.getSlot('A', 0).state === 'playing', 'Latch down starts playback');
  h.controller.onPadPointerUp('A', 0);
  assert(h.controller.getSlot('A', 0).state === 'playing', 'Latch up keeps playing');
  const latchStop = h.controller.onPadPointerDown('A', 0);
  assert(
    latchStop.action === 'stopped' && h.controller.getSlot('A', 0).state === 'ready',
    'Second latch tap stops pad'
  );

  h.controller.setPadTriggerMode('A', 0, 'gate');
  h.controller.onPadPointerDown('A', 0);
  assert(h.controller.getSlot('A', 0).state === 'playing', 'Gate down starts playback');
  h.controller.onPadPointerUp('A', 0);
  assert(h.controller.getSlot('A', 0).state === 'ready', 'Gate up stops playback immediately');

  h.controller.onPadPointerDown('A', 0);
  assert(h.controller.getSlot('A', 0).state === 'playing', 'Gate re-press starts playback');
  h.controller.onPadPointerCancel('A', 0);
  assert(
    h.controller.getSlot('A', 0).state === 'ready',
    'Gate pointercancel stops playback immediately'
  );

  console.log(
    `[METRIC] Test3: altWrap=0 nudgeMin=${nudgedMin.startSec}s nudgeMaxEnd=${nudgedMax.endSec}s len8=${(len8.endSec - len8.startSec).toFixed(3)}s gateCancel=ok`
  );

  h.controller.dispose();
  h.scheduler.dispose();
  h.bus.dispose();
  h.engine.dispose();
  h.host.dispose();
}

// =============================================================================
// Test 4: PhrasePadViewController + QuantizeBarController + MultiTouchManager
//         + HapticsController + Zero-Thrash tickProgress()
// =============================================================================
async function test4UiControllersHapticsAndZeroThrash(): Promise<void> {
  const h = createHarness(1 * 1024 * 1024); // 1 MiB cap to also test HEAVY haptic on overflow
  await loadDeckTrack(h, 'A', 'track-ui', 128, 60);

  const hapticImpacts: CapacitorHapticsImpactStyle[] = [];
  const fakeHapticsPlugin: CapacitorHapticsPluginLike = {
    impact: async ({ style }) => {
      hapticImpacts.push(style);
    },
    selectionStart: async () => {},
    selectionChanged: async () => {},
    selectionEnd: async () => {},
  };

  const haptics = new HapticsController({ plugin: fakeHapticsPlugin });
  const multiTouch = new MultiTouchManager();

  const padRoots: FakeDomElement[] = [];
  const padSurfaces: FakeDomElement[] = [];
  const pinButtons: FakeDomElement[] = [];
  const altButtons: FakeDomElement[] = [];

  const padRefs: PhrasePadElementRefs[] = ([0, 1, 2, 3] as readonly PhraseSlotIndex[]).map(
    (slotIndex) => {
      const root = new FakeDomElement();
      const padSurface = new FakeDomElement();
      const pinButton = new FakeDomElement();
      const altButton = new FakeDomElement();
      padRoots.push(root);
      padSurfaces.push(padSurface);
      pinButtons.push(pinButton);
      altButtons.push(altButton);
      return {
        slotIndex,
        root,
        padSurface,
        pinButton,
        altButton,
        labelEl: new FakeDomElement(),
        metaEl: new FakeDomElement(),
      };
    }
  );

  let highlightedSlotIndex: number | null = null;
  const viewCtrl = new PhrasePadViewController({
    deckId: 'A',
    controller: h.controller,
    multiTouch,
    haptics,
    pads: padRefs,
    onHighlightWaveformPhrase: (_deckId, slot) => {
      highlightedSlotIndex = slot ? slot.slotIndex : null;
    },
  });

  const qBtns: Record<QuantizeDivision, FakeDomElement> = {
    0: new FakeDomElement(),
    0.25: new FakeDomElement(),
    0.5: new FakeDomElement(),
    1: new FakeDomElement(),
    4: new FakeDomElement(),
  };
  const duckBtn = new FakeDomElement();
  const subBtn = new FakeDomElement();
  const poolMeter = new FakeDomElement();

  const qBar = new QuantizeBarController({
    controller: h.controller,
    multiTouch,
    haptics,
    refs: {
      quantizeButtons: qBtns,
      duckingButton: duckBtn,
      subProtectButton: subBtn,
      poolMeterEl: poolMeter,
    },
  });

  // Tap Quantize 1/4, then ВЫКЛ (0) via MultiTouchManager pointerdown
  qBtns[0.25].dispatch('pointerdown', 1);
  qBtns[0.25].dispatch('pointerup', 1);
  assert(h.controller.getQuantizeDivision() === 0.25, 'Quantize 1/4 button must update controller');
  assert(qBtns[0.25].attrs.get('data-active') === 'true', 'Quantize 1/4 button data-active=true');

  qBtns[0].dispatch('pointerdown', 2);
  qBtns[0].dispatch('pointerup', 2);
  assert(h.controller.getQuantizeDivision() === 0, 'Quantize ВЫКЛ button must set division=0');

  // Cycle ducking (-4.5 -> -7 -> 0) and toggle 110 Hz sub-protect
  duckBtn.dispatch('pointerdown', 3);
  duckBtn.dispatch('pointerup', 3);
  assertApprox(h.controller.getDuckingDepthDb(), -7, 1e-6, 'Ducking cycled to -7 dB');
  subBtn.dispatch('pointerdown', 4);
  subBtn.dispatch('pointerup', 4);
  assert(h.controller.getSubProtectEnabled() === false, 'Sub-protect toggled off');
  assert(subBtn.attrs.get('data-active') === 'false', 'Sub-protect data-active=false');

  // Tap Pad 0 surface -> launches immediately (quantize=0), fires MEDIUM haptic, highlights waveform
  h.ctx.currentTime = 40.0;
  padSurfaces[0]?.dispatch('pointerdown', 5);
  padSurfaces[0]?.dispatch('pointerup', 5);
  assert(h.controller.getSlot('A', 0).state === 'playing', 'Pad 0 launched via MultiTouchManager');
  assert(highlightedSlotIndex === 0, 'Waveform highlight callback received Pad 0');
  assert(hapticImpacts.includes('MEDIUM'), 'Pad launch must fire MEDIUM Taptic impact');

  // Zero-thrash tickProgress: 0 -> 0.5 -> 1.0 while playing
  const startCtx = h.controller.getSlot('A', 0).playingStartedCtxTime ?? 40.0;
  const dur = h.controller.getSlot('A', 0).playingDurationSec ?? 7.5;
  viewCtrl.tickProgress(startCtx, 0);
  const pStart = Number(padRoots[0]?.styleProps.get('--pad-progress') ?? '0');
  viewCtrl.tickProgress(startCtx + dur * 0.5, 0);
  const pMid = Number(padRoots[0]?.styleProps.get('--pad-progress') ?? '0');
  viewCtrl.tickProgress(startCtx + dur, 0);
  const pEnd = Number(padRoots[0]?.styleProps.get('--pad-progress') ?? '0');
  assertApprox(pStart, 0, 0.01, 'Progress at start');
  assertApprox(pMid, 0.5, 0.01, 'Progress at midpoint');
  assertApprox(pEnd, 1.0, 0.01, 'Progress at end');

  // Stop Pad 0 -> one reset tick, then 10 idle ticks MUST execute STRICTLY 0 DOM writes!
  padSurfaces[0]?.dispatch('pointerdown', 6);
  padSurfaces[0]?.dispatch('pointerup', 6);
  assert(h.controller.getSlot('A', 0).state === 'ready', 'Second latch tap stops Pad 0');
  viewCtrl.tickProgress(startCtx + dur + 1, 0); // single reset tick
  let idleWrites = 0;
  for (let i = 0; i < 10; i++) {
    idleWrites += viewCtrl.tickProgress(startCtx + dur + 2 + i * 0.016, 0);
  }
  assert(idleWrites === 0, `Expected strictly 0 DOM writes when idle, got ${idleWrites}`);

  // Pin overflow via PIN button fires HEAVY haptic
  pinButtons[0]?.dispatch('pointerdown', 7);
  pinButtons[0]?.dispatch('pointerup', 7);
  assert(hapticImpacts.includes('HEAVY'), 'Pinned pool overflow must fire HEAVY Taptic impact');

  console.log(
    `[METRIC] Test4: progress=[${pStart.toFixed(2)},${pMid.toFixed(2)},${pEnd.toFixed(2)}] idleWrites=${idleWrites} impacts=${hapticImpacts.join(',')}`
  );

  qBar.dispose();
  viewCtrl.dispose();
  multiTouch.dispose();
  haptics.dispose();
  h.controller.dispose();
  h.scheduler.dispose();
  h.bus.dispose();
  h.engine.dispose();
  h.host.dispose();
}

// =============================================================================
// Test 5: Static Architectural Audit (Layer 1 Isolation, 0 click, 0 backdrop-filter)
// =============================================================================
function test5StaticAudit(): void {
  const root = process.cwd();
  const padCtrlSrc = fs.readFileSync(path.join(root, 'src/audio/PhrasePadController.ts'), 'utf8');
  const viewCtrlSrc = fs.readFileSync(
    path.join(root, 'src/ui/controls/PhrasePadViewController.ts'),
    'utf8'
  );
  const qBarSrc = fs.readFileSync(
    path.join(root, 'src/ui/controls/QuantizeBarController.ts'),
    'utf8'
  );
  const cssSrc = fs.readFileSync(path.join(root, 'src/styles/obsidianPhrases.css'), 'utf8');

  // Layer 1 strict isolation
  assert(!/from\s+['"][^'"]*\/ui\//.test(padCtrlSrc), 'PhrasePadController must not import /ui/');
  assert(
    !/from\s+['"][^'"]*\/platform\//.test(padCtrlSrc),
    'PhrasePadController must not import /platform/'
  );
  assert(!padCtrlSrc.includes('@capacitor/'), 'PhrasePadController must not import @capacitor/*');
  assert(
    !/\b(window|document|HTMLElement|setInterval)\b/.test(padCtrlSrc),
    'PhrasePadController must not reference DOM globals or setInterval'
  );

  // Strict TypeScript & zero-click & zero-rAF-string across all 3 TS files
  const tsFiles = [
    ['PhrasePadController.ts', padCtrlSrc],
    ['PhrasePadViewController.ts', viewCtrlSrc],
    ['QuantizeBarController.ts', qBarSrc],
  ] as const;

  const forbiddenRafToken = 'requestAnimation' + 'Frame';
  for (const [name, src] of tsFiles) {
    assert(!/:\s*any\b|\bas\s+any\b|<any>/.test(src), `${name} must contain 0 'any'`);
    assert(!/\/\/\s*TODO\b/i.test(src), `${name} must contain 0 TODOs`);
    assert(!src.includes(forbiddenRafToken), `${name} must not contain forbidden animation token`);
    assert(!/\bsetInterval\b/.test(src), `${name} must not use setInterval`);
    assert(!/addEventListener\s*\(\s*['"]click['"]/.test(src), `${name} must not use click`);
    assert(!/from\s+['"]react['"]/.test(src), `${name} must not import React`);
  }

  // Obsidian CSS guard
  const forbiddenBlurToken = 'backdrop' + '-filter';
  assert(!cssSrc.includes(forbiddenBlurToken), 'obsidianPhrases.css must not use blur filter');
  assert(
    cssSrc.includes('scaleX(var(--pad-progress, 0))'),
    'obsidianPhrases.css must animate progress strictly via transform: scaleX(var(--pad-progress, 0))'
  );
  assert(cssSrc.includes('#0A0A0C'), 'obsidianPhrases.css must inherit Obsidian #0A0A0C base');
  assert(cssSrc.includes('min-height: 56px'), 'obsidianPhrases.css must preserve >= 56px pad height');

  console.log('[METRIC] Test5: layer1=clean zeroAny=true zeroClick=true zeroBlur=true');
}

async function main(): Promise<void> {
  await test1LifecycleGraceAndReschedule();
  await test2PinSurvivalAndPoolOverflow();
  await test3AlternativesNudgeScaleAndGateLatch();
  await test4UiControllersHapticsAndZeroThrash();
  test5StaticAudit();
  console.log('ALL_STEP20_12_PHRASE_PADS_INVARIANTS_PASSED');
}

main().catch((err: unknown) => {
  console.error(err);
  process.exit(1);
});
