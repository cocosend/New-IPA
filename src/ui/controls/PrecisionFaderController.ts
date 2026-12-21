/**
 * ARTSS DJ CREATOR — Precision Multi-Touch Fader & Crossfader Controller (Step 11 of 15)
 *
 * Pure zero-React controller covering:
 *  - Vertical channel faders (`0..1`)
 *  - Vertical tempo / pitch sliders (`-1..+1` -> `±8% / ±16% / ±50%`)
 *  - Horizontal crossfader (`0..1`, optional center detent at `0.5`)
 *
 * Features:
 *  - Absolute or relative drag modes
 *  - Optional magnetic center detent (`detentRadius = 0.025` normalized) with Taptic tick
 *  - Optional double-tap reset to center (`<= 300 ms`, `< 12 px`)
 *  - Symmetric `beginContinuousControl` / `endContinuousControl` cleanup on `pointerup` & `pointercancel`
 */

import type { PointerControlId } from '../../contracts/ui';
import type { HapticsController } from '../input/HapticsController';
import type {
  MultiTouchManager,
  PointerEventLike,
  PointerSurfaceElementLike,
  SurfaceRectLike,
} from '../input/MultiTouchManager';

export type FaderOrientation = 'vertical' | 'horizontal';
export type FaderDragMode = 'absolute' | 'relative';
export type TempoRangePercent = 8 | 16 | 50;

export const DEFAULT_FADER_DETENT_RADIUS = 0.025;
const DOUBLE_TAP_WINDOW_MS = 300;
const DOUBLE_TAP_MAX_MOVE_PX = 12;

export interface PrecisionFaderOptions {
  readonly controlId: PointerControlId;
  readonly orientation: FaderOrientation;
  readonly min: number;
  readonly max: number;
  readonly initialValue: number;
  readonly dragMode?: FaderDragMode;
  /** For vertical faders: `true` (default) = UP increases value; `false` = CDJ tempo style (DOWN increases). */
  readonly invertVertical?: boolean;
  readonly centerValue?: number | null;
  /** Magnetic deadzone radius normalized to `[0..1]` track span (default `0.025`). */
  readonly detentRadius?: number;
  readonly doubleTapResetToCenter?: boolean;
  readonly multiTouch: MultiTouchManager;
  readonly haptics: HapticsController;
  readonly onChange: (value: number) => void;
  readonly onUserGestureUnlock?: () => void;
  readonly nowMs?: () => number;
}

function clamp(v: number, min: number, max: number): number {
  if (!Number.isFinite(v)) return min;
  if (v < min) return min;
  if (v > max) return max;
  return v;
}

function defaultNowMs(): number {
  if (typeof performance !== 'undefined' && typeof performance.now === 'function') {
    return performance.now();
  }
  return Date.now();
}

/**
 * Converts a normalized tempo slider value `[-1, +1]` to an audio playback ratio
 * for standard club tempo ranges (`±8%`, `±16%`, `±50%`).
 */
export function tempoNormalizedToRatio(
  normalized: number,
  rangePercent: TempoRangePercent
): number {
  const safeNorm = clamp(normalized, -1, 1);
  return 1 + safeNorm * (rangePercent / 100);
}

export class PrecisionFaderController {
  private readonly controlId: PointerControlId;
  private readonly orientation: FaderOrientation;
  private readonly min: number;
  private readonly max: number;
  private readonly span: number;
  private readonly dragMode: FaderDragMode;
  private readonly invertVertical: boolean;
  private readonly centerValue: number | null;
  private readonly detentSpanValue: number;
  private readonly doubleTapResetToCenter: boolean;
  private readonly multiTouch: MultiTouchManager;
  private readonly haptics: HapticsController;
  private readonly onChange: (value: number) => void;
  private readonly onUserGestureUnlock?: () => void;
  private readonly nowMs: () => number;

  private value: number;
  private detachSurface: (() => void) | null = null;
  private active = false;
  private wasDoubleTap = false;
  private startX = 0;
  private startY = 0;
  private startValue = 0;
  private maxMovePx = 0;
  private inCenterDetent = false;
  private lastTapMs = -Infinity;
  private lastTapX = 0;
  private lastTapY = 0;
  private disposed = false;

  constructor(options: PrecisionFaderOptions) {
    this.controlId = options.controlId;
    this.orientation = options.orientation;
    this.min = Number.isFinite(options.min) ? options.min : 0;
    this.max = Number.isFinite(options.max) && options.max > this.min ? options.max : this.min + 1;
    this.span = this.max - this.min;
    this.dragMode = options.dragMode ?? 'absolute';
    this.invertVertical = options.invertVertical ?? true;
    this.centerValue =
      options.centerValue !== undefined &&
      options.centerValue !== null &&
      Number.isFinite(options.centerValue)
        ? clamp(options.centerValue, this.min, this.max)
        : null;
    const normDetent =
      options.detentRadius !== undefined && Number.isFinite(options.detentRadius)
        ? Math.max(0, options.detentRadius)
        : DEFAULT_FADER_DETENT_RADIUS;
    this.detentSpanValue = normDetent * this.span;
    this.doubleTapResetToCenter = options.doubleTapResetToCenter ?? this.centerValue !== null;
    this.multiTouch = options.multiTouch;
    this.haptics = options.haptics;
    this.onChange = options.onChange;
    this.onUserGestureUnlock = options.onUserGestureUnlock;
    this.nowMs = options.nowMs ?? defaultNowMs;

    this.value = clamp(options.initialValue, this.min, this.max);
    this.inCenterDetent = this.isInsideDetent(this.value);
  }

  private resolveTimeMs(ev: PointerEventLike): number {
    if (typeof ev.timeStamp === 'number' && Number.isFinite(ev.timeStamp) && ev.timeStamp > 0) {
      return ev.timeStamp;
    }
    return this.nowMs();
  }

  private isInsideDetent(v: number): boolean {
    if (this.centerValue === null || this.detentSpanValue <= 0) return false;
    return Math.abs(v - this.centerValue) <= this.detentSpanValue;
  }

  private applyCandidateValue(raw: number): void {
    const clamped = clamp(raw, this.min, this.max);
    let applied = clamped;

    if (this.centerValue !== null && this.detentSpanValue > 0) {
      if (Math.abs(clamped - this.centerValue) <= this.detentSpanValue) {
        applied = this.centerValue;
        if (!this.inCenterDetent) {
          this.inCenterDetent = true;
          this.haptics.tickDetent(this.controlId);
        }
      } else {
        this.inCenterDetent = false;
      }
    }

    if (applied !== this.value) {
      this.value = applied;
      this.onChange(applied);
    }
  }

  private computeAbsoluteValue(ev: PointerEventLike, rect: SurfaceRectLike): number {
    if (this.orientation === 'horizontal') {
      const norm = clamp((ev.clientX - rect.left) / Math.max(1, rect.width), 0, 1);
      return this.min + norm * this.span;
    }
    const rawNorm = clamp((ev.clientY - rect.top) / Math.max(1, rect.height), 0, 1);
    const norm = this.invertVertical ? 1 - rawNorm : rawNorm;
    return this.min + norm * this.span;
  }

  private computeRelativeValue(ev: PointerEventLike, rect: SurfaceRectLike): number {
    if (this.orientation === 'horizontal') {
      const deltaNorm = (ev.clientX - this.startX) / Math.max(1, rect.width);
      return this.startValue + deltaNorm * this.span;
    }
    const dy = ev.clientY - this.startY;
    const deltaNorm = (this.invertVertical ? -dy : dy) / Math.max(1, rect.height);
    return this.startValue + deltaNorm * this.span;
  }

  public attach(element: PointerSurfaceElementLike): () => void {
    if (this.disposed) return () => {};
    this.detach();

    this.detachSurface = this.multiTouch.registerSurface(element, {
      controlId: this.controlId,
      singlePointerOnly: true,
      onDown: (ev, rect) => {
        if (this.disposed) return;
        this.onUserGestureUnlock?.();

        const now = this.resolveTimeMs(ev);
        const tapDist = Math.hypot(ev.clientX - this.lastTapX, ev.clientY - this.lastTapY);
        const isDoubleTap =
          this.doubleTapResetToCenter &&
          this.centerValue !== null &&
          now - this.lastTapMs <= DOUBLE_TAP_WINDOW_MS &&
          tapDist < DOUBLE_TAP_MAX_MOVE_PX;

        this.startX = ev.clientX;
        this.startY = ev.clientY;
        this.maxMovePx = 0;

        if (isDoubleTap && this.centerValue !== null) {
          this.active = false;
          this.wasDoubleTap = true;
          this.lastTapMs = -Infinity;
          this.inCenterDetent = true;
          this.value = this.centerValue;
          this.onChange(this.centerValue);
          this.haptics.pulseSoftUi();
          return;
        }

        this.active = true;
        this.wasDoubleTap = false;
        this.startValue = this.value;
        this.inCenterDetent = this.isInsideDetent(this.value);
        this.haptics.beginContinuousControl(this.controlId);

        if (this.dragMode === 'absolute') {
          this.applyCandidateValue(this.computeAbsoluteValue(ev, rect));
        }
      },

      onMove: (ev, rect) => {
        if (this.disposed || !this.active || this.wasDoubleTap) return;
        const dist = Math.hypot(ev.clientX - this.startX, ev.clientY - this.startY);
        if (dist > this.maxMovePx) {
          this.maxMovePx = dist;
        }

        const nextRaw =
          this.dragMode === 'absolute'
            ? this.computeAbsoluteValue(ev, rect)
            : this.computeRelativeValue(ev, rect);
        this.applyCandidateValue(nextRaw);
      },

      onUp: (ev) => {
        const wasContinuous = this.active;
        const wasDouble = this.wasDoubleTap;
        const moved = this.maxMovePx;

        this.active = false;
        this.wasDoubleTap = false;

        if (wasContinuous) {
          this.haptics.endContinuousControl(this.controlId);
        }

        if (!wasDouble && moved < DOUBLE_TAP_MAX_MOVE_PX) {
          this.lastTapMs = this.resolveTimeMs(ev);
          this.lastTapX = ev.clientX;
          this.lastTapY = ev.clientY;
        }
      },

      onCancel: () => {
        const wasContinuous = this.active;
        this.active = false;
        this.wasDoubleTap = false;
        if (wasContinuous) {
          this.haptics.endContinuousControl(this.controlId);
        }
      },
    });

    return () => this.detach();
  }

  public detach(): void {
    if (this.detachSurface) {
      const fn = this.detachSurface;
      this.detachSurface = null;
      fn();
    }
  }

  public getValue(): number {
    return this.value;
  }

  public setValue(next: number): void {
    if (this.disposed) return;
    this.value = clamp(next, this.min, this.max);
    this.inCenterDetent = this.isInsideDetent(this.value);
  }

  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.detach();
    if (this.active) {
      this.active = false;
      this.haptics.endContinuousControl(this.controlId);
    }
  }
}
