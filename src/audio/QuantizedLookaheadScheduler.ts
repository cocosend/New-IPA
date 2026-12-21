/**
 * ARTSS DJ CREATOR — "A Tale of Two Clocks" Quantized Lookahead Scheduler (Step 6 of 15)
 *
 * Layer 1 (Audio & Logic Core) — strictly 0 imports from `/ui/`, `/platform/`, `@capacitor/*`,
 * strictly 0 wall-clock calls (`AudioContext.currentTime` only), strictly 0 repeating interval timers.
 *
 * Architecture:
 * - Self-extinguishing chained `setTimeout(..., 25 ms)` polling loop that ONLY runs while
 *   `isClockActive === true` AND at least one `'queued'` action awaits dispatch (0 idle wakeups).
 * - Hardware lookahead horizon of 100 ms: every action is handed to Web Audio at its exact
 *   computed `scheduledCtxTime` (NEVER `now` of the JS tick).
 * - Immediate zero-timer dispatch when `scheduledCtxTime <= now + 100 ms` (covers all
 *   IMMEDIATE, 30 ms Late-Tap Grace, and near-grid taps with 0 JS timer latency).
 * - Integrates with `AudioContextHost.onClockActiveChange`: halts timer immediately during
 *   `'suspended'` / `'interrupted'` (0 background wakeups on iOS) and drops overdue one-shot
 *   actions (`> 150 ms` late) cleanly upon return.
 */

import type { DeckId, QuantizeDivision } from '../contracts';
import type { AudioContextHost } from './AudioContextHost';
import {
  IMMEDIATE_SAFETY_LEAD_SEC,
  LOOKAHEAD_INTERVAL_MS,
  SCHEDULE_AHEAD_TIME_SEC,
  STALE_ONESHOT_DROP_SEC,
  computeQuantizedTrigger,
  recomputeTargetCtxTimeForBeat,
  type QuantizeMasterSnapshot,
  type QuantizeTriggerMode,
} from './QuantizeMath';

export type QuantizedActionStatus = 'queued' | 'dispatched' | 'cancelled' | 'dropped';

export interface LookaheadSchedulerEnv {
  readonly getCurrentTime: () => number;
  readonly setTimeout: (fn: () => void, ms: number) => unknown;
  readonly clearTimeout: (handle: unknown) => void;
  readonly isClockActive?: () => boolean;
  readonly onClockActiveChange?: (cb: (isRunning: boolean) => void) => () => void;
}

export interface QuantizedLookaheadSchedulerOptions {
  readonly lookaheadIntervalMs?: number;
  readonly scheduleAheadSec?: number;
  readonly staleDropSec?: number;
}

export interface HostSchedulerFactoryOptions extends QuantizedLookaheadSchedulerOptions {
  readonly setTimeout?: (fn: () => void, ms: number) => unknown;
  readonly clearTimeout?: (handle: unknown) => void;
}

export interface ScheduledQuantizedAction {
  readonly id: number;
  readonly groupKey: string;
  readonly status: QuantizedActionStatus;
  readonly targetCtxTime: number;
  readonly slipOffsetSec: number;
  readonly mode: QuantizeTriggerMode;
  readonly quantizeBeats: QuantizeDivision;
  readonly targetBeatPosition: number;
  readonly masterDeckId?: DeckId;
  readonly onDispatch: (
    scheduledCtxTime: number,
    slipOffsetSec: number,
    mode: QuantizeTriggerMode
  ) => void;
  readonly onCancel?: () => void;
  readonly onCancelDispatched?: () => void;
  readonly onDropStale?: () => void;
}

export interface ScheduleQuantizedParams {
  readonly groupKey?: string;
  readonly replaceGroup?: boolean;
  readonly master: QuantizeMasterSnapshot;
  readonly masterDeckId?: DeckId;
  readonly quantizeBeats: QuantizeDivision;
  readonly lateGraceSec?: number;
  readonly safetyLeadSec?: number;
  readonly onDispatch: (
    scheduledCtxTime: number,
    slipOffsetSec: number,
    mode: QuantizeTriggerMode
  ) => void;
  readonly onCancel?: () => void;
  readonly onCancelDispatched?: () => void;
  readonly onDropStale?: () => void;
}

export interface ScheduledQuantizedHandle {
  readonly id: number;
  readonly targetCtxTime: number;
  readonly waitSec: number;
  readonly slipOffsetSec: number;
  readonly mode: QuantizeTriggerMode;
  readonly status: QuantizedActionStatus;
  cancel(): boolean;
}

export interface QuantizedSchedulerDiagnostics {
  readonly isRunning: boolean;
  readonly hasActiveTimer: boolean;
  readonly queuedCount: number;
  readonly dispatchedPendingCount: number;
  readonly totalDispatched: number;
  readonly totalCancelled: number;
  readonly totalDroppedStale: number;
  readonly tickCount: number;
}

interface MutableQuantizedAction {
  readonly id: number;
  readonly groupKey: string;
  status: QuantizedActionStatus;
  targetCtxTime: number;
  readonly slipOffsetSec: number;
  readonly mode: QuantizeTriggerMode;
  readonly quantizeBeats: QuantizeDivision;
  readonly targetBeatPosition: number;
  readonly masterDeckId?: DeckId;
  readonly onDispatch: (
    scheduledCtxTime: number,
    slipOffsetSec: number,
    mode: QuantizeTriggerMode
  ) => void;
  readonly onCancel?: () => void;
  readonly onCancelDispatched?: () => void;
  readonly onDropStale?: () => void;
}

function toReadonlyAction(a: MutableQuantizedAction): ScheduledQuantizedAction {
  return {
    id: a.id,
    groupKey: a.groupKey,
    status: a.status,
    targetCtxTime: a.targetCtxTime,
    slipOffsetSec: a.slipOffsetSec,
    mode: a.mode,
    quantizeBeats: a.quantizeBeats,
    targetBeatPosition: a.targetBeatPosition,
    masterDeckId: a.masterDeckId,
    onDispatch: a.onDispatch,
    onCancel: a.onCancel,
    onCancelDispatched: a.onCancelDispatched,
    onDropStale: a.onDropStale,
  };
}

export class QuantizedLookaheadScheduler {
  private readonly env: LookaheadSchedulerEnv;
  private readonly lookaheadIntervalMs: number;
  private readonly scheduleAheadSec: number;
  private readonly staleDropSec: number;

  private readonly queued: MutableQuantizedAction[] = [];
  private readonly pendingDispatched: MutableQuantizedAction[] = [];

  private nextActionId = 1;
  private timerHandle: unknown = null;
  private clockActive: boolean;
  private unsubClockActive: (() => void) | null = null;
  private disposed = false;

  private totalDispatched = 0;
  private totalCancelled = 0;
  private totalDroppedStale = 0;
  private tickCount = 0;

  constructor(env: LookaheadSchedulerEnv, options?: QuantizedLookaheadSchedulerOptions) {
    this.env = env;
    this.lookaheadIntervalMs = Math.max(
      1,
      Number.isFinite(options?.lookaheadIntervalMs)
        ? (options?.lookaheadIntervalMs ?? LOOKAHEAD_INTERVAL_MS)
        : LOOKAHEAD_INTERVAL_MS
    );
    this.scheduleAheadSec = Math.max(
      IMMEDIATE_SAFETY_LEAD_SEC,
      Number.isFinite(options?.scheduleAheadSec)
        ? (options?.scheduleAheadSec ?? SCHEDULE_AHEAD_TIME_SEC)
        : SCHEDULE_AHEAD_TIME_SEC
    );
    this.staleDropSec = Math.max(
      0,
      Number.isFinite(options?.staleDropSec)
        ? (options?.staleDropSec ?? STALE_ONESHOT_DROP_SEC)
        : STALE_ONESHOT_DROP_SEC
    );

    this.clockActive = env.isClockActive ? Boolean(env.isClockActive()) : true;

    if (env.onClockActiveChange) {
      this.unsubClockActive = env.onClockActiveChange((running) => {
        this.handleClockActiveChange(running);
      });
    }
  }

  private safeNow(): number {
    const raw = this.env.getCurrentTime();
    return Number.isFinite(raw) ? Math.max(0, raw) : 0;
  }

  private insertQueuedSorted(action: MutableQuantizedAction): void {
    let idx = this.queued.length;
    while (idx > 0) {
      const prev = this.queued[idx - 1];
      if (!prev || prev.targetCtxTime <= action.targetCtxTime) break;
      idx -= 1;
    }
    this.queued.splice(idx, 0, action);
  }

  private pruneElapsedDispatched(now: number): void {
    for (let i = this.pendingDispatched.length - 1; i >= 0; i--) {
      const item = this.pendingDispatched[i];
      if (!item || item.targetCtxTime <= now) {
        this.pendingDispatched.splice(i, 1);
      }
    }
  }

  private stopTimer(): void {
    if (this.timerHandle !== null) {
      const handle = this.timerHandle;
      this.timerHandle = null;
      this.env.clearTimeout(handle);
    }
  }

  private ensureTimerScheduled(): void {
    if (
      this.disposed ||
      !this.clockActive ||
      this.queued.length === 0 ||
      this.timerHandle !== null
    ) {
      return;
    }
    this.timerHandle = this.env.setTimeout(() => {
      this.timerHandle = null;
      this.tick();
    }, this.lookaheadIntervalMs);
  }

  private dispatchAction(action: MutableQuantizedAction, now: number): void {
    action.status = 'dispatched';
    this.totalDispatched += 1;

    // Exact hardware timestamp: never substitute JS tick `now` for future scheduled targets
    const dispatchTime = action.targetCtxTime < now ? now : action.targetCtxTime;
    if (dispatchTime > now) {
      this.pendingDispatched.push(action);
    }

    action.onDispatch(dispatchTime, action.slipOffsetSec, action.mode);
  }

  private handleClockActiveChange(isRunning: boolean): void {
    if (this.disposed) return;
    const nextActive = Boolean(isRunning);
    if (this.clockActive === nextActive) return;

    this.clockActive = nextActive;
    if (!nextActive) {
      // Immediately extinguish timer on 'suspended' / 'interrupted' (0 background wakeups)
      this.stopTimer();
      return;
    }

    // Returned to 'running': immediately sweep stale overdue one-shots and resume chain if needed
    this.tick();
  }

  private tick(): void {
    if (this.disposed || !this.clockActive) {
      this.stopTimer();
      return;
    }

    this.tickCount += 1;
    const now = this.safeNow();
    this.pruneElapsedDispatched(now);

    const staleFloor = now - this.staleDropSec;
    const horizonEnd = now + this.scheduleAheadSec;

    // Collect stale and due actions in order without mutating during callback execution
    const toDrop: MutableQuantizedAction[] = [];
    const toDispatch: MutableQuantizedAction[] = [];

    let consumed = 0;
    while (consumed < this.queued.length) {
      const item = this.queued[consumed];
      if (!item) break;
      if (item.targetCtxTime < staleFloor) {
        toDrop.push(item);
        consumed += 1;
      } else if (item.targetCtxTime <= horizonEnd) {
        toDispatch.push(item);
        consumed += 1;
      } else {
        break;
      }
    }

    if (consumed > 0) {
      this.queued.splice(0, consumed);
    }

    for (let i = 0; i < toDrop.length; i++) {
      const item = toDrop[i];
      if (!item || item.status !== 'queued') continue;
      item.status = 'dropped';
      this.totalDroppedStale += 1;
      item.onDropStale?.();
    }

    for (let i = 0; i < toDispatch.length; i++) {
      const item = toDispatch[i];
      if (!item || item.status !== 'queued') continue;
      this.dispatchAction(item, now);
    }

    if (this.queued.length > 0 && this.clockActive && !this.disposed) {
      this.ensureTimerScheduled();
    } else {
      this.stopTimer();
    }
  }

  public scheduleQuantized(params: ScheduleQuantizedParams): ScheduledQuantizedHandle {
    const now = this.safeNow();
    this.pruneElapsedDispatched(now);

    const trigger = computeQuantizedTrigger({
      nowCtx: now,
      master: params.master,
      quantizeBeats: params.quantizeBeats,
      lateGraceSec: params.lateGraceSec,
      safetyLeadSec: params.safetyLeadSec,
    });

    const groupKey = params.groupKey ?? '';
    if (groupKey.length > 0 && params.replaceGroup !== false) {
      this.cancelByGroup(groupKey);
    }

    const id = this.nextActionId++;
    const action: MutableQuantizedAction = {
      id,
      groupKey,
      status: 'queued',
      targetCtxTime: trigger.scheduledCtxTime,
      slipOffsetSec: trigger.slipOffsetSec,
      mode: trigger.mode,
      quantizeBeats: params.quantizeBeats,
      targetBeatPosition: trigger.targetBeatPosition,
      masterDeckId: params.masterDeckId,
      onDispatch: params.onDispatch,
      onCancel: params.onCancel,
      onCancelDispatched: params.onCancelDispatched,
      onDropStale: params.onDropStale,
    };

    if (
      !this.disposed &&
      this.clockActive &&
      action.targetCtxTime <= now + this.scheduleAheadSec
    ) {
      this.dispatchAction(action, now);
    } else if (!this.disposed) {
      this.insertQueuedSorted(action);
      this.ensureTimerScheduled();
    } else {
      action.status = 'cancelled';
    }

    return {
      id,
      get targetCtxTime(): number {
        return action.targetCtxTime;
      },
      waitSec: trigger.waitSec,
      slipOffsetSec: trigger.slipOffsetSec,
      mode: trigger.mode,
      get status(): QuantizedActionStatus {
        return action.status;
      },
      cancel: (): boolean => this.cancelById(id),
    };
  }

  public cancelById(id: number): boolean {
    const now = this.safeNow();
    this.pruneElapsedDispatched(now);

    for (let i = 0; i < this.queued.length; i++) {
      const item = this.queued[i];
      if (item && item.id === id) {
        this.queued.splice(i, 1);
        item.status = 'cancelled';
        this.totalCancelled += 1;
        if (this.queued.length === 0) {
          this.stopTimer();
        }
        item.onCancel?.();
        return true;
      }
    }

    for (let i = 0; i < this.pendingDispatched.length; i++) {
      const item = this.pendingDispatched[i];
      if (item && item.id === id && item.targetCtxTime > now) {
        this.pendingDispatched.splice(i, 1);
        item.status = 'cancelled';
        this.totalCancelled += 1;
        item.onCancelDispatched?.();
        return true;
      }
    }

    return false;
  }

  public cancelByGroup(groupKey: string): number {
    if (!groupKey) return 0;
    const now = this.safeNow();
    this.pruneElapsedDispatched(now);

    const cancelledQueued: MutableQuantizedAction[] = [];
    for (let i = this.queued.length - 1; i >= 0; i--) {
      const item = this.queued[i];
      if (item && item.groupKey === groupKey) {
        this.queued.splice(i, 1);
        item.status = 'cancelled';
        this.totalCancelled += 1;
        cancelledQueued.push(item);
      }
    }

    const cancelledDispatched: MutableQuantizedAction[] = [];
    for (let i = this.pendingDispatched.length - 1; i >= 0; i--) {
      const item = this.pendingDispatched[i];
      if (item && item.groupKey === groupKey && item.targetCtxTime > now) {
        this.pendingDispatched.splice(i, 1);
        item.status = 'cancelled';
        this.totalCancelled += 1;
        cancelledDispatched.push(item);
      }
    }

    if (this.queued.length === 0) {
      this.stopTimer();
    }

    for (let i = cancelledQueued.length - 1; i >= 0; i--) {
      cancelledQueued[i]?.onCancel?.();
    }
    for (let i = cancelledDispatched.length - 1; i >= 0; i--) {
      cancelledDispatched[i]?.onCancelDispatched?.();
    }

    return cancelledQueued.length + cancelledDispatched.length;
  }

  /**
   * Recomputes `targetCtxTime` for every `'queued'` action locked to `masterDeckId`
   * after the master deck's tempo (`playbackRate`) changes, immediately dispatching
   * any action that entered the 100 ms lookahead horizon.
   */
  public rescheduleOnMasterTempoChange(
    masterDeckId: DeckId,
    masterSnapshot: QuantizeMasterSnapshot
  ): number {
    if (this.disposed || this.queued.length === 0) return 0;
    const now = this.safeNow();
    this.pruneElapsedDispatched(now);

    let updated = 0;
    for (let i = 0; i < this.queued.length; i++) {
      const item = this.queued[i];
      if (!item || item.masterDeckId !== masterDeckId || item.quantizeBeats <= 0) {
        continue;
      }
      const recomputed = recomputeTargetCtxTimeForBeat({
        nowCtx: now,
        targetBeatPosition: item.targetBeatPosition,
        master: masterSnapshot,
      });
      item.targetCtxTime = recomputed.targetCtxTime;
      updated += 1;
    }

    if (updated === 0) return 0;

    this.queued.sort((a, b) => a.targetCtxTime - b.targetCtxTime);

    if (this.clockActive) {
      const horizonEnd = now + this.scheduleAheadSec;
      const toDispatch: MutableQuantizedAction[] = [];
      let consumed = 0;
      while (consumed < this.queued.length) {
        const item = this.queued[consumed];
        if (!item || item.targetCtxTime > horizonEnd) break;
        toDispatch.push(item);
        consumed += 1;
      }
      if (consumed > 0) {
        this.queued.splice(0, consumed);
      }
      for (let i = 0; i < toDispatch.length; i++) {
        const item = toDispatch[i];
        if (!item || item.status !== 'queued') continue;
        this.dispatchAction(item, now);
      }
    }

    if (this.queued.length > 0 && this.clockActive) {
      this.ensureTimerScheduled();
    } else {
      this.stopTimer();
    }

    return updated;
  }

  public getQueuedActions(groupKey?: string): readonly ScheduledQuantizedAction[] {
    const out: ScheduledQuantizedAction[] = [];
    for (let i = 0; i < this.queued.length; i++) {
      const item = this.queued[i];
      if (!item) continue;
      if (groupKey !== undefined && item.groupKey !== groupKey) continue;
      out.push(toReadonlyAction(item));
    }
    return out;
  }

  public getDiagnostics(): QuantizedSchedulerDiagnostics {
    const now = this.safeNow();
    this.pruneElapsedDispatched(now);
    return {
      isRunning: this.clockActive && !this.disposed,
      hasActiveTimer: this.timerHandle !== null,
      queuedCount: this.queued.length,
      dispatchedPendingCount: this.pendingDispatched.length,
      totalDispatched: this.totalDispatched,
      totalCancelled: this.totalCancelled,
      totalDroppedStale: this.totalDroppedStale,
      tickCount: this.tickCount,
    };
  }

  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.stopTimer();

    if (this.unsubClockActive) {
      this.unsubClockActive();
      this.unsubClockActive = null;
    }

    const remainingQueued = this.queued.splice(0, this.queued.length);
    for (let i = 0; i < remainingQueued.length; i++) {
      const item = remainingQueued[i];
      if (!item) continue;
      item.status = 'cancelled';
      item.onCancel?.();
    }

    this.pendingDispatched.length = 0;
  }
}

/**
 * Convenience factory binding `QuantizedLookaheadScheduler` directly to singleton `AudioContextHost`:
 * automatically reads `AudioContext.currentTime`, tracks `isClockActive()`, and halts/resumes
 * timers cleanly on `onClockActiveChange`.
 */
export function createSchedulerFromAudioContextHost(
  host: AudioContextHost,
  options?: HostSchedulerFactoryOptions
): QuantizedLookaheadScheduler {
  const env: LookaheadSchedulerEnv = {
    getCurrentTime: (): number => {
      const ctx = host.getContext();
      return ctx && Number.isFinite(ctx.currentTime) ? Math.max(0, ctx.currentTime) : 0;
    },
    setTimeout:
      options?.setTimeout ??
      ((fn: () => void, ms: number): unknown => globalThis.setTimeout(fn, ms)),
    clearTimeout:
      options?.clearTimeout ??
      ((handle: unknown): void => {
        globalThis.clearTimeout(handle as ReturnType<typeof globalThis.setTimeout>);
      }),
    isClockActive: (): boolean => host.isClockActive(),
    onClockActiveChange: (cb: (isRunning: boolean) => void): (() => void) =>
      host.onClockActiveChange(cb),
  };

  return new QuantizedLookaheadScheduler(env, {
    lookaheadIntervalMs: options?.lookaheadIntervalMs,
    scheduleAheadSec: options?.scheduleAheadSec,
    staleDropSec: options?.staleDropSec,
  });
}
