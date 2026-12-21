/**
 * ARTSS DJ CREATOR — Step 20.03 (Modernization Step 3 of 15) Invariant Suite
 *
 * Verifies:
 * 1. Strict Singleton AudioContextHost (ensures <= 1 AudioContext across repeated ensureContext calls).
 * 2. Race-free unlock() without stuck `finally` promise bug (running -> suspended -> unlock calls resume).
 * 3. Synchronous ctx.resume() inside user gesture call stack (0 awaits before resume).
 * 4. OS interruption lifecycle ('running' -> 'interrupted' -> 'suspended' -> 200 ms auto-resume)
 *    + immediate onClockActiveChange(false / true) notifications.
 * 5. WebKit Bug #323104 healIosAudioSession(): strict 'ambient' -> setTimeout(0) -> 'playback' cycle + debounce.
 * 6. Explicit suspendByApp() strictly blocks visibilitychange / appStateChange auto-resume until resumeByApp().
 * 7. Runtime Capacitor App bridge (sync + async unsubscribe-before-resolve), Layer 1 static hygiene,
 *    and canonical docs/IOS_NATIVE_AUDIO_SETUP.md markers.
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import {
  AudioContextHost,
  type AudioBufferSourceNodeLike,
  type AudioContextHostEnvironment,
  type AudioContextLike,
  type HostTimerId,
  type NavigatorAudioSessionLike,
  type NavigatorAudioSessionState,
  type NavigatorAudioSessionType,
} from '../src/audio/AudioContextHost';
import {
  subscribeNativeAppStateChange,
  type CapacitorAppState,
  type CapacitorPluginListenerHandle,
  type CapacitorRuntimeLike,
} from '../src/platform/capacitorRuntime';
import type { AudioEngineState } from '../src/contracts';

const ROOT = process.cwd();

interface ScheduledTimer {
  readonly id: number;
  readonly runAtMs: number;
  readonly cb: () => void;
  cleared: boolean;
}

interface FakeClock {
  nowMs: number;
  setTimeout(cb: () => void, ms: number): HostTimerId;
  clearTimeout(id: HostTimerId): void;
  advanceBy(ms: number): void;
  activeTimerCount(): number;
}

function createFakeClock(startMs = 1_000): FakeClock {
  let nextId = 1;
  const timers: ScheduledTimer[] = [];

  const clock: FakeClock = {
    nowMs: startMs,
    setTimeout(cb: () => void, ms: number): HostTimerId {
      const id = nextId++;
      timers.push({
        id,
        runAtMs: clock.nowMs + Math.max(0, ms),
        cb,
        cleared: false,
      });
      return id;
    },
    clearTimeout(id: HostTimerId): void {
      for (const t of timers) {
        if (t.id === id) {
          t.cleared = true;
        }
      }
    },
    advanceBy(ms: number): void {
      const target = clock.nowMs + Math.max(0, ms);
      while (true) {
        let earliest: ScheduledTimer | null = null;
        for (const t of timers) {
          if (t.cleared) continue;
          if (t.runAtMs <= target) {
            if (!earliest || t.runAtMs < earliest.runAtMs || (t.runAtMs === earliest.runAtMs && t.id < earliest.id)) {
              earliest = t;
            }
          }
        }
        if (!earliest) break;
        earliest.cleared = true;
        clock.nowMs = earliest.runAtMs;
        earliest.cb();
      }
      clock.nowMs = target;
    },
    activeTimerCount(): number {
      return timers.filter((t) => !t.cleared).length;
    },
  };

  return clock;
}

interface MockAudioContext extends AudioContextLike {
  state: AudioContextState | 'interrupted';
  resumeCalls: number;
  suspendCalls: number;
  closeCalls: number;
  silentKickStarts: number;
  silentKickDisconnects: number;
  setExternalState(next: AudioContextState | 'interrupted'): void;
}

function createMockAudioContext(
  initialState: AudioContextState | 'interrupted' = 'suspended'
): MockAudioContext {
  const ctx: MockAudioContext = {
    state: initialState,
    sampleRate: 48_000,
    currentTime: 0,
    baseLatency: 0.0053,
    outputLatency: 0.011,
    destination: { channelCount: 2 },
    onstatechange: null,
    resumeCalls: 0,
    suspendCalls: 0,
    closeCalls: 0,
    silentKickStarts: 0,
    silentKickDisconnects: 0,
    setExternalState(next: AudioContextState | 'interrupted'): void {
      ctx.state = next;
      ctx.onstatechange?.();
    },
    resume(): Promise<void> {
      ctx.resumeCalls += 1;
      if (ctx.state !== 'closed') {
        ctx.state = 'running';
        ctx.onstatechange?.();
      }
      return Promise.resolve();
    },
    suspend(): Promise<void> {
      ctx.suspendCalls += 1;
      if (ctx.state !== 'closed') {
        ctx.state = 'suspended';
        ctx.onstatechange?.();
      }
      return Promise.resolve();
    },
    close(): Promise<void> {
      ctx.closeCalls += 1;
      ctx.state = 'closed';
      ctx.onstatechange?.();
      return Promise.resolve();
    },
    createBuffer(channels: number, length: number, sampleRate: number): unknown {
      return { channels, length, sampleRate };
    },
    createBufferSource(): AudioBufferSourceNodeLike {
      const node: AudioBufferSourceNodeLike = {
        buffer: null,
        onended: null,
        connect(): void {},
        disconnect(): void {
          ctx.silentKickDisconnects += 1;
        },
        start(): void {
          ctx.silentKickStarts += 1;
          node.onended?.();
        },
      };
      return node;
    },
  };
  return ctx;
}

interface MockAudioSession extends NavigatorAudioSessionLike {
  readonly typeWrites: NavigatorAudioSessionType[];
  setSessionState(next: NavigatorAudioSessionState): void;
  readonly listenerCount: () => number;
}

function createMockAudioSession(initialType: NavigatorAudioSessionType = 'auto'): MockAudioSession {
  let currentType: NavigatorAudioSessionType = initialType;
  let currentState: NavigatorAudioSessionState = 'inactive';
  const listeners = new Set<() => void>();
  const typeWrites: NavigatorAudioSessionType[] = [];

  return {
    get type(): NavigatorAudioSessionType {
      return currentType;
    },
    set type(val: NavigatorAudioSessionType) {
      currentType = val;
      typeWrites.push(val);
    },
    get state(): NavigatorAudioSessionState {
      return currentState;
    },
    typeWrites,
    addEventListener(type: 'statechange', listener: () => void): void {
      if (type === 'statechange') listeners.add(listener);
    },
    removeEventListener(type: 'statechange', listener: () => void): void {
      if (type === 'statechange') listeners.delete(listener);
    },
    setSessionState(next: NavigatorAudioSessionState): void {
      currentState = next;
      for (const fn of listeners) fn();
    },
    listenerCount(): number {
      return listeners.size;
    },
  };
}

interface TestHarness {
  readonly clock: FakeClock;
  readonly session: MockAudioSession;
  readonly createdContexts: MockAudioContext[];
  readonly env: AudioContextHostEnvironment;
  triggerVisibility(isHidden: boolean): void;
  triggerAppState(isActive: boolean): void;
  triggerPointerDown(): void;
  setHidden(hidden: boolean): void;
}

function createTestHarness(initialContextState: AudioContextState | 'interrupted' = 'suspended'): TestHarness {
  const clock = createFakeClock(10_000);
  const session = createMockAudioSession('auto');
  const createdContexts: MockAudioContext[] = [];
  let hidden = false;

  const visListeners = new Set<(isHidden: boolean) => void>();
  const appListeners = new Set<(isActive: boolean) => void>();
  const gestureListeners = new Set<() => void>();

  const env: AudioContextHostEnvironment = {
    createAudioContext: () => {
      const ctx = createMockAudioContext(initialContextState);
      createdContexts.push(ctx);
      return ctx;
    },
    getAudioSession: () => session,
    setTimeout: (cb, ms) => clock.setTimeout(cb, ms),
    clearTimeout: (id) => clock.clearTimeout(id),
    nowMs: () => clock.nowMs,
    isDocumentHidden: () => hidden,
    onVisibilityChange: (cb) => {
      visListeners.add(cb);
      return () => {
        visListeners.delete(cb);
      };
    },
    onAppStateChange: (cb) => {
      appListeners.add(cb);
      return () => {
        appListeners.delete(cb);
      };
    },
    onUserGesture: (cb) => {
      gestureListeners.add(cb);
      return () => {
        gestureListeners.delete(cb);
      };
    },
  };

  return {
    clock,
    session,
    createdContexts,
    env,
    triggerVisibility(isHidden: boolean): void {
      hidden = isHidden;
      for (const cb of visListeners) cb(isHidden);
    },
    triggerAppState(isActive: boolean): void {
      for (const cb of appListeners) cb(isActive);
    },
    triggerPointerDown(): void {
      for (const cb of gestureListeners) cb();
    },
    setHidden(isHidden: boolean): void {
      hidden = isHidden;
    },
  };
}

function testSingletonContextGuarantee(): void {
  AudioContextHost.resetInstanceForTesting();
  const harness = createTestHarness('suspended');

  const host1 = AudioContextHost.getInstance({ environment: harness.env });
  const host2 = AudioContextHost.getInstance();
  assert.equal(host1, host2, 'AudioContextHost.getInstance() must return strict singleton');

  const ctx1 = host1.ensureContext();
  const ctx2 = host1.ensureContext();
  const ctx3 = host2.ensureContext();

  assert.equal(ctx1, ctx2);
  assert.equal(ctx2, ctx3);
  assert.equal(
    harness.createdContexts.length,
    1,
    `Singleton must create strictly 1 AudioContext, created ${harness.createdContexts.length}`
  );
  assert.equal(harness.session.type, 'playback', 'ensureContext must configure audioSession.type = playback');

  AudioContextHost.resetInstanceForTesting();
}

async function testUnlockNoStuckFinallyPromiseBug(): Promise<void> {
  const harness = createTestHarness('running');
  const host = new AudioContextHost({ environment: harness.env });
  const ctx = host.ensureContext() as MockAudioContext;

  // Context already starts in 'running'
  assert.equal(host.getState(), 'running');
  const firstUnlock = await host.unlock();
  assert.equal(firstUnlock, true);
  assert.equal(ctx.resumeCalls, 0);

  // OS suspends the context later
  ctx.setExternalState('suspended');
  assert.equal(host.getState(), 'suspended');
  assert.equal(host.isClockActive(), false);

  // Second unlock MUST genuinely invoke ctx.resume() and restore 'running'
  const secondUnlock = await host.unlock();
  assert.equal(secondUnlock, true);
  assert.equal(ctx.resumeCalls, 1, 'Second unlock() after running -> suspended MUST invoke ctx.resume()');
  assert.equal(host.getState(), 'running');
  assert.equal(host.isClockActive(), true);

  host.dispose();
}

function testSynchronousGestureStackResume(): void {
  const harness = createTestHarness('suspended');
  const host = new AudioContextHost({ environment: harness.env });
  const ctx = host.ensureContext() as MockAudioContext;

  assert.equal(ctx.resumeCalls, 0);
  // Fire pointerdown and assert synchronously on the VERY NEXT line (zero await before resume)
  harness.triggerPointerDown();
  assert.equal(
    ctx.resumeCalls,
    1,
    'ctx.resume() MUST execute synchronously inside pointerdown handler stack before returning'
  );
  assert.equal(host.getState(), 'running');

  host.dispose();
}

async function testInterruptedToSuspended200msAutoResumeAndClockBus(): Promise<void> {
  const harness = createTestHarness('running');
  const host = new AudioContextHost({
    environment: harness.env,
    interruptedAutoResumeDelayMs: 200,
  });

  const states: AudioEngineState[] = [];
  const clockTransitions: boolean[] = [];
  host.onStateChange((next) => states.push(next));
  host.onClockActiveChange((running) => clockTransitions.push(running));

  const ctx = host.ensureContext() as MockAudioContext;
  assert.equal(host.getState(), 'running');
  assert.equal(host.isClockActive(), true);

  // Incoming iOS phone call / alarm interrupts Web Audio
  ctx.setExternalState('interrupted');
  assert.equal(host.getState(), 'interrupted');
  assert.equal(host.isClockActive(), false);
  assert.deepEqual(clockTransitions, [true, false]);

  // OS releases audio session -> WebKit transitions 'interrupted' -> 'suspended'
  ctx.setExternalState('suspended');
  assert.equal(host.getState(), 'suspended');
  assert.equal(ctx.resumeCalls, 0, 'resume() must NOT fire immediately at 0 ms');

  // At 100 ms: still waiting for 200 ms debounce window
  harness.clock.advanceBy(100);
  assert.equal(ctx.resumeCalls, 0, 'resume() must NOT fire prematurely at 100 ms');

  // At 200 ms: auto-resume fires automatically and restores 'running' + clockActive(true)
  harness.clock.advanceBy(100);
  await Promise.resolve();
  assert.equal(ctx.resumeCalls, 1, 'Auto-resume MUST trigger at 200 ms after interrupted -> suspended');
  assert.equal(host.getState(), 'running');
  assert.equal(host.isClockActive(), true);
  assert.deepEqual(clockTransitions, [true, false, true]);
  assert.ok(states.includes('interrupted'));

  host.dispose();
  assert.equal(harness.clock.activeTimerCount(), 0, 'dispose() must clear all timers');
}

async function testWebKitBug323104HealCycle(): Promise<void> {
  const harness = createTestHarness('suspended');
  const host = new AudioContextHost({
    environment: harness.env,
    healDebounceMs: 250,
  });
  const ctx = host.ensureContext() as MockAudioContext;
  // Clear initial setup write so we inspect strictly the healIosAudioSession sequence
  harness.session.typeWrites.length = 0;

  const healPromise = host.healIosAudioSession({ force: true });

  // Synchronously inside healIosAudioSession: 'ambient' written immediately, 'playback' queued in setTimeout(0)
  assert.deepEqual(
    harness.session.typeWrites,
    ['ambient'],
    'WebKit #323104 heal must write ambient synchronously before macrotask setTimeout(0)'
  );

  // Advance macrotask timer (0 ms) -> writes 'playback', increments healCount, resumes + 1-sample kick
  harness.clock.advanceBy(0);
  const healed = await healPromise;

  assert.equal(healed, true);
  assert.deepEqual(
    harness.session.typeWrites,
    ['ambient', 'playback'],
    'WebKit #323104 heal must follow strict ambient -> setTimeout(0) -> playback sequence'
  );
  assert.equal(host.getHealCount(), 1);
  assert.equal(ctx.state, 'running');
  assert.ok(ctx.silentKickStarts >= 1, 'Heal must fire 1-sample silent buffer kick');
  assert.ok(ctx.silentKickDisconnects >= 1, '1-sample silent source must disconnect in onended');

  // Debounce check (within 250 ms without force -> skipped)
  harness.clock.advanceBy(100);
  const debounced = await host.healIosAudioSession();
  assert.equal(debounced, false, 'Non-forced heal within 250 ms debounce window must be suppressed');
  assert.equal(host.getHealCount(), 1);

  // After 250 ms debounce expires -> allowed again
  harness.clock.advanceBy(200);
  const secondHealPromise = host.healIosAudioSession();
  harness.clock.advanceBy(0);
  assert.equal(await secondHealPromise, true);
  assert.equal(host.getHealCount(), 2);

  host.dispose();
}

async function testSuspendByAppRespectedAcrossFocusTransitions(): Promise<void> {
  const harness = createTestHarness('running');
  const host = new AudioContextHost({ environment: harness.env });
  const ctx = host.ensureContext() as MockAudioContext;

  await host.suspendByApp();
  assert.equal(host.isAppSuspended(), true);
  assert.equal(host.getState(), 'suspended');
  assert.equal(host.isClockActive(), false);
  assert.equal(ctx.suspendCalls, 1);

  // Simulate background/foreground transitions & visibility return while appSuspended === true
  harness.triggerVisibility(true);
  harness.triggerVisibility(false);
  harness.triggerAppState(false);
  harness.triggerAppState(true);
  harness.triggerPointerDown();
  harness.clock.advanceBy(500);
  await Promise.resolve();

  assert.equal(
    ctx.resumeCalls,
    0,
    'Explicit suspendByApp() MUST block automatic resume across visibility/appState/gesture events'
  );
  assert.equal(host.getState(), 'suspended');

  // Explicit resumeByApp() restores playback cleanly
  const resumed = await host.resumeByApp();
  assert.equal(resumed, true);
  assert.equal(host.isAppSuspended(), false);
  assert.equal(ctx.resumeCalls, 1);
  assert.equal(host.getState(), 'running');
  assert.equal(host.isClockActive(), true);

  const diag = host.getDiagnosticsSnapshot();
  assert.equal(diag.state, 'running');
  assert.equal(diag.sampleRate, 48_000);
  assert.equal(diag.audioSessionType, 'playback');
  assert.equal(diag.isAppSuspended, false);
  assert.equal(diag.isClockActive, true);
  assert.ok(diag.baseLatencySec > 0);
  assert.ok(diag.outputLatencySec > 0);

  host.dispose();
  assert.equal(harness.session.listenerCount(), 0, 'dispose() must remove audioSession statechange listener');
}

async function testCapacitorRuntimeAppBridgeAndStaticAudit(): Promise<void> {
  // 1. Safe no-op when runtime is absent
  const noopUnsub = subscribeNativeAppStateChange(() => {}, null);
  noopUnsub();

  // 2. Async handle race: unsubscribe invoked BEFORE addListener Promise resolves -> handle.remove() still called!
  let resolveReg: ((h: CapacitorPluginListenerHandle) => void) | null = null;
  let removedCount = 0;
  let activeEvents: boolean[] = [];

  const asyncCap: CapacitorRuntimeLike = {
    isNativePlatform: () => true,
    getPlatform: () => 'ios',
    Plugins: {
      App: {
        addListener(_eventName: 'appStateChange', cb: (state: CapacitorAppState) => void) {
          return new Promise<CapacitorPluginListenerHandle>((resolve) => {
            resolveReg = (handle) => {
              resolve(handle);
            };
            // Store cb for late invocation check after unsubscribe
            setTimeout(() => cb({ isActive: true }), 0);
          });
        },
      },
    },
  };

  const unsubEarly = subscribeNativeAppStateChange((isActive) => {
    activeEvents.push(isActive);
  }, asyncCap);
  unsubEarly(); // Unsubscribe BEFORE Promise resolves

  assert.ok(resolveReg !== null);
  (resolveReg as (h: CapacitorPluginListenerHandle) => void)({
    remove: () => {
      removedCount += 1;
    },
  });
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(removedCount, 1, 'Async listener handle must be removed even if unsubscribed before resolution');

  // 3. Synchronous Capacitor App plugin listener test
  let capturedListener: ((state: CapacitorAppState) => void) | null = null;
  let syncRemoved = 0;
  activeEvents = [];
  const syncCap: CapacitorRuntimeLike = {
    isNativePlatform: () => true,
    getPlatform: () => 'ios',
    Plugins: {
      App: {
        addListener(_eventName: 'appStateChange', cb: (state: CapacitorAppState) => void) {
          capturedListener = cb;
          return {
            remove: () => {
              syncRemoved += 1;
            },
          };
        },
      },
    },
  };

  const unsubSync = subscribeNativeAppStateChange((active) => activeEvents.push(active), syncCap);
  assert.ok(capturedListener !== null);
  (capturedListener as (s: CapacitorAppState) => void)({ isActive: false });
  (capturedListener as (s: CapacitorAppState) => void)({ isActive: true });
  assert.deepEqual(activeEvents, [false, true]);
  unsubSync();
  assert.equal(syncRemoved, 1);
  (capturedListener as (s: CapacitorAppState) => void)({ isActive: false });
  assert.deepEqual(activeEvents, [false, true], 'Unsubscribed listener must ignore further callbacks');

  // 4. Static hygiene audit on AudioContextHost.ts & capacitorRuntime.ts
  const hostSrc = fs.readFileSync(path.join(ROOT, 'src/audio/AudioContextHost.ts'), 'utf8');
  const runtimeSrc = fs.readFileSync(path.join(ROOT, 'src/platform/capacitorRuntime.ts'), 'utf8');
  const hostCodeOnly = hostSrc.replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, '');
  const runtimeCodeOnly = runtimeSrc.replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, '');
  const forbiddenRe = /:\s*any\b|\bas\s+any\b|<any>|@ts-ignore|\/\/\s*TODO\b/;

  assert.equal(
    /from\s+['"][^'"]*(\/ui\/|\/platform\/|@capacitor)/.test(hostCodeOnly),
    false,
    'AudioContextHost.ts (Layer 1) must NOT import from src/ui/, src/platform/, or @capacitor'
  );
  assert.equal(forbiddenRe.test(hostCodeOnly), false, 'AudioContextHost.ts must have 0 any / @ts-ignore / TODO');
  assert.equal(forbiddenRe.test(runtimeCodeOnly), false, 'capacitorRuntime.ts must have 0 any / @ts-ignore / TODO');
  assert.equal(
    /from\s+['"]@capacitor\//.test(runtimeCodeOnly),
    false,
    'capacitorRuntime.ts must NOT statically import @capacitor/* packages'
  );

  // 5. Canonical docs/IOS_NATIVE_AUDIO_SETUP.md verification
  const docPath = path.join(ROOT, 'docs/IOS_NATIVE_AUDIO_SETUP.md');
  assert.ok(fs.existsSync(docPath), 'docs/IOS_NATIVE_AUDIO_SETUP.md must exist');
  const docText = fs.readFileSync(docPath, 'utf8');
  for (const marker of ['UIBackgroundModes', 'AVAudioSession', '323104', '321511', 'WKAppBoundDomains']) {
    assert.ok(
      docText.includes(marker),
      `docs/IOS_NATIVE_AUDIO_SETUP.md must document required marker: ${marker}`
    );
  }
}

async function main(): Promise<void> {
  testSingletonContextGuarantee();
  await testUnlockNoStuckFinallyPromiseBug();
  testSynchronousGestureStackResume();
  await testInterruptedToSuspended200msAutoResumeAndClockBus();
  await testWebKitBug323104HealCycle();
  await testSuspendByAppRespectedAcrossFocusTransitions();
  await testCapacitorRuntimeAppBridgeAndStaticAudit();
  console.log('ALL_STEP20_03_AUDIO_CONTEXT_HOST_INVARIANTS_PASSED');
}

main().catch((err: unknown) => {
  console.error('STEP20_03_AUDIO_CONTEXT_HOST INVARIANT FAILED:', err);
  process.exit(1);
});
