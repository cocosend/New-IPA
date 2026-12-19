/**
 * ARTSS DJ CREATOR — Step 10 Invariant Verification Suite
 *
 * Verifies Wave 3 Step 10 (iOS Background AudioWorklet Heartbeat, WKWebView Worklet
 * Bundling Protection, Clock Arbitration & Screen-Lock Watchdog):
 * 1. Quantum Heartbeat math accuracy: 48 kHz -> 8 quanta (21.33 ms), 44.1 kHz -> 7 quanta (20.32 ms)
 *    + live ArtssMasterBusProcessor quantum cadence verification.
 * 2. Clock arbitration (`worklet <-> worker`): strictly single active tick source,
 *    zero double-ticks during concurrent messages, automatic stall/suspend demotion & re-promotion.
 * 3. Dynamic background lookahead horizon: automatic 115 ms -> 480 ms expansion on hidden,
 *    firing MIX_IN / BASS_SWAP / EXITING inside 480 ms window, and return to 115 ms on visible.
 * 4. iOS Screen-Lock Watchdog simulation:
 *    - Frozen `currentTime` (`delta === 0`) while `state === 'running'` triggers controlled
 *      AudioContext close + singleton recreation + AudioNode graph rebuild (`hasForeignContextNodes() === false`),
 *    - Reuses already-decoded `AudioBuffer` object from `WavBufferPool` (zero disk re-read),
 *    - Preserves deck playhead position and `automationEpoch` (`transitionEpoch`),
 *    - Handles iOS gesture-locked recreated context (`needsAudioGestureUnlock === true`),
 *      arming & firing one-shot gesture unlock (`resume()` + 1-sample silent primer buffer),
 *    - Verifies clean `dispose()` with zero leaked listeners or timers.
 * 5. Static WKWebView bundling & Step 9 cleanup audit:
 *    - `masterDsp.worklet-*.js` emitted as standalone static file in `dist/assets/` (never `data:` URL),
 *    - `loadAudioWorkletModuleSafely` revokes temporary Blob URLs and refuses `data:` URLs,
 *    - Duplicate `src/audio/dsp/wavStreamDecoder.ts` removed cleanly,
 *    - `EngineDiagnostics` exposes all 5 Step 10 telemetry fields.
 */

import fs from 'node:fs';
import path from 'node:path';
import {
  AUDIO_RENDER_QUANTUM_FRAMES,
  computeHeartbeatIntervalMs,
  computeHeartbeatQuanta,
} from '../src/audio/dsp/workletHeartbeat';
import {
  LookaheadScheduler,
  SCHEDULER_HIDDEN_LOOKAHEAD_SEC,
  SCHEDULER_LOOKAHEAD_SEC,
  WORKLET_STALL_FALLBACK_MS,
} from '../src/audio/LookaheadScheduler';
import {
  AudioCore,
  getActiveAudioContextCount,
  getSingletonAudioContext,
} from '../src/audio/AudioCore';
import { loadAudioWorkletModuleSafely } from '../src/audio/MasterBusChain';
import { ArtssMasterBusProcessor } from '../src/audio/worklets/masterDsp.worklet';

function assert(cond: boolean, msg: string): void {
  if (!cond) {
    throw new Error(`STEP10 INVARIANT FAILED: ${msg}`);
  }
}

function assertApprox(actual: number, expected: number, eps: number, msg: string): void {
  if (!Number.isFinite(actual) || Math.abs(actual - expected) > eps) {
    throw new Error(`STEP10 INVARIANT FAILED: ${msg} (actual=${actual}, expected=${expected} ± ${eps})`);
  }
}

// ============================================================================
// Minimal Deterministic Web Audio Mock for Headless Watchdog & Recovery Tests
// ============================================================================

interface MockAudioParam {
  value: number;
  setValueAtTime: (v: number, t: number) => MockAudioParam;
  linearRampToValueAtTime: (v: number, t: number) => MockAudioParam;
  exponentialRampToValueAtTime: (v: number, t: number) => MockAudioParam;
  setTargetAtTime: (v: number, t: number, tc: number) => MockAudioParam;
  cancelScheduledValues: (t: number) => MockAudioParam;
  cancelAndHoldAtTime: (t: number) => MockAudioParam;
}

function makeParam(initial = 0): MockAudioParam {
  const p: MockAudioParam = {
    value: initial,
    setValueAtTime(v: number) {
      p.value = v;
      return p;
    },
    linearRampToValueAtTime(v: number) {
      p.value = v;
      return p;
    },
    exponentialRampToValueAtTime(v: number) {
      p.value = v;
      return p;
    },
    setTargetAtTime(v: number) {
      p.value = v;
      return p;
    },
    cancelScheduledValues() {
      return p;
    },
    cancelAndHoldAtTime() {
      return p;
    },
  };
  return p;
}

class MockAudioNode {
  public readonly context: MockAudioContext;
  constructor(context: MockAudioContext) {
    this.context = context;
  }
  public connect(dest: unknown): unknown {
    return dest;
  }
  public disconnect(): void {}
}

class MockGainNode extends MockAudioNode {
  public readonly gain = makeParam(1);
}

class MockBiquadFilterNode extends MockAudioNode {
  public type: BiquadFilterType = 'lowpass';
  public readonly frequency = makeParam(350);
  public readonly Q = makeParam(1);
  public readonly gain = makeParam(0);
}

class MockDynamicsCompressorNode extends MockAudioNode {
  public readonly threshold = makeParam(-24);
  public readonly knee = makeParam(30);
  public readonly ratio = makeParam(12);
  public readonly attack = makeParam(0.003);
  public readonly release = makeParam(0.25);
  public readonly reduction = 0;
}

class MockWaveShaperNode extends MockAudioNode {
  public curve: Float32Array | null = null;
  public oversample: OverSampleType = 'none';
}

class MockDelayNode extends MockAudioNode {
  public readonly delayTime = makeParam(0);
}

class MockConvolverNode extends MockAudioNode {
  public buffer: AudioBuffer | null = null;
}

class MockOscillatorNode extends MockAudioNode {
  public type: OscillatorType = 'sine';
  public readonly frequency = makeParam(440);
  public start(): void {}
  public stop(): void {}
}

class MockAnalyserNode extends MockAudioNode {
  public fftSize = 256;
  public smoothingTimeConstant = 0.8;
  public get frequencyBinCount(): number {
    return this.fftSize / 2;
  }
  public getFloatTimeDomainData(arr: Float32Array): void {
    arr.fill(0);
  }
  public getByteFrequencyData(arr: Uint8Array): void {
    arr.fill(0);
  }
}

class MockBufferSourceNode extends MockAudioNode {
  public buffer: AudioBuffer | null = null;
  public loop = false;
  public loopStart = 0;
  public loopEnd = 0;
  public readonly playbackRate = makeParam(1);
  public onended: (() => void) | null = null;
  public startedAt = -1;
  public startedOffset = -1;
  public start(when = 0, offset = 0): void {
    this.startedAt = when;
    this.startedOffset = offset;
    this.context.startedSources.push(this);
  }
  public stop(): void {}
}

class MockAudioBuffer {
  public readonly numberOfChannels: number;
  public readonly length: number;
  public readonly sampleRate: number;
  public readonly duration: number;
  private readonly channels: Float32Array[];

  constructor(numberOfChannels: number, length: number, sampleRate: number) {
    this.numberOfChannels = numberOfChannels;
    this.length = length;
    this.sampleRate = sampleRate;
    this.duration = length / sampleRate;
    this.channels = Array.from({ length: numberOfChannels }, () => new Float32Array(length));
  }

  public getChannelData(ch: number): Float32Array {
    return this.channels[ch];
  }

  public copyToChannel(source: Float32Array, ch: number, bufferOffset = 0): void {
    this.channels[ch].set(source, bufferOffset);
  }
}

interface MockContextBehavior {
  initialState: AudioContextState;
  blockAutoResume: boolean;
  sampleRate: number;
}

let nextMockContextId = 1;
const createdMockContexts: MockAudioContext[] = [];
const mockContextQueue: MockContextBehavior[] = [];

class MockAudioContext {
  public readonly id: number;
  public readonly sampleRate: number;
  public state: AudioContextState;
  public currentTime = 0;
  public onstatechange: (() => void) | null = null;
  public readonly destination: MockAudioNode;
  public blockAutoResume: boolean;
  public resumeCalls = 0;
  public closeCalls = 0;
  public readonly startedSources: MockBufferSourceNode[] = [];
  public readonly createdOneSampleBuffers: MockAudioBuffer[] = [];

  constructor(_opts?: AudioContextOptions) {
    const cfg = mockContextQueue.shift() ?? {
      initialState: 'running' as AudioContextState,
      blockAutoResume: false,
      sampleRate: 48000,
    };
    this.id = nextMockContextId++;
    this.sampleRate = cfg.sampleRate;
    this.state = cfg.initialState;
    this.blockAutoResume = cfg.blockAutoResume;
    this.destination = new MockAudioNode(this);
    createdMockContexts.push(this);
  }

  public createGain(): MockGainNode {
    return new MockGainNode(this);
  }
  public createBiquadFilter(): MockBiquadFilterNode {
    return new MockBiquadFilterNode(this);
  }
  public createDynamicsCompressor(): MockDynamicsCompressorNode {
    return new MockDynamicsCompressorNode(this);
  }
  public createWaveShaper(): MockWaveShaperNode {
    return new MockWaveShaperNode(this);
  }
  public createChannelSplitter(): MockAudioNode {
    return new MockAudioNode(this);
  }
  public createChannelMerger(): MockAudioNode {
    return new MockAudioNode(this);
  }
  public createAnalyser(): MockAnalyserNode {
    return new MockAnalyserNode(this);
  }
  public createDelay(): MockDelayNode {
    return new MockDelayNode(this);
  }
  public createConvolver(): MockConvolverNode {
    return new MockConvolverNode(this);
  }
  public createOscillator(): MockOscillatorNode {
    return new MockOscillatorNode(this);
  }
  public createBufferSource(): MockBufferSourceNode {
    return new MockBufferSourceNode(this);
  }
  public createBuffer(ch: number, len: number, sr: number): MockAudioBuffer {
    const b = new MockAudioBuffer(ch, len, sr);
    if (ch === 1 && len === 1) {
      this.createdOneSampleBuffers.push(b);
    }
    return b;
  }

  public resume(): Promise<void> {
    this.resumeCalls++;
    if (this.blockAutoResume) {
      // Simulate iOS WebKit refusing resume() outside a user gesture (stays 'suspended')
      return new Promise<void>(() => {});
    }
    if (this.state !== 'closed') {
      this.state = 'running';
      this.onstatechange?.();
    }
    return Promise.resolve();
  }

  public close(): Promise<void> {
    this.closeCalls++;
    this.state = 'closed';
    return Promise.resolve();
  }
}

// ============================================================================
// Test 1: Quantum Heartbeat Math & Worklet Processor Cadence (48 kHz & 44.1 kHz)
// ============================================================================

function testQuantumHeartbeatMathAndProcessor(): void {
  // 48 kHz: 8 quanta * 128 / 48000 = 21.3333 ms
  assert(computeHeartbeatQuanta(48000) === 8, '48 kHz must use 8 render quanta');
  assertApprox(computeHeartbeatIntervalMs(48000), 21.3333, 0.005, '48 kHz interval must be 21.33 ms');
  assert(
    Number(computeHeartbeatIntervalMs(48000).toFixed(2)) === 21.33,
    '48 kHz rounded interval must equal 21.33 ms'
  );

  // 44.1 kHz: 7 quanta * 128 / 44100 = 20.3175 ms
  assert(computeHeartbeatQuanta(44100) === 7, '44.1 kHz must use 7 render quanta');
  assertApprox(computeHeartbeatIntervalMs(44100), 20.3175, 0.005, '44.1 kHz interval must be 20.32 ms');
  assert(
    Number(computeHeartbeatIntervalMs(44100).toFixed(2)) === 20.32,
    '44.1 kHz rounded interval must equal 20.32 ms'
  );

  // Threshold edge checks
  assert(computeHeartbeatQuanta(46000) === 8, '46 kHz threshold must use 8 quanta');
  assert(computeHeartbeatQuanta(45999) === 7, '< 46 kHz must use 7 quanta');

  // Live ArtssMasterBusProcessor quantum cadence verification (both 48 kHz & 44.1 kHz)
  const g = globalThis as unknown as { sampleRate?: number; currentTime?: number };
  const prevSr = g.sampleRate;
  const prevCt = g.currentTime;

  try {
    for (const [sr, expectedQuanta, expectedRoundedMs] of [
      [48000, 8, 21.33],
      [44100, 7, 20.32],
    ] as const) {
      g.sampleRate = sr;
      g.currentTime = 0;

      const processor = new ArtssMasterBusProcessor();
      const heartbeats: { tick: number; audioTime: number; intervalMs: number }[] = [];
      (processor.port as unknown as { postMessage: (msg: unknown) => void }).postMessage = (
        msg: unknown
      ) => {
        const m = msg as { type?: string; tick?: number; audioTime?: number; intervalMs?: number };
        if (m && m.type === 'hb') {
          heartbeats.push({
            tick: m.tick ?? 0,
            audioTime: m.audioTime ?? 0,
            intervalMs: m.intervalMs ?? 0,
          });
        }
      };

      const inL = new Float32Array(AUDIO_RENDER_QUANTUM_FRAMES);
      const inR = new Float32Array(AUDIO_RENDER_QUANTUM_FRAMES);
      const outL = new Float32Array(AUDIO_RENDER_QUANTUM_FRAMES);
      const outR = new Float32Array(AUDIO_RENDER_QUANTUM_FRAMES);
      const params = {
        compThresholdDb: new Float32Array([-11.5]),
        compRatio: new Float32Array([2.6]),
        compMakeupDb: new Float32Array([0.8]),
        satDrive: new Float32Array([1.15]),
        ceiling: new Float32Array([0.94406]),
      };

      const totalQuanta = expectedQuanta * 4; // Expect exactly 4 heartbeats
      for (let q = 1; q <= totalQuanta; q++) {
        g.currentTime = (q * AUDIO_RENDER_QUANTUM_FRAMES) / sr;
        processor.process([[inL, inR]], [[outL, outR]], params);
      }

      assert(
        heartbeats.length === 4,
        `At ${sr} Hz over ${totalQuanta} quanta, expected 4 heartbeats, got ${heartbeats.length}`
      );
      for (let i = 0; i < heartbeats.length; i++) {
        assert(heartbeats[i].tick === i + 1, `Heartbeat tick sequence must be monotonic (${sr} Hz)`);
        assert(
          Number(heartbeats[i].intervalMs.toFixed(2)) === expectedRoundedMs,
          `Heartbeat intervalMs at ${sr} Hz must be ${expectedRoundedMs}`
        );
      }
    }
  } finally {
    g.sampleRate = prevSr;
    g.currentTime = prevCt;
  }
}

// ============================================================================
// Test 2: Clock Arbitration (`worklet <-> worker`) — Zero Double-Ticks, Zero Misses
// ============================================================================

function testClockArbitrationZeroDoubleTicks(): void {
  let fakeWallMs = 1000;
  const mockCtx = {
    state: 'running' as AudioContextState,
    currentTime: 5.0,
    sampleRate: 48000,
  } as unknown as AudioContext;

  const scheduler = new LookaheadScheduler(() => mockCtx, 22, SCHEDULER_LOOKAHEAD_SEC, {
    nowMs: () => fakeWallMs,
    disableWebWorker: true,
  });

  let windowCount = 0;
  scheduler.addListener(() => {
    windowCount++;
  });

  scheduler.start();
  assert(scheduler.getClockSource() === 'timer', 'Fallback clock must start before worklet ticks');

  // 1. Worker fallback tick fires cleanly while worklet is not active
  fakeWallMs += 22;
  (mockCtx as unknown as { currentTime: number }).currentTime += 0.022;
  assert(scheduler.onWorkerTick(0.4) === true, 'Worker tick should run when worklet not active');
  assert(windowCount === 1, 'Expected 1 tick after worker tick');

  // 2. Attach Worklet (48 kHz) and send 1st Heartbeat -> atomically promotes to 'worklet'
  scheduler.attachWorkletHeartbeat(48000);
  fakeWallMs += 21.33;
  (mockCtx as unknown as { currentTime: number }).currentTime += 0.02133;
  assert(
    scheduler.onWorkletHeartbeat(1, mockCtx.currentTime, computeHeartbeatIntervalMs(48000)) === true,
    'First worklet heartbeat must promote clockSource to worklet'
  );
  assert(scheduler.getClockSource() === 'worklet', 'clockSource must be worklet');
  assert(scheduler.getHeartbeatIntervalMs() === 21.33, 'worklet heartbeatIntervalMs must be 21.33');
  assert(windowCount === 2, 'Expected 2 ticks after worklet promotion');

  // 3. Competing in-flight worker ticks MUST BE REJECTED (zero double-ticks!)
  for (let i = 0; i < 5; i++) {
    fakeWallMs += 21.33;
    (mockCtx as unknown as { currentTime: number }).currentTime += 0.02133;
    const workerAccepted = scheduler.onWorkerTick(0.2);
    assert(workerAccepted === false, 'Worker tick MUST be rejected while worklet clock is active');
    const workletAccepted = scheduler.onWorkletHeartbeat(
      i + 2,
      mockCtx.currentTime,
      computeHeartbeatIntervalMs(48000)
    );
    assert(workletAccepted === true, 'Worklet tick must be accepted');
  }
  assert(windowCount === 7, `Expected exactly 7 ticks (0 double-ticks), got ${windowCount}`);

  // 4. Worklet stall (> WORKLET_STALL_FALLBACK_MS) -> automatic demotion back to fallback
  fakeWallMs += WORKLET_STALL_FALLBACK_MS + 25;
  assert(scheduler.checkWorkletStall() === true, 'Stall supervisor must detect silent worklet');
  assert(scheduler.getClockSource() !== 'worklet', 'clockSource must demote away from worklet on stall');

  // Fallback worker ticks resume seamlessly with zero gaps
  const resumedWorker = scheduler.onWorkerTick(0.3);
  assert(resumedWorker === true, 'Worker fallback must seamlessly resume after worklet stall');
  assert(windowCount === 8, 'Expected 8 ticks after fallback resume');

  // 5. Re-promotion back to worklet on next live heartbeat (with < 4ms edge dedupe check)
  fakeWallMs += 1; // Only 1 ms after worker tick -> source switch dedupe suppresses double edge!
  const dupEdge = scheduler.onWorkletHeartbeat(10, mockCtx.currentTime, computeHeartbeatIntervalMs(48000));
  assert(dupEdge === false, 'Back-to-back source switch within < 4ms must be deduped');
  assert(scheduler.getClockSource() === 'worklet', 'clockSource should still promote to worklet');
  assert(windowCount === 8, 'Window count must stay 8 (no double-tick on handoff edge)');

  fakeWallMs += 21.33;
  (mockCtx as unknown as { currentTime: number }).currentTime += 0.02133;
  assert(
    scheduler.onWorkletHeartbeat(11, mockCtx.currentTime, computeHeartbeatIntervalMs(48000)) === true,
    'Subsequent worklet tick must fire normally'
  );
  assert(windowCount === 9, 'Expected 9 ticks after clean handoff');

  // 6. AudioContext suspend -> immediate demotion away from worklet
  (mockCtx as unknown as { state: AudioContextState }).state = 'suspended';
  scheduler.notifyAudioContextState('suspended');
  assert(scheduler.getClockSource() !== 'worklet', 'Suspended AudioContext must demote from worklet');

  scheduler.dispose();
}

// ============================================================================
// Test 3: Dynamic Lookahead Horizon (115 ms visible <-> 480 ms hidden)
// ============================================================================

function testDynamicHiddenLookaheadHorizon(): void {
  const mockCtx = {
    state: 'running' as AudioContextState,
    currentTime: 10.0,
    sampleRate: 48000,
  } as unknown as AudioContext;

  const scheduler = new LookaheadScheduler(() => mockCtx, 22, SCHEDULER_LOOKAHEAD_SEC, {
    disableWebWorker: true,
  });

  assert(scheduler.getLookaheadHorizonMs() === 115, 'Foreground lookahead must be 115 ms');

  const firedTags: string[] = [];
  scheduler.scheduleAt(10.35, () => firedTags.push('MIX_IN'), 'mix-in');
  scheduler.scheduleAt(10.42, () => firedTags.push('BASS_SWAP'), 'bass-swap');
  scheduler.scheduleAt(10.46, () => firedTags.push('EXITING'), 'exiting');

  // Foreground tick at t=10.0 (horizon = 10.115): none of the 10.35..10.46 events should fire yet
  scheduler.tickOnce(0);
  assert(firedTags.length === 0, 'Events at +350..460ms must NOT fire within 115 ms foreground horizon');

  // Enter hidden background mode -> horizon expands automatically to 480 ms (10.48)
  scheduler.setBackgroundHidden(true);
  assert(
    scheduler.getLookaheadHorizonMs() === Math.round(SCHEDULER_HIDDEN_LOOKAHEAD_SEC * 1000),
    'Hidden lookahead horizon must expand to 480 ms'
  );

  let observedHorizon = 0;
  scheduler.addListener((win) => {
    observedHorizon = win.horizonEnd - win.audioNow;
  });

  scheduler.tickOnce(0);
  assertApprox(observedHorizon, 0.48, 0.001, 'LookaheadWindow horizonEnd must equal audioNow + 0.48s');
  assert(
    firedTags.join(',') === 'MIX_IN,BASS_SWAP,EXITING',
    `All 3 events within 480 ms hidden horizon must fire in order, got: ${firedTags.join(',')}`
  );

  // Return to visible -> horizon returns cleanly to 115 ms
  scheduler.setBackgroundHidden(false);
  assert(scheduler.getLookaheadHorizonMs() === 115, 'Visible lookahead horizon must restore to 115 ms');
  scheduler.tickOnce(0);
  assertApprox(observedHorizon, 0.115, 0.001, 'Foreground horizonEnd must return to audioNow + 0.115s');

  scheduler.dispose();
}

// ============================================================================
// Test 4: iOS Screen-Lock Watchdog (Frozen currentTime -> Recreate + Buffer Reuse + Gesture Unlock + Dispose)
// ============================================================================

async function testIosScreenLockWatchdogAndRecovery(): Promise<void> {
  const g = globalThis as unknown as {
    AudioContext?: unknown;
    window?: unknown;
    document?: unknown;
  };
  const prevAudioCtx = g.AudioContext;
  const prevWindow = g.window;
  const prevDoc = g.document;

  // Lightweight mock EventTarget for `document` (`visibilitychange`) and `window` (one-shot gesture unlock)
  const docListeners = new Map<string, Set<() => void>>();
  const winListeners = new Map<string, Set<() => void>>();

  const mockDocument = {
    hidden: false,
    visibilityState: 'visible' as DocumentVisibilityState,
    addEventListener(type: string, cb: () => void) {
      if (!docListeners.has(type)) docListeners.set(type, new Set());
      docListeners.get(type)!.add(cb);
    },
    removeEventListener(type: string, cb: () => void) {
      docListeners.get(type)?.delete(cb);
    },
    dispatch(type: string) {
      for (const cb of Array.from(docListeners.get(type) ?? [])) cb();
    },
  };

  const mockWindow = {
    addEventListener(type: string, cb: () => void) {
      if (!winListeners.has(type)) winListeners.set(type, new Set());
      winListeners.get(type)!.add(cb);
    },
    removeEventListener(type: string, cb: () => void) {
      winListeners.get(type)?.delete(cb);
    },
    dispatch(type: string) {
      for (const cb of Array.from(winListeners.get(type) ?? [])) cb();
    },
  };

  createdMockContexts.length = 0;
  mockContextQueue.length = 0;
  nextMockContextId = 1;

  // Context 1: runs normally, then freezes currentTime
  mockContextQueue.push({ initialState: 'running', blockAutoResume: false, sampleRate: 48000 });
  // Context 2: recreated automatically by Watchdog and resumes cleanly
  mockContextQueue.push({ initialState: 'running', blockAutoResume: false, sampleRate: 48000 });
  // Context 3: recreated by Watchdog, but iOS WebKit blocks auto-resume outside a user gesture!
  mockContextQueue.push({ initialState: 'suspended', blockAutoResume: true, sampleRate: 48000 });

  g.AudioContext = MockAudioContext;
  g.document = mockDocument;
  g.window = mockWindow;

  try {
    const core = new AudioCore({
      watchdogProbeMs: 35,
      resumeTimeoutMs: 40,
      disableWebWorker: true,
    });

    assert(
      (docListeners.get('visibilitychange')?.size ?? 0) === 1,
      'AudioCore must subscribe to document visibilitychange'
    );

    const ctx1 = (await core.init()) as unknown as MockAudioContext;
    assert(getActiveAudioContextCount() === 1, 'Singleton count must be 1 after init');
    assert(core.getContext() === (ctx1 as unknown as AudioContext), 'Context 1 must be active');

    // Bind a decoded WAV AudioBuffer onto Deck A via WavBufferPool, start playback, set transitionEpoch = 7
    const deckABuf = ctx1.createBuffer(2, 48000 * 60, 48000) as unknown as AudioBuffer;
    core.bindBufferToDeck('A', 'sig:trackA:60s', deckABuf);
    core.beginTransitionAutomation(7);
    const chA1 = core.getDeckChannel('A')!;
    chA1.setIsolatorBand('low', -12, false);
    ctx1.currentTime = 2.0;
    chA1.startPlayback(10.5, 1.0, false, 0, 60, 2.0);
    // Advance clock to t=4.0 -> playhead is now at 12.5s
    ctx1.currentTime = 4.0;
    assertApprox(chA1.getPlayheadTime(4.0), 12.5, 0.01, 'Deck A playhead should be 12.5s before freeze');

    // Simulate screen lock (hidden) -> lookahead expands to 480 ms
    mockDocument.hidden = true;
    mockDocument.visibilityState = 'hidden';
    mockDocument.dispatch('visibilitychange');
    assert(core.getDiagnostics().lookaheadHorizonMs === 480, 'Hidden visibilitychange must set 480 ms horizon');

    // Simulate unlocking iPhone while ctx1 is stuck at state === 'running' with frozen currentTime (delta === 0)!
    mockDocument.hidden = false;
    mockDocument.visibilityState = 'visible';
    mockDocument.dispatch('visibilitychange');
    assert(core.getDiagnostics().lookaheadHorizonMs === 115, 'Visible visibilitychange must restore 115 ms horizon');

    // Wait past watchdogProbeMs (35 ms) + rebuild completion
    await new Promise((r) => setTimeout(r, 90));

    const ctx2 = core.getContext() as unknown as MockAudioContext;
    assert(ctx2 !== ctx1, 'Watchdog MUST recreate AudioContext when currentTime freezes at delta === 0');
    assert(ctx1.closeCalls === 1 && ctx1.state === 'closed', 'Frozen AudioContext must be safely closed');
    assert(getActiveAudioContextCount() === 1, 'Singleton AudioContext count must remain strictly 1');
    assert(getSingletonAudioContext() === (ctx2 as unknown as AudioContext), 'Singleton must point to ctx2');
    assert(core.hasForeignContextNodes() === false, 'Zero foreign-context AudioNodes allowed after rebuild');
    assert(core.getAudioRecoveryCount() === 1, 'audioRecoveryCount must increment to 1');
    assert(core.getNeedsAudioGestureUnlock() === false, 'Auto-running recreated context must not need gesture unlock');

    // Verify exact AudioBuffer reuse from WavBufferPool (ZERO disk re-read) + playhead + epoch preservation
    const chA2 = core.getDeckChannel('A')!;
    assert(chA2.getContext() === (ctx2 as unknown as AudioContext), 'Rebuilt DeckAudioChannel must use ctx2');
    assert(chA2.getBuffer() === deckABuf, 'AudioBuffer must be reused by exact reference from WavBufferPool');
    assert(chA2.getIsPlaying() === true, 'Playing deck must seamlessly resume on recreated context');
    assertApprox(chA2.getPlayheadTime(ctx2.currentTime), 12.5, 0.05, 'Playhead position must be preserved at 12.5s');
    assert(chA2.getAutomationEpoch() === 7, 'transitionEpoch / automationEpoch must be preserved across rebuild');

    // --- Second freeze: now iOS WebKit blocks auto-start on recreated Context #3 (gesture unlock path!) ---
    const gestureEvents: boolean[] = [];
    core.onGestureUnlockStateChange((needed) => gestureEvents.push(needed));

    // Trigger screen lock -> return while ctx2 stays frozen at currentTime === 0
    mockDocument.hidden = true;
    mockDocument.visibilityState = 'hidden';
    mockDocument.dispatch('visibilitychange');
    mockDocument.hidden = false;
    mockDocument.visibilityState = 'visible';
    mockDocument.dispatch('visibilitychange');

    // Wait past watchdogProbeMs (35 ms) + resumeTimeoutMs (40 ms) — MUST NOT hang!
    await new Promise((r) => setTimeout(r, 130));

    const ctx3 = core.getContext() as unknown as MockAudioContext;
    assert(ctx3 !== ctx2, 'Second freeze must recreate Context #3');
    assert(ctx3.state === 'suspended', 'Context #3 simulates iOS gesture-blocked suspended state');
    assert(core.getAudioRecoveryCount() === 2, 'audioRecoveryCount must increment to 2');
    assert(core.getNeedsAudioGestureUnlock() === true, 'needsAudioGestureUnlock must be true when iOS blocks auto-start');
    assert(core.isGestureUnlockListenerArmed() === true, 'One-shot gesture unlock listener must be armed');
    assert(
      (winListeners.get('pointerdown')?.size ?? 0) === 1 &&
        (winListeners.get('touchend')?.size ?? 0) === 1 &&
        (winListeners.get('keydown')?.size ?? 0) === 1,
      'One-shot pointerdown/touchend/keydown listeners must be registered'
    );
    assert(core.getDeckChannel('A')!.getBuffer() === deckABuf, 'Deck A buffer must still be reused on ctx3');

    // User taps the screen (pointerdown) -> unblocks resume() + fires 1-sample silent primer + resumes Deck A!
    ctx3.blockAutoResume = false;
    mockWindow.dispatch('pointerdown');
    await new Promise((r) => setTimeout(r, 20));

    assert(ctx3.state === 'running', 'First user gesture must resume Context #3 to running');
    assert(ctx3.createdOneSampleBuffers.length >= 1, 'Gesture unlock must play 1-sample silent primer buffer');
    assert(core.getNeedsAudioGestureUnlock() === false, 'needsAudioGestureUnlock must clear to false after tap');
    assert(core.isGestureUnlockListenerArmed() === false, 'One-shot gesture listeners must be removed after tap');
    assert(
      (winListeners.get('pointerdown')?.size ?? 0) === 0 &&
        (winListeners.get('touchend')?.size ?? 0) === 0 &&
        (winListeners.get('keydown')?.size ?? 0) === 0,
      'All one-shot gesture listeners must be unregistered cleanly'
    );
    assert(core.getDeckChannel('A')!.getIsPlaying() === true, 'Deck A must resume playing right after first tap');
    assert(
      gestureEvents[0] === true && gestureEvents[gestureEvents.length - 1] === false,
      'onGestureUnlockStateChange must emit true -> false transition'
    );

    // --- Verify clean dispose() ---
    core.dispose();
    assert(
      (docListeners.get('visibilitychange')?.size ?? 0) === 0,
      'dispose() must remove document visibilitychange listener'
    );
    assert(
      (winListeners.get('pointerdown')?.size ?? 0) === 0,
      'dispose() must leave zero window gesture listeners'
    );
    assert(getActiveAudioContextCount() === 0, 'dispose() must close and release singleton AudioContext');
    assert(core.getNeedsAudioGestureUnlock() === false, 'dispose() must clear needsAudioGestureUnlock');
  } finally {
    g.AudioContext = prevAudioCtx;
    g.window = prevWindow;
    g.document = prevDoc;
  }
}

// ============================================================================
// Test 5: Static WKWebView Worklet Bundling, Blob Fallback & Hygiene Audit
// ============================================================================

async function testWorkletBundlingAndLoaderSafety(): Promise<void> {
  const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');

  // 1. Verify loadAudioWorkletModuleSafely rejects data: URLs
  let addModuleCalls = 0;
  const fakeCtx = {
    audioWorklet: {
      addModule: async (_url: string) => {
        addModuleCalls++;
      },
    },
  } as unknown as AudioContext;

  const dataUrlResult = await loadAudioWorkletModuleSafely(
    fakeCtx,
    'data:application/javascript;base64,Y29uc29sZS5sb2coMSk='
  );
  assert(dataUrlResult === false && addModuleCalls === 0, 'loadAudioWorkletModuleSafely must reject data: URLs');

  // 2. Verify Blob URL fallback immediately calls URL.revokeObjectURL after addModule
  let revokedUrl: string | null = null;
  let createdBlobUrl: string | null = null;
  let attempt = 0;
  const fallbackCtx = {
    audioWorklet: {
      addModule: async (url: string) => {
        attempt++;
        if (attempt === 1) {
          throw new Error('WKWebView custom scheme rejection');
        }
        assert(url.startsWith('blob:'), 'Second attempt must use temporary blob: URL');
      },
    },
  } as unknown as AudioContext;

  const prevFetch = globalThis.fetch;
  const prevCreateObj = URL.createObjectURL;
  const prevRevokeObj = URL.revokeObjectURL;
  try {
    globalThis.fetch = (async () =>
      ({
        ok: false,
        status: 0, // Capacitor WKWebView local file status === 0!
        text: async () => 'registerProcessor("artss-master-bus-processor", class {});',
      }) as unknown as Response) as typeof fetch;
    URL.createObjectURL = () => {
      createdBlobUrl = 'blob:capacitor://localhost/temp-worklet';
      return createdBlobUrl;
    };
    URL.revokeObjectURL = (url: string) => {
      revokedUrl = url;
    };

    const ok = await loadAudioWorkletModuleSafely(fallbackCtx, '/assets/masterDsp.worklet.js');
    assert(ok === true, 'Temporary Blob URL fallback must succeed when static URL fails with status 0');
    assert(
      revokedUrl !== null && revokedUrl === createdBlobUrl,
      'URL.revokeObjectURL must be called immediately after addModule'
    );
  } finally {
    globalThis.fetch = prevFetch;
    URL.createObjectURL = prevCreateObj;
    URL.revokeObjectURL = prevRevokeObj;
  }

  // 3. Verify Step 9 duplicate facade `wavStreamDecoder.ts` is cleanly removed
  const oldFacadePath = path.join(root, 'src/audio/dsp/wavStreamDecoder.ts');
  assert(!fs.existsSync(oldFacadePath), 'Redundant src/audio/dsp/wavStreamDecoder.ts must be removed');

  // 4. Verify vite.config.ts forbids asset/worklet inlining
  const viteCfg = fs.readFileSync(path.join(root, 'vite.config.ts'), 'utf8');
  assert(
    viteCfg.includes('assetsInlineLimit: 0'),
    'vite.config.ts must set assetsInlineLimit: 0 so worklets are never inlined'
  );

  // 5. Verify production dist/assets bundle has standalone masterDsp.worklet-*.js and ZERO data: URL inlining
  const distAssetsDir = path.join(root, 'dist/assets');
  if (fs.existsSync(distAssetsDir)) {
    const files = fs.readdirSync(distAssetsDir).sort();
    const workletFile = files.find((f) => /^masterDsp\.worklet-[^/]+\.js$/.test(f));
    assert(Boolean(workletFile), 'Production dist/assets must emit standalone masterDsp.worklet-*.js');
    const workletCode = fs.readFileSync(path.join(distAssetsDir, workletFile!), 'utf8');
    assert(
      workletCode.includes('artss-master-bus-processor'),
      'Standalone worklet bundle must register artss-master-bus-processor'
    );
    const hasHbType = /["'`]hb["'`]/.test(workletCode);
    const hasHbFields =
      workletCode.includes('audioTime') &&
      workletCode.includes('intervalMs') &&
      workletCode.includes('postMessage');
    assert(
      hasHbType && hasHbFields,
      'Standalone worklet bundle must contain Step 10 quantum heartbeat emitter'
    );

    const indexFile = files.find((f) => /^index-[^/]+\.js$/.test(f));
    assert(Boolean(indexFile), 'Production dist/assets must contain index-*.js');
    const indexCode = fs.readFileSync(path.join(distAssetsDir, indexFile!), 'utf8');
    assert(
      !/data:(application|text)\/javascript/i.test(indexCode),
      'Production index bundle must NEVER inline AudioWorklet or Worker modules into data: URLs'
    );
  }

  // 6. Verify DjReleaseEngine.ts exposes all 5 Step 10 diagnostic fields
  const engineSrc = fs.readFileSync(path.join(root, 'src/audio/DjReleaseEngine.ts'), 'utf8');
  for (const field of [
    'clockSource',
    'heartbeatIntervalMs',
    'lookaheadHorizonMs',
    'audioRecoveryCount',
    'needsAudioGestureUnlock',
  ]) {
    assert(engineSrc.includes(field), `DjReleaseEngine.ts must expose ${field} in diagnostics`);
  }
}

async function main(): Promise<void> {
  testQuantumHeartbeatMathAndProcessor();
  testClockArbitrationZeroDoubleTicks();
  testDynamicHiddenLookaheadHorizon();
  await testIosScreenLockWatchdogAndRecovery();
  await testWorkletBundlingAndLoaderSafety();
  console.log('ALL_STEP10_INVARIANTS_PASSED');
}

void main().catch((err) => {
  console.error(err);
  process.exit(1);
});
