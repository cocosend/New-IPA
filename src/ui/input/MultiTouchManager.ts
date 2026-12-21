/**
 * ARTSS DJ CREATOR — Zero-Latency 4+ Finger Multi-Touch Pointer Manager (Step 11 of 15)
 *
 * Isolates concurrent pointer interactions strictly by `pointerId` across all DJ controls
 * (jogs, faders, crossfader, EQ knobs, Kill buttons, phrase pads):
 *  - Strictly zero `click` listeners (`pointerdown`, `pointermove`, `pointerup`, `pointercancel`, `lostpointercapture`)
 *  - Safe `setPointerCapture` / `releasePointerCapture` wrapped in try/catch for iOS WKWebView
 *  - Idempotent termination: even if iOS fires both `pointercancel` and `lostpointercapture`
 *    for the same `pointerId`, `onCancel` executes strictly ONCE
 *  - `cancelAllActive()` cleanly aborts every active touch on app backgrounding / `visibilitychange`
 *  - Structural interfaces work natively with DOM `HTMLElement`/`PointerEvent` and headless Node tests
 */

import type { PointerControlId } from '../../contracts/ui';

export interface SurfaceRectLike {
  readonly left: number;
  readonly top: number;
  readonly width: number;
  readonly height: number;
}

export interface PointerEventLike {
  readonly pointerId: number;
  readonly clientX: number;
  readonly clientY: number;
  readonly timeStamp?: number;
  readonly pointerType?: string;
  readonly button?: number;
  preventDefault?: () => void;
}

export type PointerEventTypeName =
  | 'pointerdown'
  | 'pointermove'
  | 'pointerup'
  | 'pointercancel'
  | 'lostpointercapture';

export interface PointerSurfaceElementLike {
  addEventListener(
    type: PointerEventTypeName,
    listener: (ev: PointerEventLike) => void,
    options?: AddEventListenerOptions | boolean
  ): void;
  removeEventListener(
    type: PointerEventTypeName,
    listener: (ev: PointerEventLike) => void,
    options?: EventListenerOptions | boolean
  ): void;
  getBoundingClientRect(): SurfaceRectLike;
  setPointerCapture?(pointerId: number): void;
  releasePointerCapture?(pointerId: number): void;
}

export interface SurfaceRegistrationConfig {
  readonly controlId: PointerControlId;
  /** Default `true`: ignores a second simultaneous finger on the SAME control without blocking other controls. */
  readonly singlePointerOnly?: boolean;
  readonly onDown: (ev: PointerEventLike, rect: SurfaceRectLike) => void;
  readonly onMove?: (ev: PointerEventLike, rect: SurfaceRectLike) => void;
  readonly onUp?: (ev: PointerEventLike, rect: SurfaceRectLike) => void;
  readonly onCancel?: (ev: PointerEventLike | null, rect: SurfaceRectLike) => void;
}

interface ActivePointerBinding {
  readonly pointerId: number;
  readonly controlId: PointerControlId;
  readonly element: PointerSurfaceElementLike;
  readonly config: SurfaceRegistrationConfig;
  rect: SurfaceRectLike;
}

interface RegisteredSurfaceEntry {
  readonly element: PointerSurfaceElementLike;
  readonly config: SurfaceRegistrationConfig;
  readonly detach: () => void;
}

function safeRect(element: PointerSurfaceElementLike): SurfaceRectLike {
  try {
    const r = element.getBoundingClientRect();
    return {
      left: Number.isFinite(r.left) ? r.left : 0,
      top: Number.isFinite(r.top) ? r.top : 0,
      width: Number.isFinite(r.width) && r.width > 0 ? r.width : 1,
      height: Number.isFinite(r.height) && r.height > 0 ? r.height : 1,
    };
  } catch {
    return { left: 0, top: 0, width: 1, height: 1 };
  }
}

function safeCapturePointer(el: PointerSurfaceElementLike, pointerId: number): void {
  if (typeof el.setPointerCapture !== 'function') return;
  try {
    el.setPointerCapture(pointerId);
  } catch {
    // iOS WKWebView may reject synthetic or already-ended pointers safely
  }
}

function safeReleasePointer(el: PointerSurfaceElementLike, pointerId: number): void {
  if (typeof el.releasePointerCapture !== 'function') return;
  try {
    el.releasePointerCapture(pointerId);
  } catch {
    // Ignore when capture was already released by the OS
  }
}

export class MultiTouchManager {
  private readonly activeBindings = new Map<number, ActivePointerBinding>();
  private readonly surfaces = new Set<RegisteredSurfaceEntry>();
  private disposed = false;

  /**
   * Binds an interactive DJ surface to the isolated multi-touch pointer registry.
   * Returns a cleanup function that detaches listeners and cancels any active pointers on this surface.
   */
  public registerSurface(
    element: PointerSurfaceElementLike,
    config: SurfaceRegistrationConfig
  ): () => void {
    if (this.disposed) {
      return () => {};
    }

    const singlePointerOnly = config.singlePointerOnly ?? true;

    const onPointerDown = (ev: PointerEventLike): void => {
      if (this.disposed) return;
      if (typeof ev.button === 'number' && ev.button > 0) return;

      const pointerId = ev.pointerId;
      if (this.activeBindings.has(pointerId)) {
        return;
      }
      if (singlePointerOnly && this.isControlActive(config.controlId)) {
        return;
      }

      if (typeof ev.preventDefault === 'function') {
        try {
          ev.preventDefault();
        } catch {
          // Ignore passive listener edge cases
        }
      }

      safeCapturePointer(element, pointerId);
      const rect = safeRect(element);

      const binding: ActivePointerBinding = {
        pointerId,
        controlId: config.controlId,
        element,
        config,
        rect,
      };
      this.activeBindings.set(pointerId, binding);
      config.onDown(ev, rect);
    };

    const onPointerMove = (ev: PointerEventLike): void => {
      if (this.disposed) return;
      const binding = this.activeBindings.get(ev.pointerId);
      if (!binding || binding.element !== element) return;

      if (typeof ev.preventDefault === 'function') {
        try {
          ev.preventDefault();
        } catch {
          // Ignore passive listener edge cases
        }
      }

      binding.rect = safeRect(element);
      binding.config.onMove?.(ev, binding.rect);
    };

    const onPointerUp = (ev: PointerEventLike): void => {
      this.finishBinding(ev.pointerId, element, 'up', ev);
    };

    const onPointerCancel = (ev: PointerEventLike): void => {
      this.finishBinding(ev.pointerId, element, 'cancel', ev);
    };

    const onLostPointerCapture = (ev: PointerEventLike): void => {
      this.finishBinding(ev.pointerId, element, 'cancel', ev);
    };

    const passiveFalse: AddEventListenerOptions = { passive: false };
    element.addEventListener('pointerdown', onPointerDown, passiveFalse);
    element.addEventListener('pointermove', onPointerMove, passiveFalse);
    element.addEventListener('pointerup', onPointerUp);
    element.addEventListener('pointercancel', onPointerCancel);
    element.addEventListener('lostpointercapture', onLostPointerCapture);

    let unregistered = false;
    const detach = (): void => {
      if (unregistered) return;
      unregistered = true;

      element.removeEventListener('pointerdown', onPointerDown, passiveFalse);
      element.removeEventListener('pointermove', onPointerMove, passiveFalse);
      element.removeEventListener('pointerup', onPointerUp);
      element.removeEventListener('pointercancel', onPointerCancel);
      element.removeEventListener('lostpointercapture', onLostPointerCapture);

      // Cancel any active pointer currently owned by this element
      for (const binding of [...this.activeBindings.values()]) {
        if (binding.element === element) {
          this.finishBinding(binding.pointerId, element, 'cancel', null);
        }
      }
      this.surfaces.delete(entry);
    };

    const entry: RegisteredSurfaceEntry = { element, config, detach };
    this.surfaces.add(entry);
    return detach;
  }

  private finishBinding(
    pointerId: number,
    element: PointerSurfaceElementLike | null,
    kind: 'up' | 'cancel',
    ev: PointerEventLike | null
  ): void {
    const binding = this.activeBindings.get(pointerId);
    if (!binding) return;
    if (element !== null && binding.element !== element) return;

    // Delete BEFORE invoking callback so duplicate pointercancel + lostpointercapture is 100% idempotent
    this.activeBindings.delete(pointerId);
    safeReleasePointer(binding.element, pointerId);

    const rect = safeRect(binding.element);
    if (kind === 'up' && ev !== null) {
      binding.config.onUp?.(ev, rect);
    } else if (binding.config.onCancel) {
      binding.config.onCancel(ev, rect);
    } else if (ev !== null) {
      binding.config.onUp?.(ev, rect);
    }
  }

  /**
   * Emergency cancellation of ALL active touches (e.g. on `visibilitychange -> hidden`
   * or iOS audio interruption). Prevents stuck scratch velocity or held Gate pads.
   */
  public cancelAllActive(): void {
    const snapshot = [...this.activeBindings.values()];
    for (let i = 0; i < snapshot.length; i++) {
      const binding = snapshot[i];
      if (!binding) continue;
      this.finishBinding(binding.pointerId, binding.element, 'cancel', null);
    }
  }

  public getActivePointerCount(): number {
    return this.activeBindings.size;
  }

  public isControlActive(controlId: PointerControlId): boolean {
    for (const binding of this.activeBindings.values()) {
      if (binding.controlId === controlId) return true;
    }
    return false;
  }

  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.cancelAllActive();
    for (const entry of [...this.surfaces]) {
      entry.detach();
    }
    this.surfaces.clear();
    this.activeBindings.clear();
  }
}
