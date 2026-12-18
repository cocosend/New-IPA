/**
 * ARTSS DJ CREATOR — AudioContext.currentTime Lookahead Scheduler (Hardened Step 3)
 *
 * Strictly zero DOM / zero rAF / zero setInterval for musical timing.
 * Driven by a dedicated 22 ms Web Worker heartbeat (with setTimeout fallback
 * if Worker creation is unavailable), scheduling all musical events and AudioParam ramps
 * onto exact AudioContext.currentTime timestamps within a 115 ms lookahead window.
 *
 * Step 3 Hardening:
 * - Zero-allocation dispatch via preallocated `dueScratch` buffer.
 * - Background Catch-Up Storm Guard: if tab backgrounding / iOS lock-screen causes a > 0.5s
 *   audio clock leap, stale overdue one-shot events (> 0.35s old) are dropped/coalesced so
 *   queued transitions/cues never fire in a burst storm.
 * - EMA scheduler jitter & catch-up diagnostics via `getStats()`.
 */

export interface LookaheadWindow {
  /** Exact AudioContext.currentTime at wake */
  audioNow: number;
  /** End of current lookahead horizon (audioNow + lookaheadSec) */
  horizonEnd: number;
  /** Elapsed audio seconds since previous scheduler pass (clamped <= 0.25s) */
  audioDt: number;
  /** True when AudioContext.state === 'running' */
  isRunning: boolean;
  /** Worker heartbeat jitter in milliseconds */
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
}

export type LookaheadListener = (win: LookaheadWindow) => void;

export const SCHEDULER_TICK_MS = 22; // 20–25 ms spec
export const SCHEDULER_LOOKAHEAD_SEC = 0.115; // 100–120 ms spec
export const CATCHUP_STORM_THRESHOLD_SEC = 0.5; // > 500 ms leap = background pause / wake
export const STALE_EVENT_DROP_SEC = 0.35; // Drop overdue one-shot events older than 350 ms on catch-up

export class LookaheadScheduler {
  private readonly getContext: () => AudioContext | null;
  private readonly tickIntervalMs: number;
  private readonly lookaheadSec: number;
  private readonly listeners = new Set<LookaheadListener>();
  private readonly queue: ScheduledAudioEvent[] = [];
  private readonly dueScratch: ScheduledAudioEvent[] = [];
  private readonly latestTagScratch = new Map<string, ScheduledAudioEvent>();

  private worker: Worker | null = null;
  private fallbackTimer: ReturnType<typeof setTimeout> | null = null;
  private isStarted = false;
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
    lookaheadSec = SCHEDULER_LOOKAHEAD_SEC
  ) {
    this.getContext = getContext;
    this.tickIntervalMs = Math.max(15, Math.min(30, tickIntervalMs));
    this.lookaheadSec = Math.max(0.08, Math.min(0.15, lookaheadSec));
  }

  public addListener(listener: LookaheadListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  /**
   * Resets the audio-clock delta anchor cleanly (used on AudioContext 'interrupted' -> 'running'
   * recovery so the very next tick realigns smoothly without triggering a false dt spike).
   */
  public resetClockAnchor(): void {
    const ctx = this.getContext();
    this.lastAudioTime = ctx ? ctx.currentTime : -1;
  }

  public getStats(): Readonly<SchedulerStats> {
    return {
      ewmaJitterMs: Number(this.ewmaJitterMs.toFixed(2)),
      maxJitterMs: Number(this.maxJitterMs.toFixed(2)),
      pendingEvents: this.queue.length,
      catchUpGuardsTriggered: this.catchUpGuardsTriggered,
      droppedStaleEvents: this.droppedStaleEvents,
      isStarted: this.isStarted,
    };
  }

  /**
   * Schedules a one-shot musical/DSP callback at an exact AudioContext.currentTime timestamp.
   * Executed as soon as audioTime enters [audioNow, audioNow + lookaheadSec].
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

    if (typeof Worker !== 'undefined') {
      try {
        this.worker = new Worker(
          new URL('../workers/schedulerClock.worker.ts', import.meta.url),
          { type: 'module' }
        );
        this.worker.onmessage = (event: MessageEvent<{ type: string; driftMs?: number }>) => {
          if (event.data?.type === 'tick') {
            this.processWindow(event.data.driftMs ?? 0);
          }
        };
        this.worker.onerror = () => {
          this.stopWorker();
          this.startFallbackLoop();
        };
        this.worker.postMessage({ type: 'setIntervalMs', intervalMs: this.tickIntervalMs });
        this.worker.postMessage({ type: 'start' });
        return;
      } catch {
        this.stopWorker();
      }
    }

    this.startFallbackLoop();
  }

  public stop(): void {
    this.isStarted = false;
    this.stopWorker();
    if (this.fallbackTimer !== null) {
      clearTimeout(this.fallbackTimer);
      this.fallbackTimer = null;
    }
  }

  /**
   * Executes one deterministic lookahead pass immediately (useful for headless stress/catch-up tests).
   */
  public tickOnce(driftMs = 0): void {
    this.processWindow(driftMs);
  }

  private stopWorker(): void {
    if (this.worker) {
      try {
        this.worker.postMessage({ type: 'stop' });
        this.worker.terminate();
      } catch {
        // ignore
      }
      this.worker = null;
    }
  }

  private startFallbackLoop(): void {
    if (!this.isStarted || this.fallbackTimer !== null) return;
    const step = (): void => {
      if (!this.isStarted) return;
      this.processWindow(0);
      this.fallbackTimer = setTimeout(step, this.tickIntervalMs);
    };
    this.fallbackTimer = setTimeout(step, this.tickIntervalMs);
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

    const horizonEnd = audioNow + this.lookaheadSec;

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
