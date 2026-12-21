/**
 * ARTSS DJ CREATOR — 3-Band LR4 Isolator EQ & Instant Kill Controller (Step 11 of 15)
 *
 * Pure zero-React multi-touch controller for `Lr4IsolatorNode`:
 *  - Vertical rotary drag: 140 px full travel `-1..+1` (`deltaKnob = -dy / 70`)
 *  - Magnetic center deadzone (`±0.03`): snaps strictly to `0.0` with single Taptic detent tick
 *  - Double-tap reset (`<= 300 ms`, `< 12 px`): instantly resets band to `0.0` + soft haptic
 *  - Instant KILL buttons (`high` / `mid` / `low`): fire strictly on `pointerdown` (0 ms click delay)
 *    with synchronous audio gesture unlock, 10 ms Hann ramp, and `HEAVY` Taptic impact
 *  - ISO (`-∞ dB`) / EQ (`-26 dB`) mode toggle strictly on `pointerdown`
 */

import type { DeckId, EqBand, EqMode } from '../../contracts/audio';
import type { HapticsController } from '../input/HapticsController';
import type {
  MultiTouchManager,
  PointerEventLike,
  PointerSurfaceElementLike,
} from '../input/MultiTouchManager';

export const EQ_DRAG_RANGE_PX = 140;
export const EQ_CENTER_DETENT_RADIUS = 0.03;
export const EQ_DOUBLE_TAP_WINDOW_MS = 300;
export const EQ_DOUBLE_TAP_MAX_MOVE_PX = 12;

export interface IsolatorEqTarget {
  setBandKnob(band: EqBand, knob: number): void;
  setKill(band: EqBand, killed: boolean): void;
  setMode(mode: EqMode): void;
  getState(): {
    readonly mode: EqMode;
    readonly knobs: Readonly<Record<EqBand, number>>;
    readonly kills: Readonly<Record<EqBand, boolean>>;
  };
}

export interface IsolatorEqControllerOptions {
  readonly deckId: DeckId;
  readonly isolator: IsolatorEqTarget;
  readonly multiTouch: MultiTouchManager;
  readonly haptics: HapticsController;
  readonly onUserGestureUnlock?: () => void;
  readonly onStateChange?: () => void;
  readonly nowMs?: () => number;
}

interface BandDragState {
  active: boolean;
  wasDoubleTap: boolean;
  startX: number;
  startY: number;
  startKnob: number;
  maxMovePx: number;
  inCenterDetent: boolean;
  lastTapMs: number;
  lastTapX: number;
  lastTapY: number;
}

function clamp(v: number, min: number, max: number): number {
  if (!Number.isFinite(v)) return 0;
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

function createBandDragState(): BandDragState {
  return {
    active: false,
    wasDoubleTap: false,
    startX: 0,
    startY: 0,
    startKnob: 0,
    maxMovePx: 0,
    inCenterDetent: true,
    lastTapMs: -Infinity,
    lastTapX: 0,
    lastTapY: 0,
  };
}

export class IsolatorEqController {
  private readonly deckId: DeckId;
  private readonly isolator: IsolatorEqTarget;
  private readonly multiTouch: MultiTouchManager;
  private readonly haptics: HapticsController;
  private readonly onUserGestureUnlock?: () => void;
  private readonly onStateChange?: () => void;
  private readonly nowMs: () => number;

  private readonly bandStates: Record<EqBand, BandDragState> = {
    high: createBandDragState(),
    mid: createBandDragState(),
    low: createBandDragState(),
  };
  private readonly detachers = new Set<() => void>();
  private disposed = false;

  constructor(options: IsolatorEqControllerOptions) {
    this.deckId = options.deckId;
    this.isolator = options.isolator;
    this.multiTouch = options.multiTouch;
    this.haptics = options.haptics;
    this.onUserGestureUnlock = options.onUserGestureUnlock;
    this.onStateChange = options.onStateChange;
    this.nowMs = options.nowMs ?? defaultNowMs;
  }

  private resolveTimeMs(ev: PointerEventLike): number {
    if (typeof ev.timeStamp === 'number' && Number.isFinite(ev.timeStamp) && ev.timeStamp > 0) {
      return ev.timeStamp;
    }
    return this.nowMs();
  }

  /**
   * Binds a vertical rotary knob element for `high` | `mid` | `low`.
   */
  public bindBandKnob(band: EqBand, element: PointerSurfaceElementLike): () => void {
    if (this.disposed) return () => {};
    const controlId = `eq:${this.deckId}:${band}` as const;
    const drag = this.bandStates[band];

    const detach = this.multiTouch.registerSurface(element, {
      controlId,
      singlePointerOnly: true,
      onDown: (ev) => {
        if (this.disposed) return;
        this.onUserGestureUnlock?.();

        const now = this.resolveTimeMs(ev);
        const tapDist = Math.hypot(ev.clientX - drag.lastTapX, ev.clientY - drag.lastTapY);
        const isDoubleTap =
          now - drag.lastTapMs <= EQ_DOUBLE_TAP_WINDOW_MS &&
          tapDist < EQ_DOUBLE_TAP_MAX_MOVE_PX;

        drag.startX = ev.clientX;
        drag.startY = ev.clientY;
        drag.maxMovePx = 0;

        if (isDoubleTap) {
          drag.active = false;
          drag.wasDoubleTap = true;
          drag.lastTapMs = -Infinity;
          drag.inCenterDetent = true;
          this.isolator.setBandKnob(band, 0);
          this.haptics.pulseSoftUi();
          this.onStateChange?.();
          return;
        }

        const currentKnob = this.isolator.getState().knobs[band];
        drag.active = true;
        drag.wasDoubleTap = false;
        drag.startKnob = currentKnob;
        drag.inCenterDetent = Math.abs(currentKnob) <= EQ_CENTER_DETENT_RADIUS;
        this.haptics.beginContinuousControl(controlId);
      },

      onMove: (ev) => {
        if (this.disposed || !drag.active || drag.wasDoubleTap) return;

        const dx = ev.clientX - drag.startX;
        const dy = ev.clientY - drag.startY;
        const dist = Math.hypot(dx, dy);
        if (dist > drag.maxMovePx) {
          drag.maxMovePx = dist;
        }

        // 140 px full travel (-1 .. +1) => deltaKnob = -dy / 70
        const deltaKnob = -dy / (EQ_DRAG_RANGE_PX * 0.5);
        const rawKnob = clamp(drag.startKnob + deltaKnob, -1, 1);

        let appliedKnob: number;
        if (Math.abs(rawKnob) <= EQ_CENTER_DETENT_RADIUS) {
          appliedKnob = 0;
          if (!drag.inCenterDetent) {
            drag.inCenterDetent = true;
            this.haptics.tickDetent(controlId);
          }
        } else {
          drag.inCenterDetent = false;
          appliedKnob = rawKnob;
        }

        this.isolator.setBandKnob(band, appliedKnob);
        this.onStateChange?.();
      },

      onUp: (ev) => {
        const wasContinuous = drag.active;
        const wasDouble = drag.wasDoubleTap;
        const moved = drag.maxMovePx;

        drag.active = false;
        drag.wasDoubleTap = false;

        if (wasContinuous) {
          this.haptics.endContinuousControl(controlId);
        }

        if (!wasDouble && moved < EQ_DOUBLE_TAP_MAX_MOVE_PX) {
          drag.lastTapMs = this.resolveTimeMs(ev);
          drag.lastTapX = ev.clientX;
          drag.lastTapY = ev.clientY;
        }
      },

      onCancel: () => {
        const wasContinuous = drag.active;
        drag.active = false;
        drag.wasDoubleTap = false;
        if (wasContinuous) {
          this.haptics.endContinuousControl(controlId);
        }
      },
    });

    this.detachers.add(detach);
    return () => {
      detach();
      this.detachers.delete(detach);
    };
  }

  /**
   * Binds an instant KILL button strictly on `pointerdown` (0 ms click delay).
   */
  public bindKillButton(band: EqBand, element: PointerSurfaceElementLike): () => void {
    if (this.disposed) return () => {};
    const controlId = `eq-kill:${this.deckId}:${band}` as const;

    const detach = this.multiTouch.registerSurface(element, {
      controlId,
      singlePointerOnly: false,
      onDown: () => {
        if (this.disposed) return;
        this.onUserGestureUnlock?.();
        const nextKilled = !this.isolator.getState().kills[band];
        this.isolator.setKill(band, nextKilled);
        this.haptics.pulseHardKillOrDrop();
        this.onStateChange?.();
      },
    });

    this.detachers.add(detach);
    return () => {
      detach();
      this.detachers.delete(detach);
    };
  }

  /**
   * Binds the ISO (-∞ dB) / EQ (-26 dB) mode toggle strictly on `pointerdown`.
   */
  public bindModeToggle(element: PointerSurfaceElementLike): () => void {
    if (this.disposed) return () => {};
    const controlId = `eq-mode:${this.deckId}` as const;

    const detach = this.multiTouch.registerSurface(element, {
      controlId,
      singlePointerOnly: false,
      onDown: () => {
        if (this.disposed) return;
        this.onUserGestureUnlock?.();
        const current = this.isolator.getState().mode;
        const next: EqMode = current === 'isolator' ? 'eq' : 'isolator';
        this.isolator.setMode(next);
        this.haptics.pulseSoftUi();
        this.onStateChange?.();
      },
    });

    this.detachers.add(detach);
    return () => {
      detach();
      this.detachers.delete(detach);
    };
  }

  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    for (const detach of [...this.detachers]) {
      detach();
    }
    this.detachers.clear();
  }
}
