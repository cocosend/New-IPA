/**
 * ARTSS DJ CREATOR — Layer 1 AudioCore (Step 10 Hardened)
 *
 * Owns:
 * - Single Hardware AudioContext singleton (native 48 kHz priority, zero forced resampling)
 * - AudioWorklet Heartbeat + LookaheadScheduler clock arbitration (21.33 ms @ 48 kHz / 20.32 ms @ 44.1 kHz,
 *   115 ms foreground / 480 ms hidden lookahead, automatic Worker fallback)
 * - iOS Screen-Lock Watchdog (`visibilitychange` -> frozen `currentTime` detector -> controlled
 *   AudioContext & AudioNode graph rebuild reusing WavBufferPool AudioBuffers + one-shot gesture unlock)
 * - MasterBusChain (28Hz DC HPF -> Soft Bus Compressor -> -0.5 dBFS Lookahead Limiter -> Analyser)
 * - FxSendRack (Tempo-Synced Dub Delay, Reverb Wash, lazy performance FX, lookahead Gate)
 * - DeckAudioChannel A & B (LR4 Isolator EQ, Bipolar Color Filter, Fader, Equal-Power Crossfader)
 * - WavBufferPool (LRU memory manager: max 2/3 WAV AudioBuffers in RAM)
 * - TelemetryBuffer (zero-alloc Float32Array updated on scheduler clock)
 */

import type {
  ActiveFxName,
  CrossfaderCurve,
  DeckId,
  KeyLockMode,
  MasterSoundProfile,
  DeckStemsState,
} from '../types';
import { TelemetryBuffer, TelemetrySlot, type ReadonlyTelemetryView } from '../core/telemetry';
import { crossfaderGains } from './audioQualityDsp';
import {
  DeckAudioChannel,
  type DeckChannelRecoverySnapshot,
  type DeckMeterSnapshot,
} from './DeckAudioChannel';
import { FxSendRack } from './FxSendRack';
import {
  LookaheadScheduler,
  type LookaheadListener,
  type LookaheadWindow,
  type SchedulerClockSource,
  type SchedulerStats,
} from './LookaheadScheduler';
import {
  MasterBusChain,
  encodeInterleavedInt16ToWavBlob,
  type MasterMeteringTelemetry,
} from './MasterBusChain';
import {
  LiveSetRecorder,
  type RecorderDiagnostics,
  type RecorderSnapshotListener,
} from './LiveSetRecorder';
import type { RecorderBitDepth } from './dsp/wavRecorderFormat';
import { WavBufferPool, type WavPoolStats } from './WavBufferPool';
import { wasmDspKernel } from './wasm/WasmDspKernel';

type WebkitAudioContextCtor = typeof AudioContext;

const DECK_IDS: readonly DeckId[] = ['A', 'B'];
export const WATCHDOG_FREEZE_PROBE_MS = 220; // 200–250 ms spec for iOS frozen-currentTime detection
const RESUME_GUARD_TIMEOUT_MS = 140;

/**
 * Step 9/10 Hardware AudioContext Singleton Registry:
 * Guarantees strictly <= 1 active AudioContext across the entire app lifecycle
 * (critical on iOS WebKit where multiple AudioContexts exhaust hardware IO units and cause crashes).
 */
let singletonAudioContext: AudioContext | null = null;
let singletonOwnerCore: AudioCore | null = null;

export function getActiveAudioContextCount(): number {
  return singletonAudioContext && singletonAudioContext.state !== 'closed' ? 1 : 0;
}

export function getSingletonAudioContext(): AudioContext | null {
  return singletonAudioContext && singletonAudioContext.state !== 'closed'
    ? singletonAudioContext
    : null;
}

function getAudioContextCtor(): WebkitAudioContextCtor {
  const g = globalThis as unknown as {
    AudioContext?: WebkitAudioContextCtor;
    webkitAudioContext?: WebkitAudioContextCtor;
  };
  const ctor = g.AudioContext ?? g.webkitAudioContext;
  if (!ctor) {
    throw new Error('Web Audio API is unavailable in this environment');
  }
  return ctor;
}

/**
 * Acquires the single shared AudioContext running at the device's native hardware sample rate
 * (48 kHz on iOS / modern audio hardware, or native 44.1 kHz without forced 44.1 -> 48 kHz resampling).
 */
function acquireSingletonAudioContext(owner: AudioCore): AudioContext {
  if (singletonAudioContext && singletonAudioContext.state !== 'closed') {
    singletonOwnerCore = owner;
    return singletonAudioContext;
  }
  const Ctor = getAudioContextCtor();
  // Do NOT pass a hardcoded sampleRate — omitting sampleRate lets WebKit/Chromium open
  // directly at the native hardware clock (48 kHz on iPhone/iPad) with zero OS resampling.
  const ctx = new Ctor({ latencyHint: 'interactive' });
  singletonAudioContext = ctx;
  singletonOwnerCore = owner;
  return ctx;
}

function detectMobileMemoryConstrained(): boolean {
  if (typeof navigator === 'undefined') return false;
  const ua = navigator.userAgent || '';
  const isIos =
    /iPad|iPhone|iPod/i.test(ua) ||
    (navigator.platform === 'MacIntel' && (navigator.maxTouchPoints ?? 0) > 1);
  const isMobile = isIos || /Android|Mobile/i.test(ua);
  const devMem = (navigator as Navigator & { deviceMemory?: number }).deviceMemory;
  return isMobile || (typeof devMem === 'number' && devMem <= 4);
}

/**
 * Non-blocking guarded AudioContext.resume() that never hangs forever when iOS WebKit
 * blocks automatic resume outside a user gesture.
 */
async function guardedResumeAudioContext(
  ctx: AudioContext,
  timeoutMs = RESUME_GUARD_TIMEOUT_MS
): Promise<boolean> {
  if (ctx.state === 'running') return true;
  if (ctx.state === 'closed') return false;
  let timerId: ReturnType<typeof setTimeout> | null = null;
  try {
    const resumePromise = Promise.resolve(ctx.resume()).then(() => true);
    const timeoutPromise = new Promise<boolean>((resolve) => {
      timerId = setTimeout(() => resolve(false), Math.max(20, timeoutMs));
    });
    await Promise.race([resumePromise, timeoutPromise]);
    return (ctx.state as string) === 'running';
  } catch {
    return false;
  } finally {
    if (timerId !== null) {
      clearTimeout(timerId);
    }
  }
}

export interface AudioCoreOptions {
  /** Override frozen-currentTime probe delay in ms (default 220 ms) for deterministic tests */
  watchdogProbeMs?: number;
  /** Override non-blocking resume guard timeout in ms (default 140 ms) */
  resumeTimeoutMs?: number;
  /** Disable spawning real Web Workers (for Node/tsx unit tests) */
  disableWebWorker?: boolean;
}

export interface CoreMeteringSnapshot {
  deckA: DeckMeterSnapshot | null;
  deckB: DeckMeterSnapshot | null;
  master: MasterMeteringTelemetry | null;
  masterVuL: number;
  masterVuR: number;
  masterPeakHoldL: number;
  masterPeakHoldR: number;
  masterCompGrDb: number;
  masterClip: boolean;
}

export interface AudioCoreDiagnostics {
  readonly audioContextState: string;
  readonly sampleRate: number;
  readonly clockSource: SchedulerClockSource;
  readonly heartbeatIntervalMs: number;
  readonly lookaheadHorizonMs: number;
  readonly audioRecoveryCount: number;
  readonly needsAudioGestureUnlock: boolean;
  readonly keyLockMode: KeyLockMode;
  readonly wsolaActiveDecks: { readonly A: boolean; readonly B: boolean };
  readonly wsolaLatencyMs: number;
  readonly wsolaMemoryKb: number;
  readonly recorder: RecorderDiagnostics;
  readonly scheduler: SchedulerStats;
  readonly wavPool: WavPoolStats;
}

interface PendingDeckRecovery {
  readonly deckId: DeckId;
  readonly snapshot: DeckChannelRecoverySnapshot;
}

export class AudioCore {
  public readonly telemetry = new TelemetryBuffer();
  public readonly wavPool: WavBufferPool;
  public readonly scheduler: LookaheadScheduler;
  public readonly liveRecorder: LiveSetRecorder;

  private readonly watchdogProbeMs: number;
  private readonly resumeTimeoutMs: number;

  private ctx: AudioContext | null = null;
  private initPromise: Promise<AudioContext> | null = null;
  private recoveryPromise: Promise<boolean> | null = null;
  private masterBus: MasterBusChain | null = null;
  private fxRack: FxSendRack | null = null;
  private readonly decks: Record<DeckId, DeckAudioChannel | null> = { A: null, B: null };
  private readonly contextRecoveryListeners = new Set<(fromState: string) => void>();
  private readonly gestureUnlockStateListeners = new Set<(needed: boolean) => void>();
  private lastKnownCtxState = 'uninitialized';

  // Step 10 iOS Screen-Lock Watchdog & One-Shot Gesture Unlock State
  private disposed = false;
  private audioRecoveryCount = 0;
  private needsAudioGestureUnlock = false;
  private watchdogFreezeTimer: ReturnType<typeof setTimeout> | null = null;
  private readonly pendingGestureResumeDecks = new Map<DeckId, PendingDeckRecovery>();
  private readonly boundVisibilityHandler: (() => void) | null = null;
  private gestureUnlockArmed = false;
  private readonly boundOneShotGestureUnlock: () => void;

  private crossfaderPos = 0.5;
  private crossfaderCurve: CrossfaderCurve = 'blend';
  private crossfaderAutomationEpoch = 0;
  private crossfaderUserOwned = false;
  private masterProfile: MasterSoundProfile = 'punch';
  private keyLockMode: KeyLockMode = 'AUTO';
  private ecoKeyLockBypass = false;

  private masterVuL = 0;
  private masterVuR = 0;
  private masterPeakHoldL = 0;
  private masterPeakHoldR = 0;
  private masterCompGrSmooth = 0;
  private masterLimGrSmooth = 0;
  private clipHoldSec = 0;

  private iosSilentBuffer: AudioBuffer | null = null;
  private iosAudioUnlocked = false;

  // Reusable zero-allocation metering result struct mutated in place every tick
  private readonly meteringScratch: CoreMeteringSnapshot = {
    deckA: null,
    deckB: null,
    master: null,
    masterVuL: 0,
    masterVuR: 0,
    masterPeakHoldL: 0,
    masterPeakHoldR: 0,
    masterCompGrDb: 0,
    masterClip: false,
  };

  constructor(options?: AudioCoreOptions) {
    this.watchdogProbeMs = Math.max(10, options?.watchdogProbeMs ?? WATCHDOG_FREEZE_PROBE_MS);
    this.resumeTimeoutMs = Math.max(15, options?.resumeTimeoutMs ?? RESUME_GUARD_TIMEOUT_MS);

    // On mobile WebKit / iOS Safari, cap strictly to 2 buffers (Deck A + Deck B, 0 unpinned reserve)
    // so an extra 80 MB decoded WAV never pushes the tab into Jetsam OOM reload.
    const isConstrained = detectMobileMemoryConstrained();
    this.wavPool = new WavBufferPool(
      isConstrained ? 2 : 3,
      (isConstrained ? 175 : 280) * 1024 * 1024
    );
    this.scheduler = new LookaheadScheduler(
      () => this.ctx,
      undefined,
      undefined,
      { disableWebWorker: options?.disableWebWorker }
    );
    this.liveRecorder = new LiveSetRecorder({
      disableWebWorker: options?.disableWebWorker,
    });

    this.boundOneShotGestureUnlock = () => {
      this.handleOneShotGestureUnlock();
    };

    if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
      this.boundVisibilityHandler = () => {
        this.handleVisibilityChange(document.visibilityState === 'visible');
      };
      document.addEventListener('visibilitychange', this.boundVisibilityHandler);
      if (document.hidden) {
        this.scheduler.setBackgroundHidden(true);
      }
    }
  }

  public getContext(): AudioContext | null {
    return this.ctx;
  }

  public getCurrentAudioTime(): number {
    return this.ctx ? this.ctx.currentTime : 0;
  }

  public getSampleRate(): number {
    return this.ctx ? this.ctx.sampleRate : 48000;
  }

  public getTelemetryView(): ReadonlyTelemetryView {
    return this.telemetry.getReadOnlyView();
  }

  public getDeckChannel(id: DeckId): DeckAudioChannel | null {
    return this.decks[id];
  }

  public getFxRack(): FxSendRack | null {
    return this.fxRack;
  }

  public getMasterBus(): MasterBusChain | null {
    return this.masterBus;
  }

  public getAudioRecoveryCount(): number {
    return this.audioRecoveryCount;
  }

  public getNeedsAudioGestureUnlock(): boolean {
    return this.needsAudioGestureUnlock;
  }

  public isGestureUnlockListenerArmed(): boolean {
    return this.gestureUnlockArmed;
  }

  /**
   * Verifies every active AudioNode subgraph belongs strictly to `this.ctx`
   * (zero cross-context AudioNode leaks after an iOS Watchdog recovery rebuild).
   */
  public hasForeignContextNodes(): boolean {
    const ctx = this.ctx;
    if (!ctx) return false;
    if (this.masterBus) {
      if (this.masterBus.input.context !== ctx) return true;
      const recNode = this.masterBus.getSetRecorderNode();
      if (recNode && recNode.context !== ctx) return true;
    }
    if (this.fxRack && this.fxRack.masterInput.context !== ctx) return true;
    if (this.decks.A) {
      if (this.decks.A.input.context !== ctx) return true;
      const wA = this.decks.A.getWsolaNode();
      if (wA && wA.context !== ctx) return true;
    }
    if (this.decks.B) {
      if (this.decks.B.input.context !== ctx) return true;
      const wB = this.decks.B.getWsolaNode();
      if (wB && wB.context !== ctx) return true;
    }
    return false;
  }

  public onLookahead(listener: LookaheadListener): () => void {
    return this.scheduler.addListener(listener);
  }

  public onContextRecovery(listener: (fromState: string) => void): () => void {
    this.contextRecoveryListeners.add(listener);
    return () => {
      this.contextRecoveryListeners.delete(listener);
    };
  }

  public onGestureUnlockStateChange(listener: (needed: boolean) => void): () => void {
    this.gestureUnlockStateListeners.add(listener);
    return () => {
      this.gestureUnlockStateListeners.delete(listener);
    };
  }

  public getAudioContextState(): string {
    return this.ctx ? (this.ctx.state as string) : 'uninitialized';
  }

  public cancelAllDeckScheduledAutomation(atTime?: number): void {
    this.decks.A?.cancelScheduledAutomation(atTime);
    this.decks.B?.cancelScheduledAutomation(atTime);
  }

  public getDiagnostics(): AudioCoreDiagnostics {
    const sched = this.scheduler.getStats();
    const dA = this.decks.A;
    const dB = this.decks.B;
    const latSec = Math.max(dA?.getProcessingLatencySec() ?? 0, dB?.getProcessingLatencySec() ?? 0);
    const totalMemBytes = (dA?.getWsolaMemoryBytes() ?? 0) + (dB?.getWsolaMemoryBytes() ?? 0);
    return {
      audioContextState: this.getAudioContextState(),
      sampleRate: this.getSampleRate(),
      clockSource: sched.clockSource,
      heartbeatIntervalMs: sched.heartbeatIntervalMs,
      lookaheadHorizonMs: sched.lookaheadHorizonMs,
      audioRecoveryCount: this.audioRecoveryCount,
      needsAudioGestureUnlock: this.needsAudioGestureUnlock,
      keyLockMode: this.keyLockMode,
      wsolaActiveDecks: {
        A: Boolean(dA?.isWsolaWetActive()),
        B: Boolean(dB?.isWsolaWetActive()),
      },
      wsolaLatencyMs: Number((latSec * 1000).toFixed(2)),
      wsolaMemoryKb: Number((totalMemBytes / 1024).toFixed(1)),
      recorder: this.liveRecorder.getDiagnostics(),
      scheduler: sched,
      wavPool: this.wavPool.getStats(),
    };
  }

  public getKeyLockMode(): KeyLockMode {
    return this.keyLockMode;
  }

  public setKeyLockMode(mode: KeyLockMode): void {
    this.keyLockMode = mode;
    const now = this.ctx?.currentTime ?? 0;
    this.decks.A?.setKeyLockMode(mode, this.ecoKeyLockBypass, now);
    this.decks.B?.setKeyLockMode(mode, this.ecoKeyLockBypass, now);
  }

  public setKeyLockEcoBypass(bypass: boolean): void {
    const next = Boolean(bypass);
    if (this.ecoKeyLockBypass === next) return;
    this.ecoKeyLockBypass = next;
    const now = this.ctx?.currentTime ?? 0;
    this.decks.A?.setKeyLockMode(this.keyLockMode, next, now);
    this.decks.B?.setKeyLockMode(this.keyLockMode, next, now);
  }

  private setNeedsAudioGestureUnlock(needed: boolean): void {
    if (this.needsAudioGestureUnlock === needed) return;
    this.needsAudioGestureUnlock = needed;
    for (const listener of this.gestureUnlockStateListeners) {
      try {
        listener(needed);
      } catch {
        // Never allow listener errors to disrupt audio recovery
      }
    }
  }

  private isAnyDeckPlaying(): boolean {
    return Boolean(this.decks.A?.getIsPlaying() || this.decks.B?.getIsPlaying());
  }

  private clearWatchdogFreezeTimer(): void {
    if (this.watchdogFreezeTimer !== null) {
      clearTimeout(this.watchdogFreezeTimer);
      this.watchdogFreezeTimer = null;
    }
  }

  private notifyContextRecoveryListeners(reason: string): void {
    for (const listener of this.contextRecoveryListeners) {
      try {
        listener(reason);
      } catch {
        // Never allow listener errors to disrupt audio recovery
      }
    }
  }

  private bindAudioContextStateHandler(ctx: AudioContext): void {
    ctx.onstatechange = () => {
      if (this.disposed || this.ctx !== ctx) return;
      const st = ctx.state as string;
      const prev = this.lastKnownCtxState;
      this.lastKnownCtxState = st;
      this.telemetry.set(TelemetrySlot.AudioContextRunning, st === 'running' ? 1 : 0);
      this.scheduler.notifyAudioContextState(st);

      if (st === 'interrupted' || st === 'suspended') {
        this.iosAudioUnlocked = false;
      } else if (st === 'running') {
        if (this.needsAudioGestureUnlock || this.pendingGestureResumeDecks.size > 0) {
          this.disarmOneShotGestureUnlock();
          this.fireSilentIosUnlockKick(ctx);
          this.resumePendingRecoveredDecks();
          this.setNeedsAudioGestureUnlock(false);
        }
        if (prev === 'interrupted' || prev === 'suspended') {
          this.scheduler.resetClockAnchor();
          this.cancelAllDeckScheduledAutomation(ctx.currentTime);
          this.fireSilentIosUnlockKick(ctx);
          this.notifyContextRecoveryListeners(prev);
        }
      }
    };
  }

  private async buildAudioGraph(ctx: AudioContext): Promise<void> {
    const masterBus = new MasterBusChain(ctx);
    this.masterBus = masterBus;

    const fxRack = new FxSendRack(ctx, masterBus.input);
    this.fxRack = fxRack;

    this.decks.A = new DeckAudioChannel(
      ctx,
      'A',
      fxRack.masterInput,
      fxRack.dubDelayInput,
      fxRack.reverbWashInput
    );
    this.decks.B = new DeckAudioChannel(
      ctx,
      'B',
      fxRack.masterInput,
      fxRack.dubDelayInput,
      fxRack.reverbWashInput
    );

    this.decks.A.setKeyLockMode(this.keyLockMode, this.ecoKeyLockBypass, ctx.currentTime);
    this.decks.B.setKeyLockMode(this.keyLockMode, this.ecoKeyLockBypass, ctx.currentTime);

    this.applyCrossfaderGains();
    masterBus.setProfile(this.masterProfile);

    // Wire zero-allocation AudioWorklet Heartbeat -> LookaheadScheduler primary metronome
    masterBus.setHeartbeatListener((tick, workletAudioTime, intervalMs) => {
      this.scheduler.onWorkletHeartbeat(tick, workletAudioTime, intervalMs);
    });

    // Attach AudioWorklets sequentially (never 4-way parallel) so iOS WebKit never races
    // duplicate addModule() registrations or concurrent graph disconnect/connect swaps on first start.
    const workletOk = await masterBus.attachWorklet();
    if (this.ctx === ctx && !this.disposed) {
      await masterBus.attachSetRecorderWorklet();
    }
    if (this.ctx === ctx && !this.disposed) {
      await this.decks.A.attachWsolaWorklet();
    }
    if (this.ctx === ctx && !this.disposed) {
      await this.decks.B.attachWsolaWorklet();
    }
    if (workletOk && this.ctx === ctx && !this.disposed) {
      this.scheduler.attachWorkletHeartbeat(ctx.sampleRate);
      masterBus.setProfile(this.masterProfile);
    } else {
      this.scheduler.detachWorkletHeartbeat();
    }
  }

  /**
   * Initializes the isolated Web Audio graph and starts the LookaheadScheduler.
   * Safe to call multiple times concurrently.
   */
  public async init(): Promise<AudioContext> {
    if (this.ctx) {
      await this.resumeIfSuspended();
      return this.ctx;
    }
    if (this.initPromise) {
      return this.initPromise;
    }

    this.initPromise = (async () => {
      const ctx = acquireSingletonAudioContext(this);
      this.ctx = ctx;
      this.lastKnownCtxState = ctx.state as string;
      this.bindAudioContextStateHandler(ctx);

      await this.buildAudioGraph(ctx);

      void wasmDspKernel.warmUp();

      await this.resumeIfSuspended();
      this.fireSilentIosUnlockKick(ctx);
      this.scheduler.start();
      return ctx;
    })();

    try {
      return await this.initPromise;
    } finally {
      this.initPromise = null;
    }
  }

  /**
   * Step 10 iOS Screen-Lock Watchdog (`visibilitychange` handler):
   * 1. Switches LookaheadScheduler horizon between 480 ms (hidden) and 115 ms (visible).
   * 2. On return to visible:
   *    - If ctx.state is 'interrupted' | 'suspended': attempts guarded resume() + re-anchors clock.
   *    - If ctx.state is 'running' while playing: probes currentTime over 220 ms; if delta === 0
   *      (iOS WebKit screen-lock freeze bug), tears down & recreates AudioContext + AudioNode graph
   *      while reusing WavBufferPool AudioBuffers and preserving deck positions & transitionEpoch!
   */
  public handleVisibilityChange(visible: boolean): void {
    if (this.disposed) return;
    this.scheduler.setBackgroundHidden(!visible);
    this.clearWatchdogFreezeTimer();

    if (!visible || !this.ctx) {
      return;
    }

    const ctx = this.ctx;
    const st = ctx.state as string;
    const playing = this.isAnyDeckPlaying();

    if (st === 'interrupted' || st === 'suspended') {
      void (async () => {
        const resumed = await guardedResumeAudioContext(ctx, this.resumeTimeoutMs);
        if (this.disposed || this.ctx !== ctx) return;
        this.scheduler.resetClockAnchor();
        if (resumed) {
          this.fireSilentIosUnlockKick(ctx);
          this.setNeedsAudioGestureUnlock(false);
          this.disarmOneShotGestureUnlock();
        } else if (playing || this.pendingGestureResumeDecks.size > 0) {
          this.armOneShotGestureUnlock();
        }
      })();
      return;
    }

    if (st === 'running' && playing) {
      const startAudioTime = ctx.currentTime;
      this.watchdogFreezeTimer = setTimeout(() => {
        this.watchdogFreezeTimer = null;
        if (this.disposed || this.ctx !== ctx) return;
        if (ctx.state !== 'running' || !this.isAnyDeckPlaying()) return;
        const delta = ctx.currentTime - startAudioTime;
        if (delta <= 0) {
          void this.recoverFromFrozenAudioContext();
        }
      }, this.watchdogProbeMs);
    }
  }

  /**
   * Executes controlled AudioContext & AudioNode graph reconstruction when WebKit freezes
   * `AudioContext.currentTime` at `delta === 0` despite `state === 'running'`.
   * Reuses decoded `AudioBuffer` instances from `WavBufferPool` with ZERO disk re-read.
   */
  public async recoverFromFrozenAudioContext(): Promise<boolean> {
    if (this.disposed || !this.ctx) return false;
    if (this.recoveryPromise) {
      return this.recoveryPromise;
    }

    this.recoveryPromise = (async () => {
      const oldCtx = this.ctx;
      if (!oldCtx || this.disposed) return false;

      this.clearWatchdogFreezeTimer();
      const oldAudioNow = oldCtx.currentTime;

      // 1. Capture live deck state + reuse already-decoded AudioBuffers from WavBufferPool
      const deckBackups: Record<
        DeckId,
        {
          buffer: AudioBuffer | null;
          key: string | null;
          snapshot: DeckChannelRecoverySnapshot | null;
        }
      > = {
        A: {
          buffer: this.wavPool.getDeckBuffer('A') ?? this.decks.A?.getBuffer() ?? null,
          key: this.wavPool.getDeckKey('A'),
          snapshot: this.decks.A ? this.decks.A.captureRecoverySnapshot(oldAudioNow) : null,
        },
        B: {
          buffer: this.wavPool.getDeckBuffer('B') ?? this.decks.B?.getBuffer() ?? null,
          key: this.wavPool.getDeckKey('B'),
          snapshot: this.decks.B ? this.decks.B.captureRecoverySnapshot(oldAudioNow) : null,
        },
      };

      const savedCrossfaderEpoch = this.crossfaderAutomationEpoch;
      const savedCrossfaderUserOwned = this.crossfaderUserOwned;

      // 2. Detach worklet heartbeat (scheduler stays alive via Worker/timer fallback)
      this.scheduler.detachWorkletHeartbeat();

      // 3. Tear down stale AudioNodes bound to the frozen AudioContext
      this.decks.A?.dispose();
      this.decks.B?.dispose();
      this.decks.A = null;
      this.decks.B = null;
      this.fxRack?.dispose();
      this.fxRack = null;
      this.masterBus?.dispose();
      this.masterBus = null;
      this.iosSilentBuffer = null;
      this.iosAudioUnlocked = false;

      // 4. Close the frozen AudioContext and release the singleton slot
      oldCtx.onstatechange = null;
      if (singletonAudioContext === oldCtx) {
        singletonAudioContext = null;
      }
      if (singletonOwnerCore === this) {
        singletonOwnerCore = null;
      }
      if (oldCtx.state !== 'closed') {
        try {
          void oldCtx.close().catch(() => {});
        } catch {
          // ignore close errors on frozen contexts
        }
      }

      if (this.disposed) return false;

      // 5. Recreate singleton AudioContext and rebuild the full AudioNode graph on the fresh context
      const newCtx = acquireSingletonAudioContext(this);
      this.ctx = newCtx;
      this.lastKnownCtxState = newCtx.state as string;
      this.bindAudioContextStateHandler(newCtx);

      await this.buildAudioGraph(newCtx);
      if (this.disposed || this.ctx !== newCtx) return false;

      // Guarantee zero foreign-context nodes survived the rebuild
      if (this.hasForeignContextNodes()) {
        await this.buildAudioGraph(newCtx);
      }

      // Step 12: seamlessly rebind active LiveSetRecorder to the fresh SetRecorderWorkletNode
      // so an ongoing recording survives iOS Screen-Lock Watchdog AudioContext recreation!
      const rebuiltMasterBus = this.getMasterBus();
      if (this.liveRecorder.isRecording() && rebuiltMasterBus) {
        this.liveRecorder.rebindWorkletNode(
          newCtx.sampleRate,
          rebuiltMasterBus.getSetRecorderNode()
        );
      }

      this.crossfaderAutomationEpoch = savedCrossfaderEpoch;
      this.crossfaderUserOwned = savedCrossfaderUserOwned;

      // 6. Rebind cached AudioBuffers from WavBufferPool (zero disk re-read) & restore DSP snapshots
      this.pendingGestureResumeDecks.clear();
      for (let i = 0; i < DECK_IDS.length; i++) {
        const id = DECK_IDS[i];
        const backup = deckBackups[id];
        const ch = this.decks[id];
        if (!ch) continue;
        if (backup.buffer) {
          ch.setBuffer(backup.buffer);
          if (backup.key) {
            this.wavPool.assignToDeck(id, backup.key, backup.buffer);
          }
        }
        if (backup.snapshot) {
          ch.restoreRecoverySnapshot(backup.snapshot);
        }
      }

      // 7. Attempt guarded non-blocking resume (never hangs if iOS blocks outside a user gesture!)
      const running = await guardedResumeAudioContext(newCtx, this.resumeTimeoutMs);
      if (this.disposed || this.ctx !== newCtx) return false;

      if (running && newCtx.state === 'running') {
        this.fireSilentIosUnlockKick(newCtx);
        for (let i = 0; i < DECK_IDS.length; i++) {
          const id = DECK_IDS[i];
          const snap = deckBackups[id].snapshot;
          const ch = this.decks[id];
          if (snap && snap.isPlaying && ch && ch.getBuffer()) {
            ch.startPlayback(
              snap.playheadSec,
              snap.playbackRate,
              snap.loopEnabled,
              snap.loopStartSec,
              snap.loopEndSec,
              newCtx.currentTime
            );
          }
        }
        this.disarmOneShotGestureUnlock();
        this.setNeedsAudioGestureUnlock(false);
      } else {
        // iOS WebKit blocked auto-start outside a user gesture: arm safe one-shot touch unlock!
        for (let i = 0; i < DECK_IDS.length; i++) {
          const id = DECK_IDS[i];
          const snap = deckBackups[id].snapshot;
          if (snap && snap.isPlaying && deckBackups[id].buffer) {
            this.pendingGestureResumeDecks.set(id, { deckId: id, snapshot: snap });
          }
        }
        this.armOneShotGestureUnlock();
      }

      this.audioRecoveryCount++;
      this.scheduler.resetClockAnchor();
      this.notifyContextRecoveryListeners('frozen-running-recreated');
      return true;
    })();

    try {
      return await this.recoveryPromise;
    } finally {
      this.recoveryPromise = null;
    }
  }

  private armOneShotGestureUnlock(): void {
    this.setNeedsAudioGestureUnlock(true);
    if (this.gestureUnlockArmed) return;
    const target = typeof window !== 'undefined' ? window : null;
    if (target && typeof target.addEventListener === 'function') {
      const opts: AddEventListenerOptions = { capture: true, passive: true };
      target.addEventListener('pointerdown', this.boundOneShotGestureUnlock, opts);
      target.addEventListener('touchend', this.boundOneShotGestureUnlock, opts);
      target.addEventListener('keydown', this.boundOneShotGestureUnlock, opts);
      this.gestureUnlockArmed = true;
    }
  }

  private disarmOneShotGestureUnlock(): void {
    if (!this.gestureUnlockArmed) return;
    const target = typeof window !== 'undefined' ? window : null;
    if (target && typeof target.removeEventListener === 'function') {
      const opts: EventListenerOptions = { capture: true };
      target.removeEventListener('pointerdown', this.boundOneShotGestureUnlock, opts);
      target.removeEventListener('touchend', this.boundOneShotGestureUnlock, opts);
      target.removeEventListener('keydown', this.boundOneShotGestureUnlock, opts);
    }
    this.gestureUnlockArmed = false;
  }

  private resumePendingRecoveredDecks(): void {
    if (!this.ctx || this.pendingGestureResumeDecks.size === 0) return;
    const now = this.ctx.currentTime;
    for (const pending of this.pendingGestureResumeDecks.values()) {
      const ch = this.decks[pending.deckId];
      const snap = pending.snapshot;
      if (ch && ch.getBuffer() && !ch.getIsPlaying()) {
        ch.startPlayback(
          snap.playheadSec,
          snap.playbackRate,
          snap.loopEnabled,
          snap.loopStartSec,
          snap.loopEndSec,
          now
        );
      }
    }
    this.pendingGestureResumeDecks.clear();
  }

  /**
   * Executes one-shot gesture unlock: removes listeners, calls `ctx.resume()` +
   * 1-sample silent primer buffer, resumes any recovered decks, and clears `needsAudioGestureUnlock`.
   */
  public handleOneShotGestureUnlock(): void {
    this.disarmOneShotGestureUnlock();
    const ctx = this.ctx;
    if (!ctx || this.disposed) {
      this.setNeedsAudioGestureUnlock(false);
      return;
    }

    const completeUnlock = (): void => {
      if (this.disposed || this.ctx !== ctx) return;
      this.fireSilentIosUnlockKick(ctx);
      if (ctx.state === 'running') {
        this.resumePendingRecoveredDecks();
        this.setNeedsAudioGestureUnlock(false);
        this.scheduler.resetClockAnchor();
        this.notifyContextRecoveryListeners('gesture-unlocked');
      } else {
        // Still suspended — re-arm so the next tap unlocks cleanly
        this.armOneShotGestureUnlock();
      }
    };

    try {
      const res = ctx.resume();
      this.fireSilentIosUnlockKick(ctx);
      if (res && typeof res.then === 'function') {
        res.then(completeUnlock).catch(() => {
          if (!this.disposed && this.ctx === ctx && ctx.state !== 'running') {
            this.armOneShotGestureUnlock();
          }
        });
      } else {
        completeUnlock();
      }
    } catch {
      this.fireSilentIosUnlockKick(ctx);
      if (ctx.state === 'running') {
        completeUnlock();
      } else {
        this.armOneShotGestureUnlock();
      }
    }
  }

  /**
   * Plays a 1-sample zero-amplitude buffer directly inside a user gesture stack.
   * Required on iOS Safari / WKWebView to unlock hardware audio output reliably on first tap.
   */
  private fireSilentIosUnlockKick(ctx: AudioContext): void {
    if (this.iosAudioUnlocked && ctx.state === 'running') return;
    try {
      if (!this.iosSilentBuffer) {
        this.iosSilentBuffer = ctx.createBuffer(1, 1, Math.max(22050, ctx.sampleRate || 48000));
      }
      const src = ctx.createBufferSource();
      src.buffer = this.iosSilentBuffer;
      src.connect(ctx.destination);
      src.onended = () => {
        try {
          src.disconnect();
        } catch {
          // ignore
        }
      };
      src.start(0);
      if (ctx.state === 'running') {
        this.iosAudioUnlocked = true;
      }
    } catch {
      // Safe no-op if called outside gesture or context closed
    }
  }

  /**
   * Called from top-level user gesture events (pointerdown/touchstart/touchend/click/keydown)
   * to guarantee instant, glitch-free Web Audio unlock on iOS Safari and mobile Chrome.
   */
  public unlockForMobileGesture(): void {
    if (!this.ctx) {
      // Lazily bootstrap AudioContext synchronously inside the very first gesture
      void this.init().catch(() => {});
      return;
    }
    if (this.needsAudioGestureUnlock || this.pendingGestureResumeDecks.size > 0) {
      this.handleOneShotGestureUnlock();
      return;
    }
    const st = this.ctx.state as string;
    if (st === 'suspended' || st === 'interrupted') {
      try {
        const p = this.ctx.resume();
        if (p && typeof p.then === 'function') {
          p.then(() => {
            if (this.ctx) this.fireSilentIosUnlockKick(this.ctx);
          }).catch(() => {});
        }
      } catch {
        // ignore
      }
    }
    this.fireSilentIosUnlockKick(this.ctx);
  }

  /**
   * Resumes a suspended/interrupted AudioContext (called from UI user-gesture bootstrap on iOS).
   */
  public async resumeIfSuspended(): Promise<void> {
    if (!this.ctx) return;
    const st = this.ctx.state as string;
    if (st === 'suspended' || st === 'interrupted') {
      const running = await guardedResumeAudioContext(this.ctx, this.resumeTimeoutMs);
      if (running && this.ctx && this.ctx.state === 'running') {
        this.fireSilentIosUnlockKick(this.ctx);
        this.resumePendingRecoveredDecks();
        this.setNeedsAudioGestureUnlock(false);
        this.disarmOneShotGestureUnlock();
      }
    }
  }

  /**
   * Proactively evicts unpinned reserve buffers (and detaches idle target deck buffer)
   * right BEFORE decoding a heavy 30–60 MB WAV so peak RAM stays safely below mobile Jetsam limits.
   */
  public prepareMemoryForIncomingWav(targetDeckId: DeckId, targetIsIdle: boolean): WavPoolStats {
    if (targetIsIdle) {
      this.decks[targetDeckId]?.setBuffer(null);
    }
    this.wavPool.prepareForLoad(targetDeckId, targetIsIdle);
    const stats = this.wavPool.getStats();
    this.telemetry.set(TelemetrySlot.WavPoolBufferCount, stats.count);
    this.telemetry.set(TelemetrySlot.WavPoolMegabytes, stats.totalMegabytes);
    return stats;
  }

  /**
   * Creates an AudioBuffer from decoded planar Float32Array channels returned by AnalysisWorker.
   */
  public createAudioBufferFromChannels(
    channels: readonly Float32Array[],
    sampleRate: number
  ): AudioBuffer {
    if (!this.ctx) {
      throw new Error('AudioCore must be initialized before creating AudioBuffer');
    }
    const chCount = Math.max(1, Math.min(2, channels.length));
    const frameCount = channels[0]?.length ?? 0;
    const audioBuf = this.ctx.createBuffer(chCount, Math.max(1, frameCount), sampleRate);
    for (let c = 0; c < chCount; c++) {
      audioBuf.copyToChannel(
        new Float32Array(channels[c].buffer as ArrayBuffer, channels[c].byteOffset, channels[c].length),
        c
      );
    }
    return audioBuf;
  }

  /**
   * Assigns an AudioBuffer to Deck A or B via the LRU WavBufferPool.
   */
  public bindBufferToDeck(deckId: DeckId, signature: string, buffer: AudioBuffer): WavPoolStats {
    this.wavPool.assignToDeck(deckId, signature, buffer);
    this.decks[deckId]?.setBuffer(buffer);
    const stats = this.wavPool.getStats();
    this.telemetry.set(TelemetrySlot.WavPoolBufferCount, stats.count);
    this.telemetry.set(TelemetrySlot.WavPoolMegabytes, stats.totalMegabytes);
    return stats;
  }

  /**
   * Centralized AudioBuffer & AudioNode lifecycle cleanup for a single deck:
   * de-click stops active voices/scratch, clears channel references, unpins & evicts LRU RAM.
   */
  public unloadDeck(deckId: DeckId): WavPoolStats {
    this.decks[deckId]?.unloadBuffer();
    this.wavPool.clearDeck(deckId);
    this.wavPool.evictAllUnpinned();
    const stats = this.wavPool.getStats();
    this.telemetry.set(TelemetrySlot.WavPoolBufferCount, stats.count);
    this.telemetry.set(TelemetrySlot.WavPoolMegabytes, stats.totalMegabytes);
    return stats;
  }

  public beginTransitionAutomation(epoch: number): void {
    this.crossfaderAutomationEpoch = epoch;
    this.crossfaderUserOwned = false;
    this.decks.A?.beginAutomationEpoch(epoch);
    this.decks.B?.beginAutomationEpoch(epoch);
  }

  public clearTransitionAutomation(): void {
    this.crossfaderAutomationEpoch = 0;
    this.crossfaderUserOwned = false;
    this.decks.A?.clearAutomationTakeover();
    this.decks.B?.clearAutomationTakeover();
  }

  public claimCrossfaderUserTakeover(): boolean {
    if (this.crossfaderAutomationEpoch <= 0) return false;
    this.crossfaderUserOwned = true;
    return true;
  }

  public hasCrossfaderUserTakeover(): boolean {
    return this.crossfaderUserOwned;
  }

  public setCrossfader(value01: number, atTime?: number, fromUser = false): void {
    if (fromUser) {
      this.claimCrossfaderUserTakeover();
    }
    this.crossfaderPos = Math.max(0, Math.min(1, value01));
    this.telemetry.set(TelemetrySlot.Crossfader, this.crossfaderPos);
    this.applyCrossfaderGains(atTime);
  }

  public scheduleCrossfaderAutomated(
    value01: number,
    startTime: number,
    endTime: number,
    epoch: number
  ): boolean {
    if (epoch !== this.crossfaderAutomationEpoch || this.crossfaderUserOwned) {
      return false;
    }
    this.crossfaderPos = Math.max(0, Math.min(1, value01));
    this.telemetry.set(TelemetrySlot.Crossfader, this.crossfaderPos);
    const { deckAGain, deckBGain } = crossfaderGains(this.crossfaderPos, this.crossfaderCurve);
    this.decks.A?.scheduleCrossfaderGainRamp(deckAGain, startTime, endTime);
    this.decks.B?.scheduleCrossfaderGainRamp(deckBGain, startTime, endTime);
    return true;
  }

  public setCrossfaderCurve(curve: CrossfaderCurve): void {
    this.crossfaderCurve = curve;
    this.applyCrossfaderGains();
  }

  private applyCrossfaderGains(atTime?: number): void {
    const { deckAGain, deckBGain } = crossfaderGains(this.crossfaderPos, this.crossfaderCurve);
    this.decks.A?.setCrossfaderGain(deckAGain, atTime);
    this.decks.B?.setCrossfaderGain(deckBGain, atTime);
  }

  public setMasterSoundProfile(profile: MasterSoundProfile): void {
    this.masterProfile = profile;
    this.masterBus?.setProfile(profile);
  }

  public setPerformanceFx(
    active: ActiveFxName,
    intensity: number,
    modY: number,
    masterBpm: number
  ): void {
    this.fxRack?.applyPerformanceFx(active, intensity, modY, masterBpm);
  }

  public onRecorderStateChange(listener: RecorderSnapshotListener): () => void {
    return this.liveRecorder.subscribe(listener);
  }

  public setRecorderBitDepth(bitDepth: RecorderBitDepth): boolean {
    return this.liveRecorder.setBitDepth(bitDepth);
  }

  public probeRecoveredRecording(): void {
    this.liveRecorder.probeRecoveredFile();
  }

  public async takePendingRecordingExport(): Promise<{ file: File | Blob; filename: string } | null> {
    return this.liveRecorder.takeExportFile();
  }

  public discardPendingRecording(): void {
    this.liveRecorder.discardPendingFile();
  }

  public startMasterRecording(): boolean {
    const recNode = this.masterBus?.getSetRecorderNode() ?? null;
    if (recNode) {
      return this.liveRecorder.start(this.getSampleRate(), recNode);
    }
    return this.masterBus?.startRecording() ?? false;
  }

  public async stopMasterRecording(): Promise<Blob | null> {
    if (this.liveRecorder.isRecording()) {
      return this.liveRecorder.stop();
    }
    if (!this.masterBus) return null;
    const { interleaved, frames } = await this.masterBus.stopRecording();
    if (frames <= 0) return null;
    return encodeInterleavedInt16ToWavBlob(interleaved, frames, this.getSampleRate());
  }

  /**
   * Samples per-deck & master bus meters and publishes them to the zero-alloc TelemetryBuffer.
   * Returns a single reused CoreMeteringSnapshot struct (ZERO heap allocations per tick).
   * Called strictly on the LookaheadScheduler clock (zero rAF dependency).
   */
  public updateMeteringTelemetry(
    win: LookaheadWindow,
    stemsA: DeckStemsState,
    stemsB: DeckStemsState,
    anyDeckPlaying: boolean
  ): CoreMeteringSnapshot {
    const dt = win.audioDt > 0 ? win.audioDt : 0.022;
    this.telemetry.set(TelemetrySlot.AudioContextTime, win.audioNow);
    this.telemetry.set(TelemetrySlot.AudioContextRunning, win.isRunning ? 1 : 0);
    this.telemetry.set(TelemetrySlot.SchedulerDriftMs, win.driftMs);

    const deckA = this.decks.A ? this.decks.A.sampleMetering(stemsA) : null;
    const deckB = this.decks.B ? this.decks.B.sampleMetering(stemsB) : null;
    const anyAudioActive =
      anyDeckPlaying ||
      Boolean(this.decks.A?.isScratchAudible()) ||
      Boolean(this.decks.B?.isScratchAudible());

    let master: MasterMeteringTelemetry | null = null;
    if (this.masterBus) {
      master = this.masterBus.readMetering(anyAudioActive);
      if (anyAudioActive) {
        if (master.clip || master.peakL > 0.94 || master.peakR > 0.94) {
          this.clipHoldSec = 1.2;
        }
        const vuL = Math.max(0, Math.min(1, (20 * Math.log10(Math.max(master.peakL, 0.001)) + 42) / 42));
        const vuR = Math.max(0, Math.min(1, (20 * Math.log10(Math.max(master.peakR, 0.001)) + 42) / 42));
        this.masterVuL = vuL > this.masterVuL ? vuL : this.masterVuL * 0.78 + vuL * 0.22;
        this.masterVuR = vuR > this.masterVuR ? vuR : this.masterVuR * 0.78 + vuR * 0.22;
        this.masterPeakHoldL = Math.max(this.masterVuL, this.masterPeakHoldL - dt * 0.35);
        this.masterPeakHoldR = Math.max(this.masterVuR, this.masterPeakHoldR - dt * 0.35);
        this.masterCompGrSmooth = this.masterCompGrSmooth * 0.72 + master.compGrDb * 0.28;
        this.masterLimGrSmooth = this.masterLimGrSmooth * 0.72 + master.limGrDb * 0.28;
      } else {
        this.masterVuL = this.masterVuL > 0.005 ? this.masterVuL * 0.84 : 0;
        this.masterVuR = this.masterVuR > 0.005 ? this.masterVuR * 0.84 : 0;
        this.masterPeakHoldL = Math.max(0, this.masterPeakHoldL - dt * 0.65);
        this.masterPeakHoldR = Math.max(0, this.masterPeakHoldR - dt * 0.65);
        this.masterCompGrSmooth = Math.abs(this.masterCompGrSmooth) > 0.04 ? this.masterCompGrSmooth * 0.8 : 0;
        this.masterLimGrSmooth = Math.abs(this.masterLimGrSmooth) > 0.04 ? this.masterLimGrSmooth * 0.8 : 0;
      }
    }

    if (this.clipHoldSec > 0) {
      this.clipHoldSec = Math.max(0, this.clipHoldSec - dt);
    }
    const masterClip = this.clipHoldSec > 0;

    this.telemetry.set(TelemetrySlot.MasterVuLeft, this.masterVuL);
    this.telemetry.set(TelemetrySlot.MasterVuRight, this.masterVuR);
    this.telemetry.set(TelemetrySlot.MasterPeakHoldLeft, this.masterPeakHoldL);
    this.telemetry.set(TelemetrySlot.MasterPeakHoldRight, this.masterPeakHoldR);
    this.telemetry.set(TelemetrySlot.MasterCompGrDb, this.masterCompGrSmooth);
    this.telemetry.set(TelemetrySlot.MasterLimiterGrDb, this.masterLimGrSmooth);
    this.telemetry.set(TelemetrySlot.MasterClipFlag, masterClip ? 1 : 0);
    this.telemetry.set(TelemetrySlot.MasterTruePeakDbfs, master?.truePeakDbfs ?? -60);

    const out = this.meteringScratch;
    out.deckA = deckA;
    out.deckB = deckB;
    out.master = master;
    out.masterVuL = this.masterVuL;
    out.masterVuR = this.masterVuR;
    out.masterPeakHoldL = this.masterPeakHoldL;
    out.masterPeakHoldR = this.masterPeakHoldR;
    out.masterCompGrDb = this.masterCompGrSmooth;
    out.masterClip = masterClip;
    return out;
  }

  public dispose(): void {
    this.disposed = true;
    this.clearWatchdogFreezeTimer();
    this.disarmOneShotGestureUnlock();
    this.pendingGestureResumeDecks.clear();

    if (
      this.boundVisibilityHandler &&
      typeof document !== 'undefined' &&
      typeof document.removeEventListener === 'function'
    ) {
      document.removeEventListener('visibilitychange', this.boundVisibilityHandler);
    }

    this.scheduler.dispose();
    this.liveRecorder.dispose();
    this.decks.A?.dispose();
    this.decks.B?.dispose();
    this.decks.A = null;
    this.decks.B = null;
    this.fxRack?.dispose();
    this.fxRack = null;
    this.masterBus?.dispose();
    this.masterBus = null;
    this.iosSilentBuffer = null;
    this.iosAudioUnlocked = false;
    this.contextRecoveryListeners.clear();
    this.gestureUnlockStateListeners.clear();
    this.setNeedsAudioGestureUnlock(false);
    this.wavPool.dispose();

    if (this.ctx) {
      this.ctx.onstatechange = null;
      if (singletonOwnerCore === this) {
        if (this.ctx.state !== 'closed') {
          void this.ctx.close().catch(() => {});
        }
        if (singletonAudioContext === this.ctx) {
          singletonAudioContext = null;
        }
        singletonOwnerCore = null;
      }
    }
    this.ctx = null;
    this.lastKnownCtxState = 'closed';
  }
}
