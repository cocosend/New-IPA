/**
 * ARTSS DJ CREATOR — Pure Quantization Math & Latency Compensation (Step 6 of 15)
 *
 * Layer 1 (Audio & Logic Core) — 100% pure deterministic math:
 * - Strictly 0 DOM, 0 Web Audio node mutations, 0 wall-clock calls, 0 `any`.
 * - Implements the 30 ms Late-Tap Grace Window with slip-offset compensation and
 *   4 ms render-quantum safety lead for iOS WebKit / Core Audio stability.
 * - Provides master-tempo reschedule math and safe `baseLatency + outputLatency` compensation.
 */

import { ARCHITECTURE_LIMITS, type QuantizeDivision } from '../contracts';
import type { DeckTransportClock } from './DeckClock';

/** 4 ms protective lead to avoid missing the active iOS 128-sample render quantum. */
export const IMMEDIATE_SAFETY_LEAD_SEC = 0.004;

/** 30 ms Late-Tap Grace Window (aligned with ARCHITECTURE_LIMITS.LATE_TAP_GRACE_SEC). */
export const DEFAULT_LATE_GRACE_SEC: number = ARCHITECTURE_LIMITS.LATE_TAP_GRACE_SEC;

/** 25 ms chained setTimeout lookahead polling interval ("A Tale of Two Clocks"). */
export const LOOKAHEAD_INTERVAL_MS: number = ARCHITECTURE_LIMITS.QUANTIZER_TICK_MS;

/** 100 ms Web Audio hardware lookahead scheduling horizon. */
export const SCHEDULE_AHEAD_TIME_SEC: number = ARCHITECTURE_LIMITS.QUANTIZER_LOOKAHEAD_MS / 1000;

/** Drop overdue one-shot actions older than 150 ms after background pause/interruption. */
export const STALE_ONESHOT_DROP_SEC = 0.15;

/** Upper clamp (250 ms) protecting visual compensation against anomalous driver values. */
export const MAX_LATENCY_COMPENSATION_SEC = 0.25;

const GRACE_EPSILON_SEC = 1e-9;

export type QuantizeTriggerMode =
  | 'IMMEDIATE'
  | 'LATE_GRACE_IMMEDIATE'
  | 'QUANTIZED_NEXT_GRID';

export interface QuantizeMasterSnapshot {
  readonly isPlaying: boolean;
  readonly trackNowSec: number;
  readonly playbackRate: number;
  readonly bpm: number;
  readonly beatOffsetSec: number;
}

export interface QuantizedTriggerParams {
  readonly nowCtx: number;
  readonly master: QuantizeMasterSnapshot;
  readonly quantizeBeats: QuantizeDivision;
  readonly lateGraceSec?: number;
  readonly safetyLeadSec?: number;
}

export interface QuantizedTriggerResult {
  readonly scheduledCtxTime: number;
  readonly waitSec: number;
  readonly slipOffsetSec: number;
  readonly mode: QuantizeTriggerMode;
  readonly targetBeatPosition: number;
  readonly effectiveBeatSec: number;
}

export interface RecomputeTargetCtxTimeParams {
  readonly nowCtx: number;
  readonly targetBeatPosition: number;
  readonly master: QuantizeMasterSnapshot;
  readonly safetyLeadSec?: number;
}

export interface RecomputedBeatTarget {
  readonly targetCtxTime: number;
  readonly waitSec: number;
  readonly beatsRemaining: number;
}

export interface OutputLatencyCompensation {
  readonly baseLatencySec: number;
  readonly outputLatencySec: number;
  readonly totalLatencySec: number;
}

export interface LatencyReadableContext {
  readonly baseLatency?: number;
  readonly outputLatency?: number;
}

function sanitizeNonNegative(value: number | undefined, fallback: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
    return fallback;
  }
  return value;
}

/**
 * Extracts a consistent, loop-aware `QuantizeMasterSnapshot` directly from `DeckTransportClock`.
 */
export function snapshotFromDeckClock(
  clock: DeckTransportClock,
  nowCtx: number
): QuantizeMasterSnapshot {
  const safeNow = sanitizeNonNegative(nowCtx, 0);
  return {
    isPlaying: clock.isPlaying(),
    trackNowSec: clock.getTrackTime(safeNow),
    playbackRate: clock.getPlaybackRate(),
    bpm: clock.getBpm(),
    beatOffsetSec: clock.getBeatOffsetSec(),
  };
}

/**
 * Computes exact sample-accurate hardware trigger time for a quantized DJ event
 * (Phrase Pad, Hot Cue, Beat Jump, Loop In/Out) with 30 ms Late-Tap Grace Window:
 *
 * - Rule 0 (Unquantized / Paused master): immediate trigger at `nowCtx + safetyLeadSec`.
 * - Rule 1 (`sinceLastSec <= lateGraceSec`): fires immediately (`nowCtx + safetyLeadSec`)
 *   with `slipOffsetSec = sinceLastSec` so phase remains locked without waiting a full beat.
 * - Rule 2 (Next Grid Point): snaps to `(gridFloor + 1) * quantizeBeats`, clamping `waitSec`
 *   up to `safetyLeadSec` when `untilNextSec < safetyLeadSec` so a tap < 4 ms before the beat
 *   never misses the render quantum or skips a full beat.
 */
export function computeQuantizedTrigger(
  params: QuantizedTriggerParams
): QuantizedTriggerResult {
  const nowCtx = sanitizeNonNegative(params.nowCtx, 0);
  const safetyLeadSec = sanitizeNonNegative(params.safetyLeadSec, IMMEDIATE_SAFETY_LEAD_SEC);
  const lateGraceSec = sanitizeNonNegative(params.lateGraceSec, DEFAULT_LATE_GRACE_SEC);
  const { master, quantizeBeats } = params;

  if (
    !master.isPlaying ||
    !Number.isFinite(quantizeBeats) ||
    quantizeBeats <= 0 ||
    !Number.isFinite(master.bpm) ||
    master.bpm <= 0 ||
    !Number.isFinite(master.playbackRate) ||
    master.playbackRate <= 0
  ) {
    return {
      scheduledCtxTime: nowCtx + safetyLeadSec,
      waitSec: safetyLeadSec,
      slipOffsetSec: 0,
      mode: 'IMMEDIATE',
      targetBeatPosition: 0,
      effectiveBeatSec: 0,
    };
  }

  const sourceBeatSec = 60 / master.bpm;
  const effectiveBeatSec = sourceBeatSec / master.playbackRate;
  const quantGridSec = quantizeBeats * effectiveBeatSec;

  const trackNowSec = Number.isFinite(master.trackNowSec) ? master.trackNowSec : 0;
  const beatOffsetSec = Number.isFinite(master.beatOffsetSec) ? master.beatOffsetSec : 0;
  const beatsElapsed = (trackNowSec - beatOffsetSec) / sourceBeatSec;
  const gridPos = beatsElapsed / quantizeBeats;

  let gridFloor = Math.floor(gridPos);
  let frac = gridPos - gridFloor;
  if (frac >= 1) {
    gridFloor += 1;
    frac = 0;
  } else if (frac < 0) {
    frac = 0;
  }

  const sinceLastSec = frac * quantGridSec;
  const untilNextSec = (1 - frac) * quantGridSec;

  // Rule 1: 30 ms Late-Tap Grace Window with slip compensation
  if (sinceLastSec <= lateGraceSec + GRACE_EPSILON_SEC) {
    return {
      scheduledCtxTime: nowCtx + safetyLeadSec,
      waitSec: safetyLeadSec,
      slipOffsetSec: sinceLastSec,
      mode: 'LATE_GRACE_IMMEDIATE',
      targetBeatPosition: gridFloor * quantizeBeats,
      effectiveBeatSec,
    };
  }

  // Rule 2: Next grid point with render-quantum safety lead guard
  const nextGridBeat = (gridFloor + 1) * quantizeBeats;
  if (untilNextSec < safetyLeadSec) {
    return {
      scheduledCtxTime: nowCtx + safetyLeadSec,
      waitSec: safetyLeadSec,
      slipOffsetSec: 0,
      mode: 'QUANTIZED_NEXT_GRID',
      targetBeatPosition: nextGridBeat,
      effectiveBeatSec,
    };
  }

  return {
    scheduledCtxTime: nowCtx + untilNextSec,
    waitSec: untilNextSec,
    slipOffsetSec: 0,
    mode: 'QUANTIZED_NEXT_GRID',
    targetBeatPosition: nextGridBeat,
    effectiveBeatSec,
  };
}

/**
 * Recomputes the exact hardware `targetCtxTime` for a previously quantized beat target
 * after the master deck changes tempo (`playbackRate`).
 */
export function recomputeTargetCtxTimeForBeat(
  params: RecomputeTargetCtxTimeParams
): RecomputedBeatTarget {
  const nowCtx = sanitizeNonNegative(params.nowCtx, 0);
  const safetyLeadSec = sanitizeNonNegative(params.safetyLeadSec, IMMEDIATE_SAFETY_LEAD_SEC);
  const { master, targetBeatPosition } = params;

  if (
    !master.isPlaying ||
    !Number.isFinite(targetBeatPosition) ||
    !Number.isFinite(master.bpm) ||
    master.bpm <= 0 ||
    !Number.isFinite(master.playbackRate) ||
    master.playbackRate <= 0
  ) {
    return {
      targetCtxTime: nowCtx + safetyLeadSec,
      waitSec: safetyLeadSec,
      beatsRemaining: 0,
    };
  }

  const sourceBeatSec = 60 / master.bpm;
  const effectiveBeatSec = sourceBeatSec / master.playbackRate;
  const trackNowSec = Number.isFinite(master.trackNowSec) ? master.trackNowSec : 0;
  const beatOffsetSec = Number.isFinite(master.beatOffsetSec) ? master.beatOffsetSec : 0;
  const currentBeatPos = (trackNowSec - beatOffsetSec) / sourceBeatSec;
  const beatsRemaining = targetBeatPosition - currentBeatPos;
  const rawWaitSec = beatsRemaining * effectiveBeatSec;

  if (!Number.isFinite(rawWaitSec) || rawWaitSec < safetyLeadSec) {
    return {
      targetCtxTime: nowCtx + safetyLeadSec,
      waitSec: safetyLeadSec,
      beatsRemaining,
    };
  }

  return {
    targetCtxTime: nowCtx + rawWaitSec,
    waitSec: rawWaitSec,
    beatsRemaining,
  };
}

/**
 * Safely reads `baseLatency` + `outputLatency` from an AudioContext-like host
 * and clamps `totalLatencySec` to `[0, MAX_LATENCY_COMPENSATION_SEC]` (0..250 ms).
 */
export function getOutputLatencyCompensation(
  ctx?: LatencyReadableContext | null
): OutputLatencyCompensation {
  const baseLatencySec = sanitizeNonNegative(ctx?.baseLatency, 0);
  const outputLatencySec = sanitizeNonNegative(ctx?.outputLatency, 0);
  const totalLatencySec = Math.min(
    MAX_LATENCY_COMPENSATION_SEC,
    baseLatencySec + outputLatencySec
  );
  return {
    baseLatencySec,
    outputLatencySec,
    totalLatencySec,
  };
}

/**
 * Aligns visual playhead / pad countdown time with audible speaker output by subtracting
 * measured hardware output latency (clamped >= 0).
 */
export function getCompensatedVisualTime(
  rawCtxTime: number,
  comp: OutputLatencyCompensation
): number {
  const safeRaw = sanitizeNonNegative(rawCtxTime, 0);
  const safeLatency = sanitizeNonNegative(comp.totalLatencySec, 0);
  return Math.max(0, safeRaw - safeLatency);
}
