/**
 * 120 FPS GPU-Composited Motion & Zero-Reflow Pointer Controllers
 *
 * Designed for ProMotion 120Hz displays and iPad/iPhone touch surfaces:
 * - Animates strictly compositor-only properties (transform, opacity) via WAAPI
 * - Zero synchronous layout reflows (caches DOMRect once on pointerdown)
 * - Full prefers-reduced-motion compliance
 */

export const EASE = {
  outQuint: 'cubic-bezier(0.22, 1, 0.36, 1)',
  spring: 'cubic-bezier(0.34, 1.56, 0.64, 1)',
  standard: 'cubic-bezier(0.2, 0.8, 0.2, 1)',
} as const;

export const MOTION = {
  pressIn: { duration: 60, easing: EASE.standard },
  pressOut: { duration: 115, easing: EASE.spring },
  ui: { duration: 130, easing: EASE.standard },
  page: { duration: 220, easing: EASE.outQuint },
  accent: { duration: 220, easing: EASE.standard },
  ambient: { duration: 320, easing: EASE.outQuint },
} as const;

export function isReducedMotionPreferred(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
    return false;
  }
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

export const prefersReducedMotion = isReducedMotionPreferred;

/**
 * Unified WAAPI tactile press/release (60ms press-in / 115ms spring release).
 */
export function animatePress(el: HTMLElement, down: boolean, scale = 0.95): Animation | null {
  if (prefersReducedMotion() || typeof el.animate !== 'function') {
    el.style.transform = '';
    return null;
  }
  if (down) {
    return el.animate(
      [{ transform: 'scale(1)' }, { transform: `scale(${scale})` }],
      { ...MOTION.pressIn, fill: 'forwards' }
    );
  }
  const anim = el.animate(
    [{ transform: `scale(${scale})` }, { transform: 'scale(1)' }],
    { ...MOTION.pressOut, fill: 'none' }
  );
  anim.onfinish = () => {
    el.style.transform = '';
  };
  return anim;
}

/**
 * 220ms directional WAAPI page entrance without layout reflows.
 */
export function animatePageIn(
  el: HTMLElement | null,
  sign: -1 | 1,
  previousAnim?: Animation | null
): Animation | null {
  previousAnim?.cancel();
  if (!el || prefersReducedMotion() || typeof el.animate !== 'function') {
    return null;
  }
  return el.animate(
    [
      { opacity: 0.25, transform: `translate3d(${16 * sign}px, 0, 0)` },
      { opacity: 1, transform: 'translate3d(0, 0, 0)' },
    ],
    {
      ...MOTION.page,
      fill: 'none',
    }
  );
}

/**
 * Directional WAAPI page entrance (alias used by SpectralCockpitUI).
 */
export function runDirectionalPageTransition(
  enteringEl: HTMLElement | null,
  direction: 1 | -1,
  previousAnim?: Animation | null
): Animation | null {
  return animatePageIn(enteringEl, direction, previousAnim);
}

/**
 * Glides the active navigation indicator purely via GPU translate3d (135ms).
 */
export function animateIndicator(
  el: HTMLElement | null,
  y: number,
  fromY = y,
  previousAnim?: Animation | null
): Animation | null {
  return glideSidebarRail(el, fromY, y, previousAnim);
}

/**
 * Triggers smooth 220ms @property --accent-page CSS migration on root.
 */
export function animateAccentChange(root: HTMLElement, color: string): void {
  root.style.setProperty('--accent-page', color);
}

/**
 * Zero-Reflow FLIP transition for layout switches (e.g., [Pads | Steps] toggle in Groove).
 * 1. First: read DOMRect before state change
 * 2. Last: mutate DOM & read DOMRect after
 * 3. Invert + 4. Play: animate delta via WAAPI transform (220ms --ease-out-quint)
 */
export function runFlipTransition(
  el: HTMLElement | null,
  mutateDom: () => void
): Animation | null {
  if (!el || prefersReducedMotion() || typeof el.animate !== 'function') {
    mutateDom();
    return null;
  }
  const first = el.getBoundingClientRect();
  mutateDom();
  const last = el.getBoundingClientRect();
  const dx = first.left - last.left;
  const dy = first.top - last.top;
  const sx = last.width > 0 ? first.width / last.width : 1;
  const sy = last.height > 0 ? first.height / last.height : 1;
  if (Math.abs(dx) < 0.5 && Math.abs(dy) < 0.5 && Math.abs(sx - 1) < 0.01 && Math.abs(sy - 1) < 0.01) {
    return null;
  }
  return el.animate(
    [
      {
        transformOrigin: 'top left',
        transform: `translate3d(${dx}px, ${dy}px, 0) scale(${sx}, ${sy})`,
      },
      {
        transformOrigin: 'top left',
        transform: 'translate3d(0, 0, 0) scale(1, 1)',
      },
    ],
    {
      ...MOTION.page,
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
      easing: EASE.outQuint,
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
  animatePress(el, true, scale);
}

export function releaseTactilePress(el: HTMLElement, fromScale = 0.95): void {
  animatePress(el, false, fromScale);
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
