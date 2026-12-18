/**
 * ARTSS DJ CREATOR — AudioContext.currentTime Lookahead Scheduler
 *
 * Strictly zero DOM / zero rAF / zero setInterval for musical timing.
 * Driven by a dedicated 22 ms Web Worker heartbeat (with MessageChannel/setTimeout fallback
 * if Worker creation is unavailable), scheduling all musical events and AudioParam ramps
 * onto exact AudioContext.currentTime timestamps within a 110 ms lookahead window.
 */

export interface LookaheadWindow {
  /** Exact AudioContext.currentTime at wake */
  audioNow: number;
  /** End of current lookahead horizon (audioNow + lookaheadSec) */
  horizonEnd: number;
  /** Elapsed audio seconds since previous scheduler pass */
  audioDt: number;
  /** True when AudioContext.state === 'running' */
  isRunning: boolean;
  /** Worker heartbeat jitter in milliseconds */
  driftMs: number;
}

export interface ScheduledAudioEvent {
  readonly id: number;
  readonly audioTime: number;
  readonly tag: string;
  readonly execute: (exactAudioTime: number) => void;
}

export type LookaheadListener = (win: LookaheadWindow) => void;

export const SCHEDULER_TICK_MS = 22; // 20–25 ms spec
export const SCHEDULER_LOOKAHEAD_SEC = 0.115; // 100–120 ms spec

export class LookaheadScheduler {
  private readonly getContext: () => AudioContext | null;
  private readonly tickIntervalMs: number;
  private readonly lookaheadSec: number;
  private readonly listeners = new Set<LookaheadListener>();
  private readonly queue: ScheduledAudioEvent[] = [];

  private worker: Worker | null = null;
  private fallbackTimer: ReturnType<typeof setTimeout> | null = null;
  private isStarted = false;
  private lastAudioTime = -1;
  private nextEventId = 1;
  private readonly windowScratch: LookaheadWindow = {
    audioNow: 0,
    horizonEnd: 0,
    audioDt: 0,
    isRunning: false,
    driftMs: 0,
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
   * Schedules a one-shot musical/DSP callback at an exact AudioContext.currentTime timestamp.
   * Executed as soon as audioTime enters [audioNow, audioNow + lookaheadSec].
   */
  public scheduleAt(
    audioTime: number,
    execute: (exactAudioTime: number) => void,
    tag = 'event'
  ): number {
    const id = this.nextEventId++;
    const ev: ScheduledAudioEvent = { id, audioTime, tag, execute };
    // Keep queue sorted ascending by audioTime (insertion sort; queue is small)
    let idx = this.queue.length;
    while (idx > 0 && this.queue[idx - 1].audioTime > audioTime) {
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
    const ctx = this.getContext();
    const isRunning = ctx !== null && ctx.state === 'running';
    const audioNow = ctx ? ctx.currentTime : 0;

    let audioDt = 0;
    if (isRunning) {
      if (this.lastAudioTime >= 0 && audioNow >= this.lastAudioTime) {
        audioDt = Math.min(0.25, audioNow - this.lastAudioTime);
      }
      this.lastAudioTime = audioNow;
    } else if (ctx) {
      this.lastAudioTime = audioNow;
    }

    const horizonEnd = audioNow + this.lookaheadSec;

    // 1. Dispatch any one-shot musical events falling inside [audioNow, horizonEnd]
    if (isRunning && this.queue.length > 0 && this.queue[0].audioTime <= horizonEnd) {
      let consumed = 0;
      while (consumed < this.queue.length && this.queue[consumed].audioTime <= horizonEnd) {
        consumed++;
      }
      const due = consumed === 1 ? [this.queue.shift()!] : this.queue.splice(0, consumed);
      for (let i = 0; i < due.length; i++) {
        const ev = due[i];
        const safeTime = ev.audioTime < audioNow ? audioNow : ev.audioTime;
        ev.execute(safeTime);
      }
    }

    // 2. Notify continuous lookahead consumers via reused scratch window (0 heap allocations/tick)
    const win = this.windowScratch;
    win.audioNow = audioNow;
    win.horizonEnd = horizonEnd;
    win.audioDt = audioDt;
    win.isRunning = isRunning;
    win.driftMs = driftMs;

    for (const listener of this.listeners) {
      listener(win);
    }
  }

  public dispose(): void {
    this.stop();
    this.clearQueue();
    this.listeners.clear();
  }
}
