/**
 * ARTSS DJ CREATOR — Layer 1 Anti-Click AudioParam Ramp & Node Lifecycle Utilities
 *
 * Enforces strict cross-browser (Safari/WebKit + Chromium) DSP invariants:
 * - Zero abrupt `.value = ...` assignments on live audio parameters (gain, frequency, Q, playbackRate, delayTime).
 * - Unified `cancelAndHoldParam` helper that avoids Safari/WebKit `cancelAndHoldAtTime` incompatibilities:
 *   captures a finite current/tracked value -> `cancelScheduledValues(t0)` -> `setValueAtTime(safeVal, t0)`.
 * - Every live parameter transition uses a 6–15ms micro-ramp (`scheduleLinearSegment` / `rampParamTarget`).
 * - Voice teardown uses deterministic de-click envelopes with guaranteed `src.buffer = null`,
 *   `src.onended = null`, and `disconnect()` cleanup so iOS Safari GC reclaims heavy WAV RAM immediately.
 */

export const MIN_ANTI_CLICK_TAU_SEC = 0.005; // 5 ms strict floor
export const DEFAULT_ANTI_CLICK_TAU_SEC = 0.012; // 12 ms standard smooth transition
export const MAX_ANTI_CLICK_TAU_SEC = 0.05; // 50 ms upper bound for interactive controls
export const MIN_LINEAR_RAMP_SEC = 0.006; // 6 ms minimum linear ramp duration
export const DEFAULT_ABORT_RAMP_SEC = 0.015; // 15 ms anti-click abort/reset ramp

/**
 * Resolves a finite safe value for an AudioParam without relying on browser-specific extensions.
 */
function resolveSafeParamValue(param: AudioParam, knownValue?: number): number {
  if (typeof knownValue === 'number' && Number.isFinite(knownValue)) {
    return knownValue;
  }
  const liveVal = param.value;
  if (typeof liveVal === 'number' && Number.isFinite(liveVal)) {
    return liveVal;
  }
  const defVal = param.defaultValue;
  return typeof defVal === 'number' && Number.isFinite(defVal) ? defVal : 0;
}

/**
 * Initializes an AudioParam strictly during offline node construction (before connecting to live audio).
 */
export function initParamSafe(param: AudioParam, value: number, ctxNow: number): void {
  const safeVal = Number.isFinite(value) ? value : 0;
  const safeTime = Number.isFinite(ctxNow) ? Math.max(0, ctxNow) : 0;
  try {
    param.setValueAtTime(safeVal, safeTime);
  } catch {
    param.value = safeVal;
  }
}

/**
 * Cross-browser safe replacement for `cancelAndHoldAtTime` (works identically on iOS Safari/WebKit
 * and Chromium without throwing or stepping on suspended/interrupted AudioContexts):
 * 1. Captures a safe finite current/tracked value.
 * 2. Cancels all scheduled future automation from `t0`.
 * 3. Anchors `setValueAtTime(heldValue, t0)` so any subsequent linear/target ramp starts smoothly.
 */
export function cancelAndHoldParam(
  param: AudioParam,
  ctxNow: number,
  atTime?: number,
  knownValue?: number
): number {
  const safeNow = Number.isFinite(ctxNow) ? Math.max(0, ctxNow) : 0;
  const t0 = Number.isFinite(atTime) ? Math.max(safeNow, atTime as number) : safeNow;
  const heldValue = resolveSafeParamValue(param, knownValue);
  try {
    param.cancelScheduledValues(t0);
    param.setValueAtTime(heldValue, t0);
  } catch {
    // Guard against closed/mocked contexts
  }
  return heldValue;
}

/**
 * Cancels scheduled future automation via `cancelAndHoldParam` and applies a clean
 * micro-ramp (`10–15ms` default, >= 6ms floor) to `target`.
 */
export function cancelAndRampTo(
  param: AudioParam,
  target: number,
  ctxNow: number,
  rampSec = DEFAULT_ANTI_CLICK_TAU_SEC,
  atTime?: number,
  knownValue?: number
): void {
  if (!Number.isFinite(target)) return;
  const safeNow = Number.isFinite(ctxNow) ? Math.max(0, ctxNow) : 0;
  const t0 = Number.isFinite(atTime) ? Math.max(safeNow, atTime as number) : safeNow;
  const dur = Math.max(MIN_LINEAR_RAMP_SEC, Number.isFinite(rampSec) ? rampSec : DEFAULT_ANTI_CLICK_TAU_SEC);
  cancelAndHoldParam(param, safeNow, t0, knownValue);
  try {
    param.linearRampToValueAtTime(target, t0 + dur);
  } catch {
    // Guard against closed/mocked contexts
  }
}

/**
 * Smoothly moves a live AudioParam toward `target` using an exponential micro-ramp
 * (`setTargetAtTime` with tau clamped to >= 5ms). Eliminates zipper noise & clicks.
 */
export function rampParamTarget(
  param: AudioParam,
  target: number,
  ctxNow: number,
  atTime?: number,
  tauSec = DEFAULT_ANTI_CLICK_TAU_SEC
): void {
  if (!Number.isFinite(target)) return;
  const safeNow = Number.isFinite(ctxNow) ? Math.max(0, ctxNow) : 0;
  const t = Number.isFinite(atTime) ? Math.max(safeNow, atTime as number) : safeNow;
  const safeTau = Math.max(
    MIN_ANTI_CLICK_TAU_SEC,
    Math.min(MAX_ANTI_CLICK_TAU_SEC, Number.isFinite(tauSec) ? tauSec : DEFAULT_ANTI_CLICK_TAU_SEC)
  );
  try {
    param.setTargetAtTime(target, t, safeTau);
  } catch {
    // Guard against closed/mocked contexts
  }
}

/**
 * Cancels future automation cleanly via cross-browser `cancelAndHoldParam`
 * and schedules an exact linear ramp over `durationSec` (>= 6ms).
 */
export function rampParamLinear(
  param: AudioParam,
  target: number,
  ctxNow: number,
  startTime?: number,
  durationSec = MIN_LINEAR_RAMP_SEC,
  knownValue?: number
): void {
  cancelAndRampTo(param, target, ctxNow, durationSec, startTime, knownValue);
}

/**
 * Schedules a linear ramp between explicit `[startTime, endTime]` timestamps from a known
 * `startValue` to `targetValue` with a strict minimum span (>= 6ms).
 */
export function scheduleLinearSegment(
  param: AudioParam,
  startValue: number,
  targetValue: number,
  ctxNow: number,
  startTime: number,
  endTime: number
): void {
  if (!Number.isFinite(startValue) || !Number.isFinite(targetValue)) return;
  const safeNow = Number.isFinite(ctxNow) ? Math.max(0, ctxNow) : 0;
  const t0 = Number.isFinite(startTime) ? Math.max(safeNow, startTime) : safeNow;
  const rawEnd = Number.isFinite(endTime) ? endTime : t0 + MIN_LINEAR_RAMP_SEC;
  const t1 = Math.max(t0 + MIN_LINEAR_RAMP_SEC, rawEnd);
  try {
    param.cancelScheduledValues(t0);
    param.setValueAtTime(startValue, t0);
    param.linearRampToValueAtTime(targetValue, t1);
  } catch {
    // Guard against closed/mocked contexts
  }
}

/**
 * Smoothly fades a playing AudioBufferSourceNode's envelope GainNode down to silence (>= 6ms),
 * stops the source after the ramp completes, explicitly nulls `src.buffer = null` & `src.onended = null`,
 * and guarantees both nodes disconnect cleanly so iOS Safari GC reclaims heavy WAV memory immediately.
 */
export function declickStopAndDisconnectVoice(
  src: AudioBufferSourceNode | null,
  envGain: GainNode | null,
  ctxNow: number,
  atTime?: number,
  fadeSec = 0.008
): void {
  if (!src) return;
  const safeNow = Number.isFinite(ctxNow) ? Math.max(0, ctxNow) : 0;
  const t = Number.isFinite(atTime) ? Math.max(safeNow, atTime as number) : safeNow;
  const safeFade = Math.max(MIN_LINEAR_RAMP_SEC, Math.min(0.025, Number.isFinite(fadeSec) ? fadeSec : 0.008));

  let disconnected = false;
  const cleanup = (): void => {
    if (disconnected) return;
    disconnected = true;
    src.onended = null;
    try {
      src.disconnect();
    } catch {
      // already disconnected
    }
    try {
      // Critical on iOS Safari: explicitly break AudioBuffer reference on finished voice
      // so 40+ MB decoded WAV PCM becomes immediately eligible for Jetsam GC.
      src.buffer = null;
    } catch {
      // Some strict implementations disallow mutating buffer after start; disconnect still releases node
    }
    if (envGain) {
      try {
        envGain.disconnect();
      } catch {
        // already disconnected
      }
    }
  };

  if (envGain) {
    try {
      cancelAndRampTo(envGain.gain, 0.0001, safeNow, safeFade, t);
      src.onended = cleanup;
      src.stop(t + safeFade + 0.003);
    } catch {
      try {
        src.stop();
      } catch {
        // already stopped
      }
      cleanup();
      return;
    }

    // Safety fallback if AudioContext suspends/interrupts before onended fires
    const fallbackMs = Math.max(40, Math.round((t - safeNow + safeFade + 0.06) * 1000));
    setTimeout(cleanup, fallbackMs);
  } else {
    try {
      src.stop(t);
    } catch {
      try {
        src.stop();
      } catch {
        // already stopped
      }
    }
    cleanup();
  }
}

/**
 * Safely disconnects a collection of AudioNodes without throwing on already-disconnected nodes.
 */
export function disconnectNodesSafe(nodes: Iterable<AudioNode | null | undefined>): void {
  for (const node of nodes) {
    if (!node) continue;
    try {
      node.disconnect();
    } catch {
      // ignore already disconnected node
    }
  }
}
