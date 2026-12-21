/**
 * ARTSS DJ CREATOR — Singleton AudioContextHost (Step 3 of 15)
 *
 * Layer 1 (Audio & Logic Core) — strictly 0 imports from `src/ui/`, `src/platform/`, or `@capacitor/*`.
 *
 * Guarantees production iOS Safari / WKWebView audio reliability:
 * - Strict Singleton AudioContext (enforces iOS Safari 4-context hard limit: strictly 1 context).
 * - Silent Switch bypass via `navigator.audioSession.type = 'playback'` (iOS 16.4+, safe no-op elsewhere).
 * - Software heal for WebKit Bug #323104 (`'ambient'` -> `setTimeout(0)` -> `'playback'` + 1-sample kick).
 * - Synchronous `ctx.resume()` strictly inside user gesture call stack (zero `await` before `resume()`).
 * - Race-free `inFlightUnlock` clearing (eliminates stuck `finally` promise bug after running -> suspended).
 * - Clean distinction between explicit `suspendByApp()` and OS `'interrupted'` -> 200 ms auto-resume.
 * - `onClockActiveChange` bus immediately pauses background schedulers/fades whenever `state !== 'running'`.
 */

import type { AudioEngineState } from '../contracts';

export type HostTimerId = ReturnType<typeof setTimeout> | number;

export type NavigatorAudioSessionType =
  | 'auto'
  | 'playback'
  | 'transient'
  | 'transient-solo'
  | 'ambient'
  | 'play-and-record';

export type NavigatorAudioSessionState = 'inactive' | 'active' | 'interrupted';

export interface NavigatorAudioSessionLike {
  type: NavigatorAudioSessionType;
  readonly state?: NavigatorAudioSessionState;
  addEventListener?(type: 'statechange', listener: () => void): void;
  removeEventListener?(type: 'statechange', listener: () => void): void;
}

export interface AudioBufferSourceNodeLike {
  buffer: unknown;
  onended: (() => void) | null;
  connect(destination: unknown): void;
  disconnect(): void;
  start(when?: number): void;
}

export interface AudioContextLike {
  readonly state: AudioContextState | 'interrupted';
  readonly sampleRate: number;
  readonly currentTime: number;
  readonly baseLatency?: number;
  readonly outputLatency?: number;
  readonly destination: unknown;
  onstatechange: (() => void) | null;
  resume(): Promise<void>;
  suspend(): Promise<void>;
  close(): Promise<void>;
  createBuffer(numberOfChannels: number, length: number, sampleRate: number): unknown;
  createBufferSource(): AudioBufferSourceNodeLike;
}

export interface AudioContextHostEnvironment {
  readonly createAudioContext: () => AudioContextLike;
  readonly getAudioSession?: () => NavigatorAudioSessionLike | null;
  readonly setTimeout: (cb: () => void, ms: number) => HostTimerId;
  readonly clearTimeout: (id: HostTimerId) => void;
  readonly nowMs?: () => number;
  readonly isDocumentHidden?: () => boolean;
  readonly onVisibilityChange?: (cb: (isHidden: boolean) => void) => () => void;
  readonly onAppStateChange?: (cb: (isActive: boolean) => void) => () => void;
  readonly onUserGesture?: (cb: () => void) => () => void;
}

export interface AudioContextHostOptions {
  readonly environment?: AudioContextHostEnvironment;
  readonly interruptedAutoResumeDelayMs?: number;
  readonly healDebounceMs?: number;
  readonly allowBackgroundPlayback?: boolean;
  readonly autoPauseOnHidden?: boolean;
}

export interface AudioContextDiagnosticsSnapshot {
  readonly state: AudioEngineState;
  readonly sampleRate: number;
  readonly baseLatencySec: number;
  readonly outputLatencySec: number;
  readonly audioSessionType: NavigatorAudioSessionType | 'unsupported';
  readonly audioSessionState: NavigatorAudioSessionState | 'unsupported';
  readonly healCount: number;
  readonly lastHealAtMs: number;
  readonly isAppSuspended: boolean;
  readonly isClockActive: boolean;
}

export type AudioStateChangeListener = (
  state: AudioEngineState,
  prevState: AudioEngineState
) => void;

export type ClockActiveChangeListener = (isRunning: boolean) => void;

const DEFAULT_INTERRUPTED_AUTO_RESUME_MS = 200;
const DEFAULT_HEAL_DEBOUNCE_MS = 250;

interface RuntimeCapacitorAppListenerHandle {
  remove: () => Promise<void> | void;
}

interface RuntimeCapacitorGlobalLike {
  Capacitor?: {
    Plugins?: {
      App?: {
        addListener?: (
          eventName: 'appStateChange',
          cb: (state: { readonly isActive?: boolean }) => void
        ) => Promise<RuntimeCapacitorAppListenerHandle> | RuntimeCapacitorAppListenerHandle;
      };
    };
  };
}

function subscribeRuntimeAppStateIfAvailable(cb: (isActive: boolean) => void): () => void {
  if (typeof window === 'undefined') return () => {};
  const capGlobal = window as unknown as RuntimeCapacitorGlobalLike;
  const appPlugin = capGlobal.Capacitor?.Plugins?.App;
  if (!appPlugin || typeof appPlugin.addListener !== 'function') {
    return () => {};
  }

  let disposed = false;
  let handle: RuntimeCapacitorAppListenerHandle | null = null;

  const removeSafely = (target: RuntimeCapacitorAppListenerHandle | null): void => {
    if (!target || typeof target.remove !== 'function') return;
    try {
      const res = target.remove();
      if (res && typeof (res as Promise<void>).catch === 'function') {
        void (res as Promise<void>).catch(() => {});
      }
    } catch {
      // ignore cleanup failures
    }
  };

  try {
    const reg = appPlugin.addListener('appStateChange', (state) => {
      if (!disposed) cb(Boolean(state?.isActive));
    });
    if (typeof (reg as Promise<RuntimeCapacitorAppListenerHandle>).then === 'function') {
      (reg as Promise<RuntimeCapacitorAppListenerHandle>)
        .then((resolved) => {
          if (disposed) {
            removeSafely(resolved);
            return;
          }
          handle = resolved;
        })
        .catch(() => {});
    } else {
      handle = reg as RuntimeCapacitorAppListenerHandle;
    }
  } catch {
    return () => {};
  }

  return () => {
    if (disposed) return;
    disposed = true;
    const h = handle;
    handle = null;
    removeSafely(h);
  };
}

function createDefaultBrowserEnvironment(): AudioContextHostEnvironment {
  return {
    createAudioContext(): AudioContextLike {
      const g = globalThis as unknown as {
        AudioContext?: new (options?: AudioContextOptions) => AudioContext;
        webkitAudioContext?: new (options?: AudioContextOptions) => AudioContext;
      };
      const Ctor = g.AudioContext ?? g.webkitAudioContext;
      if (!Ctor) {
        throw new Error('Web Audio API AudioContext is unavailable in this environment');
      }
      // Omit sampleRate so iOS / macOS opens at native hardware rate (48 kHz) with zero resampling
      return new Ctor({ latencyHint: 'interactive' }) as unknown as AudioContextLike;
    },

    getAudioSession(): NavigatorAudioSessionLike | null {
      if (typeof navigator === 'undefined') return null;
      const nav = navigator as unknown as { audioSession?: NavigatorAudioSessionLike };
      return nav.audioSession ?? null;
    },

    setTimeout(cb: () => void, ms: number): HostTimerId {
      return globalThis.setTimeout(cb, ms);
    },

    clearTimeout(id: HostTimerId): void {
      globalThis.clearTimeout(id as ReturnType<typeof setTimeout>);
    },

    nowMs(): number {
      return Date.now();
    },

    isDocumentHidden(): boolean {
      if (typeof document === 'undefined') return false;
      return Boolean(document.hidden || document.visibilityState === 'hidden');
    },

    onVisibilityChange(cb: (isHidden: boolean) => void): () => void {
      if (typeof document === 'undefined' || typeof document.addEventListener !== 'function') {
        return () => {};
      }
      const handler = (): void => {
        cb(Boolean(document.hidden || document.visibilityState === 'hidden'));
      };
      document.addEventListener('visibilitychange', handler);
      return () => {
        document.removeEventListener('visibilitychange', handler);
      };
    },

    onAppStateChange(cb: (isActive: boolean) => void): () => void {
      return subscribeRuntimeAppStateIfAvailable(cb);
    },

    onUserGesture(cb: () => void): () => void {
      if (typeof window === 'undefined' || typeof window.addEventListener !== 'function') {
        return () => {};
      }
      const opts: AddEventListenerOptions = { capture: true, passive: true };
      const removeOpts: EventListenerOptions = { capture: true };
      window.addEventListener('pointerdown', cb, opts);
      window.addEventListener('touchend', cb, opts);
      return () => {
        window.removeEventListener('pointerdown', cb, removeOpts);
        window.removeEventListener('touchend', cb, removeOpts);
      };
    },
  };
}

function mapRawContextState(raw: string): AudioEngineState {
  if (raw === 'running') return 'running';
  if (raw === 'suspended') return 'suspended';
  if (raw === 'interrupted') return 'interrupted';
  if (raw === 'closed') return 'closed';
  return 'idle';
}

export class AudioContextHost {
  private static instance: AudioContextHost | null = null;

  private readonly env: AudioContextHostEnvironment;
  private readonly interruptedAutoResumeDelayMs: number;
  private readonly healDebounceMs: number;
  private readonly allowBackgroundPlayback: boolean;
  private readonly autoPauseOnHidden: boolean;

  private readonly stateListeners = new Set<AudioStateChangeListener>();
  private readonly clockActiveListeners = new Set<ClockActiveChangeListener>();
  private readonly pendingTimers = new Set<HostTimerId>();

  private ctx: AudioContextLike | null = null;
  private state: AudioEngineState = 'idle';
  private inFlightUnlock: Promise<boolean> | null = null;
  private inFlightHeal: Promise<boolean> | null = null;
  private interruptedAutoResumeTimer: HostTimerId | null = null;

  private appSuspended = false;
  private wasInterrupted = false;
  private healCount = 0;
  private lastHealAtMs = 0;
  private disposed = false;

  private listenersAttached = false;
  private unsubVisibility: (() => void) | null = null;
  private unsubAppState: (() => void) | null = null;
  private unsubUserGesture: (() => void) | null = null;
  private boundAudioSessionStateChange: (() => void) | null = null;
  private attachedAudioSession: NavigatorAudioSessionLike | null = null;

  constructor(options?: AudioContextHostOptions) {
    this.env = options?.environment ?? createDefaultBrowserEnvironment();
    this.interruptedAutoResumeDelayMs = Math.max(
      0,
      options?.interruptedAutoResumeDelayMs ?? DEFAULT_INTERRUPTED_AUTO_RESUME_MS
    );
    this.healDebounceMs = Math.max(0, options?.healDebounceMs ?? DEFAULT_HEAL_DEBOUNCE_MS);
    this.allowBackgroundPlayback = Boolean(options?.allowBackgroundPlayback);
    this.autoPauseOnHidden = options?.autoPauseOnHidden ?? true;
    this.attachEnvironmentListeners();
  }

  public static getInstance(options?: AudioContextHostOptions): AudioContextHost {
    if (!AudioContextHost.instance || AudioContextHost.instance.disposed) {
      AudioContextHost.instance = new AudioContextHost(options);
    }
    return AudioContextHost.instance;
  }

  public static resetInstanceForTesting(): void {
    if (AudioContextHost.instance) {
      AudioContextHost.instance.dispose();
      AudioContextHost.instance = null;
    }
  }

  private nowMs(): number {
    return this.env.nowMs ? this.env.nowMs() : Date.now();
  }

  private isDocumentHidden(): boolean {
    return this.env.isDocumentHidden ? this.env.isDocumentHidden() : false;
  }

  private getAudioSession(): NavigatorAudioSessionLike | null {
    if (!this.env.getAudioSession) return null;
    try {
      return this.env.getAudioSession();
    } catch {
      return null;
    }
  }

  private setState(next: AudioEngineState): void {
    const prev = this.state;
    if (prev === next) return;
    this.state = next;

    for (const listener of this.stateListeners) {
      try {
        listener(next, prev);
      } catch {
        // Never allow subscriber errors to break audio state machine
      }
    }

    const prevClock = prev === 'running';
    const nextClock = next === 'running';
    if (prevClock !== nextClock) {
      for (const listener of this.clockActiveListeners) {
        try {
          listener(nextClock);
        } catch {
          // Never allow subscriber errors to break clock active bus
        }
      }
    }
  }

  public getState(): AudioEngineState {
    return this.state;
  }

  public isClockActive(): boolean {
    return this.state === 'running';
  }

  public isAppSuspended(): boolean {
    return this.appSuspended;
  }

  public getHealCount(): number {
    return this.healCount;
  }

  public getContext(): AudioContextLike | null {
    return this.ctx && this.ctx.state !== 'closed' ? this.ctx : null;
  }

  public onStateChange(cb: AudioStateChangeListener): () => void {
    this.stateListeners.add(cb);
    return () => {
      this.stateListeners.delete(cb);
    };
  }

  public onClockActiveChange(cb: ClockActiveChangeListener): () => void {
    this.clockActiveListeners.add(cb);
    return () => {
      this.clockActiveListeners.delete(cb);
    };
  }

  private attachEnvironmentListeners(): void {
    if (this.listenersAttached || this.disposed) return;
    this.listenersAttached = true;

    if (this.env.onVisibilityChange) {
      this.unsubVisibility = this.env.onVisibilityChange((isHidden) => {
        this.handleVisibilityChange(isHidden);
      });
    }

    if (this.env.onAppStateChange) {
      this.unsubAppState = this.env.onAppStateChange((isActive) => {
        this.handleAppStateChange(isActive);
      });
    }

    if (this.env.onUserGesture) {
      this.unsubUserGesture = this.env.onUserGesture(() => {
        this.handleUserGestureEvent();
      });
    }

    this.attachAudioSessionListener();
  }

  private attachAudioSessionListener(): void {
    const session = this.getAudioSession();
    if (!session || this.attachedAudioSession === session) return;
    if (typeof session.addEventListener !== 'function') return;

    this.boundAudioSessionStateChange = () => {
      this.handleAudioSessionStateChange();
    };
    try {
      session.addEventListener('statechange', this.boundAudioSessionStateChange);
      this.attachedAudioSession = session;
    } catch {
      this.boundAudioSessionStateChange = null;
      this.attachedAudioSession = null;
    }
  }

  private configurePlaybackAudioSession(): void {
    const session = this.getAudioSession();
    if (!session) return;
    try {
      if (session.type !== 'playback') {
        session.type = 'playback';
      }
    } catch {
      // Safe no-op on browsers or restricted contexts where audioSession.type is readonly
    }
  }

  private clearInterruptedAutoResumeTimer(): void {
    if (this.interruptedAutoResumeTimer !== null) {
      this.env.clearTimeout(this.interruptedAutoResumeTimer);
      this.pendingTimers.delete(this.interruptedAutoResumeTimer);
      this.interruptedAutoResumeTimer = null;
    }
  }

  private scheduleInterruptedAutoResume(): void {
    if (this.disposed || this.appSuspended) return;
    this.clearInterruptedAutoResumeTimer();

    const timerId = this.env.setTimeout(() => {
      this.pendingTimers.delete(timerId);
      if (this.interruptedAutoResumeTimer === timerId) {
        this.interruptedAutoResumeTimer = null;
      }
      if (this.disposed || this.appSuspended) return;
      const ctx = this.ctx;
      if (!ctx || ctx.state === 'closed') return;
      if (ctx.state === 'suspended' || ctx.state === 'interrupted') {
        this.configurePlaybackAudioSession();
        void this.unlock().catch(() => {});
      }
    }, this.interruptedAutoResumeDelayMs);

    this.interruptedAutoResumeTimer = timerId;
    this.pendingTimers.add(timerId);
  }

  /**
   * Returns the single shared `AudioContext`, creating it lazily once.
   * Never creates a second live context (guards Safari iOS 4-context hard cap).
   */
  public ensureContext(): AudioContextLike {
    if (this.disposed) {
      throw new Error('AudioContextHost has been disposed');
    }
    if (this.ctx && this.ctx.state !== 'closed') {
      return this.ctx;
    }

    this.configurePlaybackAudioSession();
    this.attachAudioSessionListener();

    let created: AudioContextLike;
    try {
      created = this.env.createAudioContext();
    } catch (err) {
      this.setState('error');
      throw err;
    }

    this.ctx = created;
    created.onstatechange = () => {
      this.handleContextStateChange();
    };

    const initialState = mapRawContextState(created.state);
    this.setState(initialState);

    // Prevent hidden-tab auto-play drift unless background audio playback is explicitly enabled
    if (
      this.autoPauseOnHidden &&
      !this.allowBackgroundPlayback &&
      this.isDocumentHidden() &&
      created.state === 'running'
    ) {
      void Promise.resolve(created.suspend())
        .then(() => {
          if (!this.disposed && this.ctx === created) {
            this.syncStateFromContext(created);
          }
        })
        .catch(() => {});
    }

    return created;
  }

  private syncStateFromContext(ctx: AudioContextLike): void {
    const mapped = mapRawContextState(ctx.state);
    if (mapped === 'running') {
      this.wasInterrupted = false;
      this.clearInterruptedAutoResumeTimer();
    }
    this.setState(mapped);
  }

  private handleContextStateChange(): void {
    if (this.disposed || !this.ctx) return;
    const rawState = this.ctx.state;

    if (rawState === 'interrupted') {
      this.wasInterrupted = true;
      this.clearInterruptedAutoResumeTimer();
      this.setState('interrupted');
      return;
    }

    if (rawState === 'suspended') {
      this.setState('suspended');
      if (this.wasInterrupted && !this.appSuspended) {
        this.scheduleInterruptedAutoResume();
      }
      return;
    }

    if (rawState === 'running') {
      this.wasInterrupted = false;
      this.clearInterruptedAutoResumeTimer();
      this.setState('running');
      return;
    }

    if (rawState === 'closed') {
      this.wasInterrupted = false;
      this.clearInterruptedAutoResumeTimer();
      this.setState('closed');
    }
  }

  private handleAudioSessionStateChange(): void {
    if (this.disposed) return;
    const session = this.getAudioSession();
    if (!session) return;

    if (session.state === 'interrupted') {
      this.wasInterrupted = true;
      this.clearInterruptedAutoResumeTimer();
      this.setState('interrupted');
      return;
    }

    if (
      (session.state === 'active' || session.state === 'inactive') &&
      this.wasInterrupted &&
      !this.appSuspended &&
      this.ctx &&
      this.ctx.state !== 'closed'
    ) {
      this.scheduleInterruptedAutoResume();
    }
  }

  private handleVisibilityChange(isHidden: boolean): void {
    if (this.disposed) return;
    if (isHidden) {
      if (
        this.autoPauseOnHidden &&
        !this.allowBackgroundPlayback &&
        this.ctx &&
        this.ctx.state === 'running'
      ) {
        void Promise.resolve(this.ctx.suspend())
          .then(() => {
            if (!this.disposed && this.ctx) {
              this.syncStateFromContext(this.ctx);
            }
          })
          .catch(() => {});
      }
      return;
    }

    // Returned to visible: strictly respect explicit app pause (`suspendByApp`)
    if (this.appSuspended || !this.ctx || this.ctx.state === 'closed') {
      return;
    }

    void this.healIosAudioSession();
  }

  private handleAppStateChange(isActive: boolean): void {
    if (this.disposed) return;
    if (!isActive) return;

    // App returned to foreground: strictly respect explicit app pause (`suspendByApp`)
    if (this.appSuspended || !this.ctx || this.ctx.state === 'closed') {
      return;
    }

    void this.healIosAudioSession();
  }

  private handleUserGestureEvent(): void {
    if (this.disposed || this.appSuspended) return;
    if (!this.ctx || this.ctx.state === 'closed' || this.ctx.state === 'running') return;
    // CRITICAL iOS Safari rule: call resume() synchronously in the gesture call stack!
    void this.unlockFromUserGestureSync();
  }

  private fireSilentOneSampleKick(ctx: AudioContextLike): void {
    if (ctx.state === 'closed') return;
    try {
      const sampleRate = Number.isFinite(ctx.sampleRate) && ctx.sampleRate > 0 ? ctx.sampleRate : 48_000;
      const buf = ctx.createBuffer(1, 1, sampleRate);
      const src = ctx.createBufferSource();
      src.buffer = buf;
      src.connect(ctx.destination);
      src.onended = () => {
        try {
          src.disconnect();
        } catch {
          // ignore disconnect errors
        }
      };
      src.start(0);
    } catch {
      // Safe no-op if hardware output cannot accept buffer source right now
    }
  }

  /**
   * Unlocks/resumes the singleton `AudioContext` strictly synchronously inside a user gesture
   * call stack (NO `await` prior to `ctx.resume()`!).
   *
   * Clears `inFlightUnlock` only for the matching promise instance so a previously running
   * context that later suspends ALWAYS executes a fresh `ctx.resume()`.
   */
  public unlockFromUserGestureSync(): Promise<boolean> {
    if (this.disposed) {
      return Promise.resolve(false);
    }

    this.configurePlaybackAudioSession();
    const ctx = this.ensureContext();
    if (ctx.state === 'closed') {
      this.setState('closed');
      return Promise.resolve(false);
    }

    if (ctx.state === 'running') {
      this.wasInterrupted = false;
      this.setState('running');
      this.fireSilentOneSampleKick(ctx);
      return Promise.resolve(true);
    }

    if (this.inFlightUnlock) {
      return this.inFlightUnlock;
    }

    // Synchronous invocation of ctx.resume() before any microtask/await boundary
    let rawResumePromise: Promise<void>;
    try {
      rawResumePromise = ctx.resume();
    } catch {
      return Promise.resolve(false);
    }

    const runPromise: Promise<boolean> = Promise.resolve(rawResumePromise)
      .then(() => {
        if (this.disposed || this.ctx !== ctx) return false;
        this.syncStateFromContext(ctx);
        if (ctx.state === 'running') {
          this.fireSilentOneSampleKick(ctx);
          return true;
        }
        return false;
      })
      .catch(() => {
        if (!this.disposed && this.ctx === ctx) {
          this.syncStateFromContext(ctx);
        }
        return false;
      });

    this.inFlightUnlock = runPromise;
    void runPromise.finally(() => {
      if (this.inFlightUnlock === runPromise) {
        this.inFlightUnlock = null;
      }
    });

    return runPromise;
  }

  /**
   * Public unlock entry point preserving synchronous `ctx.resume()` invocation on the caller's stack.
   */
  public unlock(): Promise<boolean> {
    return this.unlockFromUserGestureSync();
  }

  /**
   * Software workaround for WebKit Bug #323104 (iOS 18+ GPU process restart desyncing
   * `RemoteAudioSessionProxy` to `.ambient` while WebProcess `m_category` cache stays `'playback'`):
   * Forces `'ambient'` -> macrotask `setTimeout(..., 0)` -> `'playback'` (2 IPC `SetCategory` calls),
   * then resumes context and fires a 1-sample silent kick if not explicitly suspended by app.
   */
  public healIosAudioSession(options?: { readonly force?: boolean }): Promise<boolean> {
    if (this.disposed) {
      return Promise.resolve(false);
    }

    const force = Boolean(options?.force);
    const now = this.nowMs();
    if (!force && this.lastHealAtMs > 0 && now - this.lastHealAtMs < this.healDebounceMs) {
      return Promise.resolve(false);
    }

    if (this.inFlightHeal && !force) {
      return this.inFlightHeal;
    }

    this.lastHealAtMs = now;

    const healPromise = (async (): Promise<boolean> => {
      const session = this.getAudioSession();
      if (session) {
        try {
          session.type = 'ambient';
        } catch {
          // ignore readonly audioSession errors
        }

        await new Promise<void>((resolve) => {
          const timerId = this.env.setTimeout(() => {
            this.pendingTimers.delete(timerId);
            resolve();
          }, 0);
          this.pendingTimers.add(timerId);
        });

        if (this.disposed) return false;

        try {
          session.type = 'playback';
        } catch {
          // ignore readonly audioSession errors
        }
      }

      if (this.disposed) return false;

      this.healCount += 1;
      this.lastHealAtMs = this.nowMs();

      const ctx = this.ctx;
      if (!this.appSuspended && ctx && ctx.state !== 'closed') {
        await this.unlock();
        if (!this.disposed && this.ctx === ctx && ctx.state === 'running') {
          this.fireSilentOneSampleKick(ctx);
        }
      }

      return true;
    })();

    this.inFlightHeal = healPromise;
    void healPromise.finally(() => {
      if (this.inFlightHeal === healPromise) {
        this.inFlightHeal = null;
      }
    });

    return healPromise;
  }

  /**
   * Explicitly suspends audio playback by application intent.
   * Subsequent `visibilitychange` / `appStateChange` events NEVER auto-resume until `resumeByApp()`.
   */
  public async suspendByApp(): Promise<void> {
    if (this.disposed) return;
    this.appSuspended = true;
    this.clearInterruptedAutoResumeTimer();

    const ctx = this.ctx;
    if (!ctx || ctx.state === 'closed') return;

    try {
      await ctx.suspend();
    } catch {
      // Ignore suspend failures on already-suspended contexts
    }

    if (!this.disposed && this.ctx === ctx) {
      this.syncStateFromContext(ctx);
    }
  }

  /**
   * Releases explicit app pause, restores `'playback'` audio session, and unlocks audio.
   */
  public resumeByApp(): Promise<boolean> {
    if (this.disposed) return Promise.resolve(false);
    this.appSuspended = false;
    this.configurePlaybackAudioSession();
    return this.unlock();
  }

  public getDiagnosticsSnapshot(): AudioContextDiagnosticsSnapshot {
    const ctx = this.ctx;
    const session = this.getAudioSession();
    return {
      state: this.state,
      sampleRate: ctx && Number.isFinite(ctx.sampleRate) ? ctx.sampleRate : 0,
      baseLatencySec: ctx && typeof ctx.baseLatency === 'number' && Number.isFinite(ctx.baseLatency)
        ? ctx.baseLatency
        : 0,
      outputLatencySec:
        ctx && typeof ctx.outputLatency === 'number' && Number.isFinite(ctx.outputLatency)
          ? ctx.outputLatency
          : 0,
      audioSessionType: session ? session.type : 'unsupported',
      audioSessionState: session && session.state ? session.state : 'unsupported',
      healCount: this.healCount,
      lastHealAtMs: this.lastHealAtMs,
      isAppSuspended: this.appSuspended,
      isClockActive: this.isClockActive(),
    };
  }

  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;

    this.clearInterruptedAutoResumeTimer();
    for (const timerId of this.pendingTimers) {
      this.env.clearTimeout(timerId);
    }
    this.pendingTimers.clear();

    if (this.unsubVisibility) {
      this.unsubVisibility();
      this.unsubVisibility = null;
    }
    if (this.unsubAppState) {
      this.unsubAppState();
      this.unsubAppState = null;
    }
    if (this.unsubUserGesture) {
      this.unsubUserGesture();
      this.unsubUserGesture = null;
    }

    if (
      this.attachedAudioSession &&
      this.boundAudioSessionStateChange &&
      typeof this.attachedAudioSession.removeEventListener === 'function'
    ) {
      try {
        this.attachedAudioSession.removeEventListener('statechange', this.boundAudioSessionStateChange);
      } catch {
        // ignore listener removal failures
      }
    }
    this.attachedAudioSession = null;
    this.boundAudioSessionStateChange = null;

    if (this.ctx) {
      this.ctx.onstatechange = null;
      if (this.ctx.state !== 'closed') {
        try {
          void Promise.resolve(this.ctx.close()).catch(() => {});
        } catch {
          // ignore close failures
        }
      }
      this.ctx = null;
    }

    this.inFlightUnlock = null;
    this.inFlightHeal = null;
    this.setState('closed');
    this.stateListeners.clear();
    this.clockActiveListeners.clear();
  }
}
