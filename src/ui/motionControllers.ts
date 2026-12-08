/**
 * 120 FPS GPU-Composited Motion & Zero-Reflow Pointer Controllers
 *
 * Designed for ProMotion 120Hz displays and iPad/iPhone touch surfaces:
 * - Animates strictly compositor-only properties (transform, opacity) via WAAPI
 * - Zero synchronous layout reflows (caches DOMRect once on pointerdown)
 * - Full prefers-reduced-motion compliance
 */

export function isReducedMotionPreferred(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
    return false;
  }
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

/**
 * Directional 130ms WAAPI page entrance without offsetWidth / display reflows.
 */
export function runDirectionalPageTransition(
  enteringEl: HTMLElement | null,
  direction: 1 | -1,
  previousAnim?: Animation | null
): Animation | null {
  previousAnim?.cancel();
  if (!enteringEl || isReducedMotionPreferred() || typeof enteringEl.animate !== 'function') {
    return null;
  }
  return enteringEl.animate(
    [
      {
        opacity: 0.25,
        transform: `translate3d(${direction * 16}px, 0, 0)`,
      },
      {
        opacity: 1,
        transform: 'translate3d(0, 0, 0)',
      },
    ],
    {
      duration: 130,
      easing: 'cubic-bezier(0.2, 0.8, 0.2, 1)',
      fill: 'none',
    }
  );
}

/**
 * Glides the Whisper Sidebar active hardware rail purely via GPU translate3d
 * (135ms WAAPI, zero top/margin layout animation).
 */
export function glideSidebarRail(
  railEl: HTMLElement | null,
  fromY: number,
  toY: number,
  previousAnim?: Animation | null
): Animation | null {
  previousAnim?.cancel();
  if (!railEl) return null;

  const targetTransform = `translate3d(0, ${toY}px, 0)`;
  if (
    isReducedMotionPreferred() ||
    typeof railEl.animate !== 'function' ||
    Math.abs(toY - fromY) < 0.5
  ) {
    railEl.style.transform = targetTransform;
    return null;
  }

  const anim = railEl.animate(
    [
      { transform: `translate3d(0, ${fromY}px, 0)` },
      { transform: targetTransform },
    ],
    {
      duration: 135,
      easing: 'cubic-bezier(0.2, 0.8, 0.2, 1)',
      fill: 'forwards',
    }
  );
  anim.onfinish = () => {
    railEl.style.transform = targetTransform;
    try {
      anim.cancel();
    } catch {
      // ignore
    }
  };
  return anim;
}

/**
 * Instant 60ms press compression + 115ms tactile release strictly on GPU transform.
 */
export function triggerTactilePress(el: HTMLElement, scale = 0.95): void {
  if (isReducedMotionPreferred() || typeof el.animate !== 'function') return;
  el.animate(
    [{ transform: 'scale(1)' }, { transform: `scale(${scale})` }],
    {
      duration: 60,
      easing: 'cubic-bezier(0.2, 0.8, 0.2, 1)',
      fill: 'forwards',
    }
  );
}

export function releaseTactilePress(el: HTMLElement, fromScale = 0.95): void {
  if (isReducedMotionPreferred() || typeof el.animate !== 'function') {
    el.style.transform = '';
    return;
  }
  const anim = el.animate(
    [{ transform: `scale(${fromScale})` }, { transform: 'scale(1)' }],
    {
      duration: 115,
      easing: 'cubic-bezier(0.2, 0.8, 0.2, 1)',
      fill: 'none',
    }
  );
  anim.onfinish = () => {
    el.style.transform = '';
  };
}

export interface CachedPointerSample {
  /** Normalized 0..1 X within cached DOMRect */
  nx: number;
  /** Normalized 0..1 Y within cached DOMRect (top=0, bottom=1) */
  ny: number;
  /** Inverted normalized 0..1 Y (bottom=0, top=1) */
  nyInv: number;
  /** Pixel delta since pointerdown */
  dx: number;
  dy: number;
  clientX: number;
  clientY: number;
  rect: DOMRect;
  event: PointerEvent;
}

export interface CachedPointerDragHandlers {
  onStart?: (sample: CachedPointerSample) => void;
  onMove?: (sample: CachedPointerSample) => void;
  onEnd?: (sample: CachedPointerSample) => void;
}

/**
 * Zero-Reflow Pointer Drag Controller:
 * Caches DOMRect once on pointerdown; computes normalized coordinates purely
 * via arithmetic on pointermove so rapid scratches/fader cuts never trigger layout.
 */
export function bindCachedPointerDrag(
  el: HTMLElement,
  handlers: CachedPointerDragHandlers
): void {
  let cachedRect: DOMRect | null = null;
  let startX = 0;
  let startY = 0;

  const makeSample = (e: PointerEvent, rect: DOMRect): CachedPointerSample => {
    const w = Math.max(1, rect.width);
    const h = Math.max(1, rect.height);
    const nx = Math.max(0, Math.min(1, (e.clientX - rect.left) / w));
    const ny = Math.max(0, Math.min(1, (e.clientY - rect.top) / h));
    return {
      nx,
      ny,
      nyInv: 1 - ny,
      dx: e.clientX - startX,
      dy: e.clientY - startY,
      clientX: e.clientX,
      clientY: e.clientY,
      rect,
      event: e,
    };
  };

  el.addEventListener('pointerdown', (e: PointerEvent) => {
    e.preventDefault();
    el.setPointerCapture(e.pointerId);
    cachedRect = el.getBoundingClientRect();
    startX = e.clientX;
    startY = e.clientY;
    handlers.onStart?.(makeSample(e, cachedRect));
  });

  el.addEventListener('pointermove', (e: PointerEvent) => {
    if (!cachedRect || !el.hasPointerCapture(e.pointerId)) return;
    handlers.onMove?.(makeSample(e, cachedRect));
  });

  const finish = (e: PointerEvent) => {
    if (!cachedRect) return;
    if (el.hasPointerCapture(e.pointerId)) {
      el.releasePointerCapture(e.pointerId);
    }
    const sample = makeSample(e, cachedRect);
    cachedRect = null;
    handlers.onEnd?.(sample);
  };

  el.addEventListener('pointerup', finish);
  el.addEventListener('pointercancel', finish);
}
