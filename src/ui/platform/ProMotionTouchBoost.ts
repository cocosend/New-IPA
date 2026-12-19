/**
 * ARTSS DJ CREATOR — App Store-Safe 120 Hz ProMotion Touch-Boost (Step 15)
 *
 * Uses strictly public web standards (ZERO private WebKit selectors):
 * 1. Activates ONLY when ALL conditions hold simultaneously:
 *    - `platformProfile.proMotionTouchBoostEligible === true` (strictly iPhone; false on iPad/Android/Desktop)
 *    - `performanceTier === 'ultra'`
 *    - `!document.hidden`
 *    - `activeTouchCount > 0` (active jog/waveform touch + brief inertia tail)
 * 2. Hidden 1x1 px smooth-scroll micro-trigger (opacity 0.001, pointer-events none, aria-hidden)
 *    signals iOS ProMotion cadence elevation strictly while touching.
 * 3. Safe `transferControlToOffscreen()` wrapper with transparent fallback to 2D Canvas context.
 * 4. Phase-synced half-frame guard prevents double-firing when the next rAF cycle
 *    already arrived before the dt/2 (~8.33 ms) intermediate tick.
 */

import type { PerformanceTier } from '../../core/PerformanceGuard';
import type { Overlay2DContextLike } from '../jog/JogWheelRenderer';

export interface OffscreenTransferResult {
  readonly ctx: Overlay2DContextLike | null;
  readonly offscreenActive: boolean;
  readonly offscreenCanvas: OffscreenCanvas | null;
}

/**
 * Attempts `canvas.transferControlToOffscreen()` on eligible iPhone ultra tier,
 * falling back transparently to standard `canvas.getContext('2d', { alpha: true })`.
 */
export function acquireJogCanvasContext(
  canvas: HTMLCanvasElement,
  allowOffscreen: boolean
): OffscreenTransferResult {
  if (allowOffscreen && typeof canvas.transferControlToOffscreen === 'function') {
    try {
      const offscreen = canvas.transferControlToOffscreen();
      const ctx = offscreen.getContext('2d', { alpha: true });
      if (ctx) {
        return {
          ctx: ctx as unknown as Overlay2DContextLike,
          offscreenActive: true,
          offscreenCanvas: offscreen,
        };
      }
    } catch {
      // Fallback transparently if transferControlToOffscreen is unsupported or already transferred
    }
  }
  const ctx = canvas.getContext('2d', { alpha: true });
  return {
    ctx: ctx as unknown as Overlay2DContextLike | null,
    offscreenActive: false,
    offscreenCanvas: null,
  };
}

export interface ProMotionBoostOptions {
  readonly eligible: boolean;
  readonly initialTier?: PerformanceTier;
  readonly initialHidden?: boolean;
  readonly mountMicroTrigger?: boolean;
  readonly onActiveChange?: (active: boolean) => void;
}

export class ProMotionTouchBoost {
  private readonly eligibleVal: boolean;
  private tierVal: PerformanceTier;
  private hiddenVal: boolean;
  private activeTouches = new Set<string>();
  private inertiaTailActive = false;
  private activeVal = false;
  private disposed = false;
  private readonly onActiveChange?: (active: boolean) => void;

  // Phase-synced half-frame cycle tracking (strictly prevents double-firing)
  private cycleToken = 0;
  private halfFrameConsumedToken = -1;
  private halfFrameCountVal = 0;

  // App Store-safe 1x1 hidden ProMotion micro-trigger scroller
  private triggerEl: HTMLDivElement | null = null;
  private triggerToggle = false;

  constructor(options: ProMotionBoostOptions) {
    this.eligibleVal = options.eligible;
    this.tierVal = options.initialTier ?? 'ultra';
    this.hiddenVal = options.initialHidden ?? false;
    this.onActiveChange = options.onActiveChange;

    if (options.mountMicroTrigger && options.eligible && typeof document !== 'undefined') {
      this.mountTriggerElement();
    }
  }

  public get eligible(): boolean {
    return this.eligibleVal;
  }

  public get isActive(): boolean {
    return this.activeVal;
  }

  public get activeTouchCount(): number {
    return this.activeTouches.size + (this.inertiaTailActive ? 1 : 0);
  }

  public get halfFrameTickCount(): number {
    return this.halfFrameCountVal;
  }

  public beginTouchBoost(source = 'touch'): void {
    if (this.disposed) return;
    this.activeTouches.add(source);
    this.recomputeActive();
  }

  public endTouchBoost(source = 'touch'): void {
    if (this.disposed) return;
    this.activeTouches.delete(source);
    this.recomputeActive();
  }

  public setInertiaTailActive(active: boolean): void {
    if (this.disposed || this.inertiaTailActive === active) return;
    this.inertiaTailActive = active;
    this.recomputeActive();
  }

  public setTier(tier: PerformanceTier): void {
    if (this.disposed || this.tierVal === tier) return;
    this.tierVal = tier;
    this.recomputeActive();
  }

  public setHidden(hidden: boolean): void {
    if (this.disposed || this.hiddenVal === hidden) return;
    this.hiddenVal = hidden;
    this.recomputeActive();
  }

  /**
   * Called at the start of every real rAF cycle.
   * Advances the cycle token so any stale queued half-frame tick is dropped immediately.
   */
  public notifyRafCycle(): number {
    this.cycleToken++;
    this.halfFrameConsumedToken = -1;
    if (this.activeVal && this.triggerEl) {
      this.triggerToggle = !this.triggerToggle;
      this.triggerEl.scrollTop = this.triggerToggle ? 1 : 0;
    }
    return this.cycleToken;
  }

  /**
   * Gates an intermediate half-frame tick so it runs AT MOST ONCE per rAF cycle
   * and NEVER if the boost deactivated or a newer rAF cycle already started.
   */
  public consumeHalfFrameTick(scheduledForCycle: number): boolean {
    if (this.disposed || !this.activeVal) return false;
    if (scheduledForCycle !== this.cycleToken) return false;
    if (this.halfFrameConsumedToken === scheduledForCycle) return false;
    this.halfFrameConsumedToken = scheduledForCycle;
    this.halfFrameCountVal++;
    return true;
  }

  private recomputeActive(): void {
    const shouldBeActive =
      !this.disposed &&
      this.eligibleVal &&
      this.tierVal === 'ultra' &&
      !this.hiddenVal &&
      this.activeTouchCount > 0;

    if (shouldBeActive === this.activeVal) return;
    this.activeVal = shouldBeActive;
    if (!shouldBeActive) {
      // Invalidate any pending half-frame tick immediately
      this.cycleToken++;
      this.halfFrameConsumedToken = -1;
      if (this.triggerEl) {
        this.triggerEl.style.display = 'none';
      }
    } else if (this.triggerEl) {
      this.triggerEl.style.display = 'block';
    }
    this.onActiveChange?.(shouldBeActive);
  }

  private mountTriggerElement(): void {
    if (this.triggerEl || typeof document === 'undefined' || !document.body) return;
    const outer = document.createElement('div');
    outer.setAttribute('aria-hidden', 'true');
    outer.style.position = 'fixed';
    outer.style.top = '0';
    outer.style.left = '0';
    outer.style.width = '1px';
    outer.style.height = '1px';
    outer.style.opacity = '0.001';
    outer.style.overflow = 'hidden';
    outer.style.pointerEvents = 'none';
    outer.style.zIndex = '-1';
    outer.style.display = 'none';

    const inner = document.createElement('div');
    inner.style.width = '1px';
    inner.style.height = '4px';
    outer.appendChild(inner);
    document.body.appendChild(outer);
    this.triggerEl = outer;
  }

  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.activeTouches.clear();
    this.inertiaTailActive = false;
    const wasActive = this.activeVal;
    this.activeVal = false;
    this.cycleToken++;
    this.halfFrameConsumedToken = -1;
    if (this.triggerEl) {
      this.triggerEl.remove();
      this.triggerEl = null;
    }
    if (wasActive) {
      this.onActiveChange?.(false);
    }
  }
}
