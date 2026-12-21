/**
 * ARTSS DJ CREATOR — Dual-Zone Capacitive Jog Wheel Controller (Step 11 of 15)
 *
 * Pure zero-React multi-touch controller for vinyl jog platters:
 *  - Inner capacitive platter (`r <= 0.78 * R`): Vinyl Touch / Scratch velocity derived
 *    from angular velocity `Δθ / Δt` relative to 33.33 RPM (`2π / 1.8 rad/s`)
 *  - Outer jog rim (`r > 0.78 * R`): Smooth ±6% Pitch Bend (`[-0.06, +0.06]`),
 *    instantly reset to `0` on `pointerup` or `pointercancel`
 *  - Exact `-π <-> +π` wraparound normalization (`normalizeAngleDelta`) with 0 jump spikes
 *  - Synchronous audio gesture unlock on `pointerdown`, ref-counted Taptic Engine haptics,
 *    Cue-point detent tick, and `DeckCanvasHost.setInteracting()` wake/sleep coupling
 */

import type { DeckId } from '../../contracts/audio';
import type { DeckChannel } from '../../audio/DeckChannel';
import type { HapticsController } from '../input/HapticsController';
import type {
  MultiTouchManager,
  PointerEventLike,
  PointerSurfaceElementLike,
  SurfaceRectLike,
} from '../input/MultiTouchManager';

export type JogTouchZone = 'platter' | 'bend_ring';

/** Radius threshold separating inner vinyl platter (<= 78%) from outer pitch-bend rim (> 78%). */
export const JOG_PLATTER_ZONE_RATIO = 0.78;

/** Maximum rim pitch-bend delta ratio (±6%). */
export const JOG_MAX_PITCH_BEND_RATIO = 0.06;

/** Nominal 33.33 RPM angular speed (`2π / 1.8 rad/s`). */
export const VINYL_NOMINAL_OMEGA_RAD_SEC = (Math.PI * 2) / 1.8;

const SCRATCH_VELOCITY_SMOOTHING = 0.45;
const MAX_SCRATCH_VELOCITY = 4.0;
const BEND_OMEGA_SENSITIVITY = 0.015;
const MIN_DT_SEC = 0.004;
const MAX_DT_SEC = 0.25;

export interface JogDeckTarget {
  applyPitchBend(deltaRatio: number): void;
  setScratchVelocity(velocity: number): void;
  releaseScratch?(): void;
  getTargetTempoRatio?(): number;
  getTrackTimeSec?(): number;
  getCuePointSec?(): number | null;
}

export interface JogCanvasHostLike {
  setInteracting(
    interacting: boolean,
    opts?: {
      readonly isTouchingPlatter?: boolean;
      readonly isRimBending?: boolean;
      readonly jogVisualOffsetRad?: number;
    }
  ): void;
}

export interface JogWheelControllerOptions {
  readonly deckId: DeckId;
  readonly deck: JogDeckTarget;
  readonly multiTouch: MultiTouchManager;
  readonly haptics: HapticsController;
  readonly canvasHost?: JogCanvasHostLike | null;
  readonly onUserGestureUnlock?: () => void;
  readonly nowMs?: () => number;
}

export interface JogWheelStateSnapshot {
  readonly activeZone: JogTouchZone | null;
  readonly isInteracting: boolean;
  readonly lastPitchBendRatio: number;
  readonly lastScratchVelocity: number;
  readonly visualOffsetRad: number;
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
 * Classifies a touch offset `(dx, dy)` from the jog wheel center into:
 *  - `'platter'` when `hypot(dx, dy) <= 0.78 * radiusPx`
 *  - `'bend_ring'` when `hypot(dx, dy) > 0.78 * radiusPx`
 */
export function classifyJogZone(dx: number, dy: number, radiusPx: number): JogTouchZone {
  if (!Number.isFinite(dx) || !Number.isFinite(dy) || !Number.isFinite(radiusPx) || radiusPx <= 0) {
    return 'platter';
  }
  const dist = Math.hypot(dx, dy);
  return dist <= radiusPx * JOG_PLATTER_ZONE_RATIO ? 'platter' : 'bend_ring';
}

/**
 * Computes shortest signed angular delta from `prevRad` to `nextRad` strictly inside `[-π, +π]`,
 * preventing 2π velocity spikes across the `-π <-> +π` discontinuity.
 */
export function normalizeAngleDelta(nextRad: number, prevRad: number): number {
  if (!Number.isFinite(nextRad) || !Number.isFinite(prevRad)) {
    return 0;
  }
  let delta = nextRad - prevRad;
  while (delta > Math.PI) delta -= Math.PI * 2;
  while (delta < -Math.PI) delta += Math.PI * 2;
  return delta;
}

/**
 * Adapts a Layer 1 `DeckChannel` (whose `applyPitchBend` expects a multiplicative factor
 * centered at `1.0`) to `JogDeckTarget` (which emits delta ratios in `[-0.06, +0.06]`).
 */
export function bindDeckChannelToJogTarget(deck: DeckChannel): JogDeckTarget {
  return {
    applyPitchBend(deltaRatio: number): void {
      const clampedDelta = clamp(deltaRatio, -JOG_MAX_PITCH_BEND_RATIO, JOG_MAX_PITCH_BEND_RATIO);
      deck.applyPitchBend(1 + clampedDelta);
    },
    setScratchVelocity(velocity: number): void {
      deck.setScratchVelocity(velocity);
    },
    releaseScratch(): void {
      deck.applyPitchBend(1.0);
      const state = deck.getTransportState();
      deck.setTempoRatio(1 + state.pitchPercent / 100);
    },
    getTargetTempoRatio(): number {
      return 1 + deck.getTransportState().pitchPercent / 100;
    },
    getTrackTimeSec(): number {
      return deck.getTransportState().currentTimeSec;
    },
    getCuePointSec(): number | null {
      return deck.getTransportState().hotCues[0] ?? null;
    },
  };
}

export class JogWheelController {
  private readonly controlId: `jog:${DeckId}`;
  private readonly deck: JogDeckTarget;
  private readonly multiTouch: MultiTouchManager;
  private readonly haptics: HapticsController;
  private readonly canvasHost: JogCanvasHostLike | null;
  private readonly onUserGestureUnlock?: () => void;
  private readonly nowMs: () => number;

  private detachSurface: (() => void) | null = null;
  private activeZone: JogTouchZone | null = null;
  private prevAngleRad = 0;
  private prevEventMs = 0;
  private smoothedScratchVel = 0;
  private lastPitchBendRatio = 0;
  private visualOffsetRad = 0;
  private lastObservedTrackSec: number | null = null;
  private disposed = false;

  constructor(options: JogWheelControllerOptions) {
    this.controlId = `jog:${options.deckId}`;
    this.deck = options.deck;
    this.multiTouch = options.multiTouch;
    this.haptics = options.haptics;
    this.canvasHost = options.canvasHost ?? null;
    this.onUserGestureUnlock = options.onUserGestureUnlock;
    this.nowMs = options.nowMs ?? defaultNowMs;
  }

  public attach(element: PointerSurfaceElementLike): () => void {
    if (this.disposed) return () => {};
    this.detach();

    this.detachSurface = this.multiTouch.registerSurface(element, {
      controlId: this.controlId,
      singlePointerOnly: true,
      onDown: (ev, rect) => this.handleDown(ev, rect),
      onMove: (ev, rect) => this.handleMove(ev, rect),
      onUp: () => this.handleRelease(),
      onCancel: () => this.handleRelease(),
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

  private resolveTimeMs(ev: PointerEventLike): number {
    if (typeof ev.timeStamp === 'number' && Number.isFinite(ev.timeStamp) && ev.timeStamp > 0) {
      return ev.timeStamp;
    }
    return this.nowMs();
  }

  private computeCenterOffset(
    ev: PointerEventLike,
    rect: SurfaceRectLike
  ): { readonly dx: number; readonly dy: number; readonly radiusPx: number } {
    const cx = rect.left + rect.width * 0.5;
    const cy = rect.top + rect.height * 0.5;
    const radiusPx = Math.max(1, Math.min(rect.width, rect.height) * 0.5);
    return {
      dx: ev.clientX - cx,
      dy: ev.clientY - cy,
      radiusPx,
    };
  }

  private handleDown(ev: PointerEventLike, rect: SurfaceRectLike): void {
    if (this.disposed) return;

    // Synchronous audio unlock in user gesture stack (critical for iOS Safari/WKWebView)
    this.onUserGestureUnlock?.();

    const { dx, dy, radiusPx } = this.computeCenterOffset(ev, rect);
    const zone = classifyJogZone(dx, dy, radiusPx);
    this.activeZone = zone;
    this.prevAngleRad = Math.atan2(dy, dx);
    this.prevEventMs = this.resolveTimeMs(ev);
    this.smoothedScratchVel = 0;
    this.lastPitchBendRatio = 0;
    this.lastObservedTrackSec = this.deck.getTrackTimeSec?.() ?? null;

    this.haptics.beginContinuousControl(this.controlId);
    this.canvasHost?.setInteracting(true, {
      isTouchingPlatter: zone === 'platter',
      isRimBending: zone === 'bend_ring',
      jogVisualOffsetRad: this.visualOffsetRad,
    });

    if (zone === 'platter') {
      // Capacitive vinyl touch immediately brakes platter to 0 velocity until finger moves
      this.deck.setScratchVelocity(0);
    }
  }

  private handleMove(ev: PointerEventLike, rect: SurfaceRectLike): void {
    if (this.disposed || this.activeZone === null) return;

    const { dx, dy } = this.computeCenterOffset(ev, rect);
    const nextAngleRad = Math.atan2(dy, dx);
    const deltaAngle = normalizeAngleDelta(nextAngleRad, this.prevAngleRad);
    const nowMs = this.resolveTimeMs(ev);
    const dtSec = clamp((nowMs - this.prevEventMs) / 1000, MIN_DT_SEC, MAX_DT_SEC);

    this.prevAngleRad = nextAngleRad;
    this.prevEventMs = nowMs;

    if (this.activeZone === 'bend_ring') {
      const omegaRadSec = deltaAngle / dtSec;
      const bendRatio = clamp(
        omegaRadSec * BEND_OMEGA_SENSITIVITY,
        -JOG_MAX_PITCH_BEND_RATIO,
        JOG_MAX_PITCH_BEND_RATIO
      );
      this.lastPitchBendRatio = bendRatio;
      this.deck.applyPitchBend(bendRatio);
      this.canvasHost?.setInteracting(true, {
        isTouchingPlatter: false,
        isRimBending: true,
        jogVisualOffsetRad: this.visualOffsetRad,
      });
      return;
    }

    // Inner capacitive platter: translate angular velocity relative to 33.33 RPM vinyl speed
    const rawVelocity = deltaAngle / dtSec / VINYL_NOMINAL_OMEGA_RAD_SEC;
    this.smoothedScratchVel = clamp(
      this.smoothedScratchVel * (1 - SCRATCH_VELOCITY_SMOOTHING) +
        rawVelocity * SCRATCH_VELOCITY_SMOOTHING,
      -MAX_SCRATCH_VELOCITY,
      MAX_SCRATCH_VELOCITY
    );
    this.visualOffsetRad += deltaAngle;

    this.deck.setScratchVelocity(this.smoothedScratchVel);
    this.canvasHost?.setInteracting(true, {
      isTouchingPlatter: true,
      isRimBending: false,
      jogVisualOffsetRad: this.visualOffsetRad,
    });

    // Trigger crisp Taptic detent when scrubbing across the deck's Cue point
    const cueSec = this.deck.getCuePointSec?.() ?? null;
    const currentTrackSec = this.deck.getTrackTimeSec?.() ?? null;
    if (
      cueSec !== null &&
      Number.isFinite(cueSec) &&
      currentTrackSec !== null &&
      this.lastObservedTrackSec !== null
    ) {
      const prevDiff = this.lastObservedTrackSec - cueSec;
      const currDiff = currentTrackSec - cueSec;
      if ((prevDiff < 0 && currDiff >= 0) || (prevDiff > 0 && currDiff <= 0)) {
        this.haptics.tickDetent(this.controlId);
      }
    }
    this.lastObservedTrackSec = currentTrackSec;
  }

  private handleRelease(): void {
    const zone = this.activeZone;
    if (zone === null) return;

    this.activeZone = null;
    this.lastPitchBendRatio = 0;
    this.smoothedScratchVel = 0;

    if (zone === 'bend_ring') {
      this.deck.applyPitchBend(0);
    } else {
      if (this.deck.releaseScratch) {
        this.deck.releaseScratch();
      } else {
        this.deck.setScratchVelocity(this.deck.getTargetTempoRatio?.() ?? 1.0);
      }
    }

    this.canvasHost?.setInteracting(false, {
      isTouchingPlatter: false,
      isRimBending: false,
      jogVisualOffsetRad: this.visualOffsetRad,
    });
    this.haptics.endContinuousControl(this.controlId);
  }

  public getState(): JogWheelStateSnapshot {
    return {
      activeZone: this.activeZone,
      isInteracting: this.activeZone !== null,
      lastPitchBendRatio: this.lastPitchBendRatio,
      lastScratchVelocity: this.smoothedScratchVel,
      visualOffsetRad: this.visualOffsetRad,
    };
  }

  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.detach();
    this.handleRelease();
  }
}
