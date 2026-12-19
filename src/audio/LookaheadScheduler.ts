/**
 * ARTSS DJ CREATOR — AudioContext.currentTime Lookahead Scheduler (Step 10 Hardened)
 *
 * Strictly zero DOM / zero rAF / zero setInterval for musical timing.
 *
 * Step 10 Clock Arbitration & iOS Background Survival:
 * - Primary metronome: AudioWorklet Quantum Heartbeat (`masterDsp.worklet.ts`,
 *   8 quanta = 21.33 ms @ 48 kHz / 7 quanta = 20.32 ms @ 44.1 kHz) — exempt from
 *   iOS WebKit's 1 Hz background timer throttling!
 * - Automatic fallback metronome: dedicated `schedulerClock.worker.ts` (22 ms) when
 *   AudioWorklet is unavailable or AudioContext is suspended/recovering, with `setTimeout`
 *   as final fallback.
 * - Strictly single active tick source at all times (zero double-ticks during handoff).
 * - Dynamic background lookahead horizon: automatically expands from 115 ms (foreground)
 *   to 480 ms when `document.hidden === true`, returning to 115 ms on visible.
 * - Background Catch-Up Storm Guard: if a > 0.5 s audio clock leap occurs, stale overdue
 *   one-shot events (> 0.35 s old) are dropped/coalesced so queued events never burst.
 */

import { computeHeartbeatIntervalMs } from './dsp/workletHeartbeat';

export type SchedulerClockSource = 'worklet' | 'worker' | 'timer';

export interface LookaheadWindow {
  /** Exact AudioContext.currentTime at wake */
  audioNow: number;
  /** End of current lookahead horizon (audioNow + activeLookaheadSec) */
  horizonEnd: number;
  /** Elapsed audio seconds since previous scheduler pass (clamped <= 0.25s) */
  audioDt: number;
  /** True when AudioContext.state === 'running' */
  isRunning: boolean;
  /** Heartbeat jitter in milliseconds */
  driftMs: number;
  /** True on the first pass directly after a > 0.5s background pause / iOS resume */
  catchUpResumed: boolean;
}

export interface ScheduledAudioEvent {
  readonly id: number;
  readonly audioTime: number;
  readonly tag: string;
  readonly execute: (exactAudioTime: number) => void;
}

export interface SchedulerStats {
  readonly ewmaJitterMs: number;
  readonly maxJitterMs: number;
  readonly pendingEvents: number;
  readonly catchUpGuardsTriggered: number;
  readonly droppedStaleEvents: number;
  readonly isStarted: boolean;
  readonly clockSource: SchedulerClockSource;
  readonly heartbeatIntervalMs: number;
  readonly lookaheadHorizonMs: number;
}

export interface LookaheadSchedulerOptions {
  /** Optional wall-clock ms provider (defaults to performance.now) for deterministic tests */
  nowMs?: () => number;
  /** Disable spawning real Web Workers in headless unit tests */
  disableWebWorker?: boolean;
}

export type LookaheadListener = (win: LookaheadWindow) => void;

export const SCHEDULER_TICK_MS = 22; // 20–25 ms fallback spec
export const SCHEDULER_LOOKAHEAD_SEC = 0.115; // 100–120 ms foreground spec
export const SCHEDULER_HIDDEN_LOOKAHEAD_SEC = 0.48; // 480 ms background spec for iOS lock-screen
export const CATCHUP_STORM_THRESHOLD_SEC = 0.5; // > 500 ms leap = background pause / wake
export const STALE_EVENT_DROP_SEC = 0.35; // Drop overdue one-shot events older than 350 ms on catch-up
export const WORKLET_STALL_FALLBACK_MS = 160; // Demote back to worker if worklet silent > 160 ms

const SOURCE_SWITCH_DEDUPE_MS = 4;

export class LookaheadScheduler {
  private readonly getContext: () => AudioContext | null;
  private readonly tickIntervalMs: number;
  private readonly foregroundLookaheadSec: number;
  private readonly nowMs: () => number;
  private readonly disableWebWorker: boolean;

  private readonly listeners = new Set<LookaheadListener>();
  private readonly queue: ScheduledAudioEvent[] = [];
  private readonly dueScratch: ScheduledAudioEvent[] = [];
  private readonly latestTagScratch = new Map<string, ScheduledAudioEvent>();

  private worker: Worker | null = null;
  private workerRunning = false;
  private fallbackTimer: ReturnType<typeof setTimeout> | null = null;
  private workletStallTimer: ReturnType<typeof setInterval> | null = null;

  private isStarted = false;
  private isBackgroundHidden = false;
  private activeLookaheadSec: number;

  // Clock arbitration state (strictly 1 active tick source at any moment)
  private clockSource: SchedulerClockSource = 'timer';
  private workletAttached = false;
  private workletHeartbeatIntervalMs = computeHeartbeatIntervalMs(48000);
  private lastWorkletTickWallMs = -1;
  private lastProcessedWallMs = -1;
  private lastProcessedSource: SchedulerClockSource | null = null;

  private lastAudioTime = -1;
  private nextEventId = 1;

  // Lightweight EMA jitter & catch-up telemetry
  private ewmaJitterMs = 0;
  private maxJitterMs = 0;
  private catchUpGuardsTriggered = 0;
  private droppedStaleEvents = 0;

  private readonly windowScratch: LookaheadWindow = {
    audioNow: 0,
    horizonEnd: 0,
    audioDt: 0,
    isRunning: false,
    driftMs: 0,
    catchUpResumed: false,
  };

  constructor(
    getContext: () => AudioContext | null,
    tickIntervalMs = SCHEDULER_TICK_MS,
    lookaheadSec = SCHEDULER_LOOKAHEAD_SEC,
    options?: LookaheadSchedulerOptions
  ) {
    this.getContext = getContext;
    this.tickIntervalMs = Math.max(15, Math.min(30, tickIntervalMs));
    this.foregroundLookaheadSec = Math.max(0.08, Math.min(0.15, lookaheadSec));
    this.activeLookaheadSec = this.foregroundLookaheadSec;
    this.nowMs =
      options?.nowMs ??
      (() => (typeof performance !== 'undefined' ? performance.now() : Date.now()));
    this.disableWebWorker = Boolean(options?.disableWebWorker);
  }

  public addListener(listener: LookaheadListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  /**
   * Resets the audio-clock delta anchor cleanly (used on AudioContext 'interrupted' -> 'running'
   * or recreated-context recovery so the next tick realigns smoothly without a false dt spike).
   */
  public resetClockAnchor(): void {
    const ctx = this.getContext();
    this.lastAudioTime = ctx ? ctx.currentTime : -1;
  }

  /**
   * Step 10 Background Horizon Control:
   * Expands lookahead from 115 ms -> 480 ms when `document.hidden === true` so MIX_IN,
   * BASS_SWAP, and EXITING events land cleanly even while the iPhone screen is locked.
   */
  public setBackgroundHidden(hidden: boolean): void {
    const nextHidden = Boolean(hidden);
    if (this.isBackgroundHidden === nextHidden) return;
    this.isBackgroundHidden = nextHidden;
    this.activeLookaheadSec = nextHidden
      ? SCHEDULER_HIDDEN_LOOKAHEAD_SEC
      : this.foregroundLookaheadSec;
  }

  public isHiddenMode(): boolean {
    return this.isBackgroundHidden;
  }

  public getClockSource(): SchedulerClockSource {
    return this.clockSource;
  }

  public getHeartbeatIntervalMs(): number {
    return this.clockSource === 'worklet'
      ? Number(this.workletHeartbeatIntervalMs.toFixed(2))
      : this.tickIntervalMs;
  }

  public getLookaheadHorizonMs(): number {
    return Math.round(this.activeLookaheadSec * 1000);
  }

  public getStats(): Readonly<SchedulerStats> {
    return {
      ewmaJitterMs: Number(this.ewmaJitterMs.toFixed(2)),
      maxJitterMs: Number(this.maxJitterMs.toFixed(2)),
      pendingEvents: this.queue.length,
      catchUpGuardsTriggered: this.catchUpGuardsTriggered,
      droppedStaleEvents: this.droppedStaleEvents,
      isStarted: this.isStarted,
      clockSource: this.clockSource,
      heartbeatIntervalMs: this.getHeartbeatIntervalMs(),
      lookaheadHorizonMs: this.getLookaheadHorizonMs(),
    };
  }

  /**
   * Attaches or detaches the AudioWorklet Heartbeat source.
   * When attached and receiving live ticks on a running AudioContext, the Worklet becomes
   * the sole active clock source and the fallback Worker/timer is stopped to prevent double-ticks.
   */
  public attachWorkletHeartbeat(sampleRate: number): void {
    this.workletAttached = true;
    this.workletHeartbeatIntervalMs = computeHeartbeatIntervalMs(sampleRate);
    this.lastWorkletTickWallMs = -1;
  }

  public detachWorkletHeartbeat(): void {
    this.workletAttached = false;
    this.lastWorkletTickWallMs = -1;
    if (this.clockSource === 'worklet') {
      this.demoteToFallbackClock();
    }
  }

  /**
   * Called by AudioCore when AudioContext.state changes (e.g. 'suspended' / 'interrupted').
   * If the context leaves 'running', the Worklet audio thread stops calling `process()`,
   * so we immediately hand the clock cleanly to the fallback Worker/timer.
   */
  public notifyAudioContextState(state: string): void {
    if (state !== 'running' && this.clockSource === 'worklet') {
      this.demoteToFallbackClock();
    }
  }

  /**
   * Primary tick entry point called from `MasterBusChain` on every AudioWorklet Heartbeat
   * (`{ type: 'hb', tick, audioTime, intervalMs }`).
   */
  public onWorkletHeartbeat(
    _tickSeq: number,
    _workletAudioTime: number,
    intervalMs?: number
  ): boolean {
    if (!this.isStarted || !this.workletAttached) return false;
    const ctx = this.getContext();
    if (!ctx || ctx.state !== 'running') {
      if (this.clockSource === 'worklet') {
        this.demoteToFallbackClock();
      }
      return false;
    }

    if (typeof intervalMs === 'number' && Number.isFinite(intervalMs) && intervalMs > 5) {
      this.workletHeartbeatIntervalMs = intervalMs;
    }

    const wallNow = this.nowMs();
    const expectedMs = this.workletHeartbeatIntervalMs;
    const driftMs =
      this.lastWorkletTickWallMs >= 0 ? wallNow - this.lastWorkletTickWallMs - expectedMs : 0;
    this.lastWorkletTickWallMs = wallNow;

    // Atomically promote to 'worklet' and halt fallback worker/timer so ZERO double-ticks occur
    if (this.clockSource !== 'worklet') {
      this.clockSource = 'worklet';
      this.pauseFallbackClocks();
      this.startWorkletStallSupervisor();
    }

    return this.dispatchTickFromSource('worklet', driftMs, wallNow);
  }

  /**
   * Entry point for `schedulerClock.worker.ts` ticks (and headless arbitration tests).
   * Strictly ignored whenever `clockSource === 'worklet'` so dual-ticking is impossible.
   */
  public onWorkerTick(driftMs = 0): boolean {
    if (!this.isStarted) return false;
    if (this.clockSource === 'worklet') {
      // Discard any in-flight worker message that raced with worklet promotion
      return false;
    }
    const wallNow = this.nowMs();
    return this.dispatchTickFromSource('worker', driftMs, wallNow);
  }

  /**
   * Checks whether the Worklet heartbeat has gone silent while AudioContext is supposed
   * to be running, and demotes seamlessly to Worker/timer fallback if stalled.
   */
  public checkWorkletStall(): boolean {
    if (!this.isStarted || this.clockSource !== 'worklet') return false;
    const ctx = this.getContext();
    if (!ctx || ctx.state !== 'running') {
      this.demoteToFallbackClock();
      return true;
    }
    if (this.lastWorkletTickWallMs >= 0) {
      const elapsed = this.nowMs() - this.lastWorkletTickWallMs;
      if (elapsed > WORKLET_STALL_FALLBACK_MS) {
        this.demoteToFallbackClock();
        return true;
      }
    }
    return false;
  }

  /**
   * Schedules a one-shot musical/DSP callback at an exact AudioContext.currentTime timestamp.
   * Executed as soon as audioTime enters [audioNow, audioNow + activeLookaheadSec].
   */
  public scheduleAt(
    audioTime: number,
    execute: (exactAudioTime: number) => void,
    tag = 'event'
  ): number {
    const safeTime = Number.isFinite(audioTime) ? Math.max(0, audioTime) : 0;
    const id = this.nextEventId++;
    const ev: ScheduledAudioEvent = { id, audioTime: safeTime, tag, execute };
    // Keep queue sorted ascending by audioTime (insertion sort; queue is small)
    let idx = this.queue.length;
    while (idx > 0 && this.queue[idx - 1].audioTime > safeTime) {
      idx--;
    }
    this.queue.splice(idx, 0, ev);
    return id;
  }

  public cancel(eventId: number): boolean {
    const idx = this.queue.findIndex((e) => e.id === eventId);
    if (idx < 0) return false;
    this.queue.splice(idx, 1);
    return true;
  }

  public cancelByTag(tagOrPrefix: string): number {
    let removed = 0;
    for (let i = this.queue.length - 1; i >= 0; i--) {
      const t = this.queue[i].tag;
      if (t === tagOrPrefix || t.startsWith(tagOrPrefix)) {
        this.queue.splice(i, 1);
        removed++;
      }
    }
    return removed;
  }

  public clearQueue(): void {
    this.queue.length = 0;
  }

  public start(): void {
    if (this.isStarted) return;
    this.isStarted = true;
    this.lastAudioTime = -1;
    this.lastWorkletTickWallMs = -1;
    this.lastProcessedWallMs = -1;
    this.lastProcessedSource = null;

    // Boot fallback Worker/timer immediately so scheduling runs from frame 0;
    // the very first live AudioWorklet Heartbeat will atomically promote to 'worklet'
    // and pause the fallback clock with zero double-ticks.
    this.demoteToFallbackClock();
  }

  public stop(): void {
    this.isStarted = false;
    this.stopWorkletStallSupervisor();
    this.stopFallbackTimer();
    this.terminateWorker();
    this.lastWorkletTickWallMs = -1;
  }

  /**
   * Executes one deterministic lookahead pass immediately (useful for headless stress/catch-up tests).
   */
  public tickOnce(driftMs = 0): void {
    this.processWindow(driftMs);
  }

  private dispatchTickFromSource(
    source: SchedulerClockSource,
    driftMs: number,
    wallNow: number
  ): boolean {
    // Guard against back-to-back handoff edge ticks (< 4 ms) when switching sources
    if (
      this.lastProcessedSource !== null &&
      this.lastProcessedSource !== source &&
      this.lastProcessedWallMs >= 0 &&
      wallNow - this.lastProcessedWallMs >= 0 &&
      wallNow - this.lastProcessedWallMs < SOURCE_SWITCH_DEDUPE_MS
    ) {
      return false;
    }
    this.lastProcessedSource = source;
    this.lastProcessedWallMs = wallNow;
    this.processWindow(driftMs);
    return true;
  }

  private pauseFallbackClocks(): void {
    this.stopFallbackTimer();
    if (this.worker && this.workerRunning) {
      try {
        this.worker.postMessage({ type: 'stop' });
      } catch {
        // ignore
      }
      this.workerRunning = false;
    }
  }

  private demoteToFallbackClock(): void {
    this.stopWorkletStallSupervisor();
    if (!this.isStarted) {
      this.clockSource = !this.disableWebWorker && typeof Worker !== 'undefined' ? 'worker' : 'timer';
      return;
    }

    if (!this.disableWebWorker && typeof Worker !== 'undefined') {
      if (!this.worker) {
        try {
          this.worker = new Worker(
            new URL('../workers/schedulerClock.worker.ts', import.meta.url),
            { type: 'module' }
          );
          this.worker.onmessage = (event: MessageEvent<{ type: string; driftMs?: number }>) => {
            if (event.data?.type === 'tick') {
              this.onWorkerTick(event.data.driftMs ?? 0);
            }
          };
          this.worker.onerror = () => {
            this.terminateWorker();
            if (this.isStarted && this.clockSource !== 'worklet') {
              this.clockSource = 'timer';
              this.startFallbackTimer();
            }
          };
          this.worker.postMessage({ type: 'setIntervalMs', intervalMs: this.tickIntervalMs });
        } catch {
          this.terminateWorker();
        }
      }

      if (this.worker) {
        this.stopFallbackTimer();
        this.clockSource = 'worker';
        if (!this.workerRunning) {
          try {
            this.worker.postMessage({ type: 'start' });
            this.workerRunning = true;
          } catch {
            this.terminateWorker();
          }
        }
        if (this.worker) return;
      }
    }

    this.clockSource = 'timer';
    this.startFallbackTimer();
  }

  private terminateWorker(): void {
    if (this.worker) {
      try {
        this.worker.postMessage({ type: 'stop' });
        this.worker.terminate();
      } catch {
        // ignore
      }
      this.worker = null;
    }
    this.workerRunning = false;
  }

  private stopFallbackTimer(): void {
    if (this.fallbackTimer !== null) {
      clearTimeout(this.fallbackTimer);
      this.fallbackTimer = null;
    }
  }

  private startFallbackTimer(): void {
    if (!this.isStarted || this.fallbackTimer !== null || this.clockSource !== 'timer') return;
    const step = (): void => {
      this.fallbackTimer = null;
      if (!this.isStarted || this.clockSource !== 'timer') return;
      this.dispatchTickFromSource('timer', 0, this.nowMs());
      if (this.isStarted && this.clockSource === 'timer') {
        this.fallbackTimer = setTimeout(step, this.tickIntervalMs);
      }
    };
    this.fallbackTimer = setTimeout(step, this.tickIntervalMs);
  }

  private startWorkletStallSupervisor(): void {
    if (this.workletStallTimer !== null) return;
    this.workletStallTimer = setInterval(() => {
      this.checkWorkletStall();
    }, 100);
  }

  private stopWorkletStallSupervisor(): void {
    if (this.workletStallTimer !== null) {
      clearInterval(this.workletStallTimer);
      this.workletStallTimer = null;
    }
  }

  private processWindow(driftMs: number): void {
    const absDrift = Number.isFinite(driftMs) ? Math.abs(driftMs) : 0;
    this.ewmaJitterMs = this.ewmaJitterMs * 0.88 + Math.min(250, absDrift) * 0.12;
    if (absDrift > this.maxJitterMs && absDrift < 5000) {
      this.maxJitterMs = absDrift;
    }

    const ctx = this.getContext();
    const isRunning = ctx !== null && ctx.state === 'running';
    const rawNow = ctx ? ctx.currentTime : 0;
    const audioNow = Number.isFinite(rawNow) ? Math.max(0, rawNow) : 0;

    let audioDt = 0;
    let catchUpResumed = false;
    if (isRunning) {
      if (this.lastAudioTime >= 0 && audioNow >= this.lastAudioTime) {
        const rawDt = audioNow - this.lastAudioTime;
        if (rawDt > CATCHUP_STORM_THRESHOLD_SEC) {
          catchUpResumed = true;
          this.catchUpGuardsTriggered++;
        }
        audioDt = Math.min(0.25, rawDt);
      }
      this.lastAudioTime = audioNow;
    } else if (ctx) {
      this.lastAudioTime = audioNow;
    }

    const horizonEnd = audioNow + this.activeLookaheadSec;

    // 1. Dispatch any one-shot musical events falling inside [audioNow, horizonEnd]
    //    using zero-allocation `dueScratch` + Background Catch-Up Storm Guard.
    if (isRunning && this.queue.length > 0 && this.queue[0].audioTime <= horizonEnd) {
      let consumed = 0;
      while (consumed < this.queue.length && this.queue[consumed].audioTime <= horizonEnd) {
        consumed++;
      }

      const due = this.dueScratch;
      due.length = 0;

      if (catchUpResumed || consumed > 4) {
        // Catch-up storm protection: drop overdue events older than STALE_EVENT_DROP_SEC
        // and coalesce any remaining overdue burst to at most 1 freshest event per tag.
        const staleFloor = audioNow - STALE_EVENT_DROP_SEC;
        this.latestTagScratch.clear();
        for (let i = 0; i < consumed; i++) {
          const ev = this.queue[i];
          if (ev.audioTime < staleFloor) {
            this.droppedStaleEvents++;
            continue;
          }
          if (ev.audioTime < audioNow) {
            // Overdue within grace window: coalesce by tag (keep latest)
            const prev = this.latestTagScratch.get(ev.tag);
            if (prev) this.droppedStaleEvents++;
            this.latestTagScratch.set(ev.tag, ev);
          } else {
            due.push(ev);
          }
        }
        if (this.latestTagScratch.size > 0) {
          for (const ev of this.latestTagScratch.values()) {
            due.push(ev);
          }
          this.latestTagScratch.clear();
        }
      } else {
        for (let i = 0; i < consumed; i++) {
          due.push(this.queue[i]);
        }
      }

      // Remove consumed events from head of queue in-place
      this.queue.splice(0, consumed);

      for (let i = 0; i < due.length; i++) {
        const ev = due[i];
        const safeTime = ev.audioTime < audioNow ? audioNow : ev.audioTime;
        ev.execute(safeTime);
      }
      due.length = 0;
    }

    // 2. Notify continuous lookahead consumers via reused scratch window (0 heap allocations/tick)
    const win = this.windowScratch;
    win.audioNow = audioNow;
    win.horizonEnd = horizonEnd;
    win.audioDt = audioDt;
    win.isRunning = isRunning;
    win.driftMs = absDrift;
    win.catchUpResumed = catchUpResumed;

    for (const listener of this.listeners) {
      listener(win);
    }
  }

  public dispose(): void {
    this.stop();
    this.clearQueue();
    this.dueScratch.length = 0;
    this.latestTagScratch.clear();
    this.listeners.clear();
  }
}
