/**
 * ARTSS DJ CREATOR — Centralized Single-rAF RenderScheduler (Step 8: VisualLayer V2)
 *
 * Architectural contract:
 * 1. Single centralized `requestAnimationFrame` owner across the entire application.
 * 2. Strict 3-tier update-frequency separation:
 *    - Audio-Clock Interpolated Layer (60/120fps): playhead, waveform scroll, Phase Meter, platter angle.
 *    - Physics / Spectral Layer (30–60fps, adapted by PerformanceGuard): springs, ambient glow, deck palette handoff.
 *    - DOM Telemetry Layer (<= 10–15 Hz + dirty diffing): BPM, countdown, timers, badges (0 redundant DOM writes).
 * 3. Automatic render freeze for hidden tabs (`document.hidden`), closed drawers/sheets, and offscreen
 *    elements (`IntersectionObserver`).
 * 4. Complete deterministic `dispose()` releasing rAF, IntersectionObserver, and listeners.
 */

import { performanceGuard } from '../core/PerformanceGuard';
import type { ProMotionTouchBoost } from './platform/ProMotionTouchBoost';

export interface RenderFrameContext {
  readonly nowMs: number;
  readonly dtSec: number;
  readonly runPhysicsLayer: boolean;
  readonly runDomTelemetryLayer: boolean;
}

export interface RenderSchedulerCallbacks {
  /** 60/120fps audio-clock interpolated visual pass (playhead, waveforms, phase meter, jogs). */
  onAudioInterpolatedFrame: (ctx: RenderFrameContext) => void;
  /** Optional intermediate half-frame pass (~8.33ms) strictly during iPhone ultra ProMotion touch-boost. */
  onHalfFrame?: (nowMs: number) => void;
  /** 30–60fps physical smoothing & spectral glow layer (adapted by PerformanceGuard). */
  onPhysicsFrame?: (ctx: RenderFrameContext) => void;
  /** <= 10–15Hz diffed DOM telemetry sync (text, timers, badges, fader readouts). */
  onDomTelemetryFrame?: (ctx: RenderFrameContext) => void;
}

export interface RenderSchedulerPlatform {
  requestFrame?: (cb: (nowMs: number) => void) => number;
  cancelFrame?: (id: number) => void;
  now?: () => number;
  observeDocumentVisibility?: boolean;
}

/**
 * Lightweight diff-checked DOM telemetry writer.
 * Eliminates redundant layout/style recalculations and feeds exact `domWritesPerSec`
 * metrics to PerformanceGuard / engine.getDiagnostics().
 */
export class DomTelemetryDiff {
  private readonly textCache = new Map<string, string>();
  private readonly propCache = new Map<string, string>();
  private readonly attrCache = new Map<string, string>();
  private readonly classCache = new Map<string, boolean>();
  private writesThisSecond = 0;
  private windowStartMs = 0;
  private lastWritesPerSec = 0;

  public get domWritesPerSec(): number {
    return this.lastWritesPerSec;
  }

  public tickWindow(nowMs: number): number {
    if (this.windowStartMs === 0) {
      this.windowStartMs = nowMs;
      return this.lastWritesPerSec;
    }
    const elapsed = nowMs - this.windowStartMs;
    if (elapsed >= 1000) {
      this.lastWritesPerSec = Math.round((this.writesThisSecond * 1000) / elapsed);
      this.writesThisSecond = 0;
      this.windowStartMs = nowMs;
      performanceGuard.setDomWritesPerSec(this.lastWritesPerSec);
    }
    return this.lastWritesPerSec;
  }

  public recordExternalWrite(count = 1): void {
    this.writesThisSecond += count;
  }

  public setText(key: string, el: { textContent: string | null } | null, value: string): boolean {
    if (!el) return false;
    if (this.textCache.get(key) === value && el.textContent === value) {
      return false;
    }
    this.textCache.set(key, value);
    if (el.textContent !== value) {
      el.textContent = value;
      this.writesThisSecond += 1;
      return true;
    }
    return false;
  }

  public setStyleProperty(
    key: string,
    el: { style: { setProperty: (name: string, value: string) => void } } | null,
    propName: string,
    value: string
  ): boolean {
    if (!el) return false;
    if (this.propCache.get(key) === value) return false;
    this.propCache.set(key, value);
    el.style.setProperty(propName, value);
    this.writesThisSecond += 1;
    return true;
  }

  public setAttribute(
    key: string,
    el: { setAttribute: (name: string, value: string) => void } | null,
    attrName: string,
    value: string
  ): boolean {
    if (!el) return false;
    if (this.attrCache.get(key) === value) return false;
    this.attrCache.set(key, value);
    el.setAttribute(attrName, value);
    this.writesThisSecond += 1;
    return true;
  }

  public toggleClass(
    key: string,
    el: { classList: { toggle: (token: string, force?: boolean) => boolean } } | null,
    className: string,
    active: boolean
  ): boolean {
    if (!el) return false;
    if (this.classCache.get(key) === active) return false;
    this.classCache.set(key, active);
    el.classList.toggle(className, active);
    this.writesThisSecond += 1;
    return true;
  }

  public clear(): void {
    this.textCache.clear();
    this.propCache.clear();
    this.attrCache.clear();
    this.classCache.clear();
    this.writesThisSecond = 0;
    this.windowStartMs = 0;
    this.lastWritesPerSec = 0;
  }
}

export class RenderScheduler {
  private readonly callbacks: RenderSchedulerCallbacks;
  private readonly reqFrame: (cb: (nowMs: number) => void) => number;
  private readonly cancelFrameFn: (id: number) => void;
  private readonly nowFn: () => number;

  private rafId: number | null = null;
  private disposed = false;
  private paused = false;
  private tabHidden = false;

  private lastFrameMs = 0;
  private lastPhysicsMs = 0;
  private lastDomMs = 0;
  private domDirty = true;

  private postFrameQueue: (() => void)[] = [];
  private readonly ctxScratch: {
    nowMs: number;
    dtSec: number;
    runPhysicsLayer: boolean;
    runDomTelemetryLayer: boolean;
  } = {
    nowMs: 0,
    dtSec: 1 / 60,
    runPhysicsLayer: false,
    runDomTelemetryLayer: false,
  };

  // Visibility registry backed by IntersectionObserver (zero offscreen GPU work)
  private intersectionObserver: IntersectionObserver | null = null;
  private readonly elementToKey = new Map<Element, string>();
  private readonly keyToElement = new Map<string, Element>();
  private readonly visibleByKey = new Map<string, boolean>();
  private readonly visibilityHandler: (() => void) | null = null;

  // Phase-synced ProMotion half-frame intermediate tick (zero extra rAF owners)
  private proMotionBoost: ProMotionTouchBoost | null = null;
  private halfFrameTimer: ReturnType<typeof setTimeout> | null = null;
  private halfFrameChannel: MessageChannel | null = null;
  private pendingHalfFrameToken = -1;

  public readonly domDiff = new DomTelemetryDiff();

  constructor(callbacks: RenderSchedulerCallbacks, platform: RenderSchedulerPlatform = {}) {
    this.callbacks = callbacks;
    this.reqFrame =
      platform.requestFrame ??
      ((cb) => window.requestAnimationFrame(cb));
    this.cancelFrameFn =
      platform.cancelFrame ??
      ((id) => window.cancelAnimationFrame(id));
    this.nowFn =
      platform.now ??
      (() => (typeof performance !== 'undefined' ? performance.now() : Date.now()));

    if (typeof IntersectionObserver !== 'undefined') {
      this.intersectionObserver = new IntersectionObserver(
        (entries) => {
          for (let i = 0; i < entries.length; i++) {
            const entry = entries[i];
            const key = this.elementToKey.get(entry.target);
            if (key !== undefined) {
              this.visibleByKey.set(key, entry.isIntersecting && entry.intersectionRatio > 0);
            }
          }
          this.syncVisibleSurfaceMetric();
        },
        { threshold: 0.01 }
      );
    }

    const shouldObserveDoc = platform.observeDocumentVisibility ?? typeof document !== 'undefined';
    if (shouldObserveDoc && typeof document !== 'undefined') {
      this.tabHidden = document.hidden;
      const onVis = () => {
        this.setTabHidden(document.hidden);
      };
      this.visibilityHandler = onVis;
      document.addEventListener('visibilitychange', onVis);
    }
  }

  public get isRunning(): boolean {
    return this.rafId !== null && !this.disposed;
  }

  public get isDisposed(): boolean {
    return this.disposed;
  }

  public get isPaused(): boolean {
    return this.paused || this.tabHidden;
  }

  /**
   * Mark DOM telemetry dirty so the next frame refreshes DOM (still subject to diff checks).
   */
  public markDomDirty(): void {
    this.domDirty = true;
  }

  public attachProMotionBoost(boost: ProMotionTouchBoost | null): void {
    this.proMotionBoost = boost;
    if (!boost) {
      this.cancelHalfFrame();
    } else {
      boost.setHidden(this.tabHidden);
    }
  }

  /**
   * Schedule a one-shot callback inside the single centralized rAF pump
   * (replaces ad-hoc `requestAnimationFrame(() => ...)` calls across UI modules).
   */
  public schedulePostFrame(fn: () => void): void {
    if (this.disposed) return;
    this.postFrameQueue.push(fn);
    if (!this.isPaused && this.rafId === null) {
      this.scheduleNext();
    }
  }

  /**
   * Register a canvas or panel element for automatic offscreen sleep via IntersectionObserver.
   */
  public observeSurface(key: string, el: Element | null): void {
    if (this.disposed) return;
    const prev = this.keyToElement.get(key);
    if (prev && prev !== el) {
      this.intersectionObserver?.unobserve(prev);
      this.elementToKey.delete(prev);
      this.keyToElement.delete(key);
    }
    if (!el) {
      this.visibleByKey.delete(key);
      this.syncVisibleSurfaceMetric();
      return;
    }
    this.keyToElement.set(key, el);
    this.elementToKey.set(el, key);
    // Default visible until observer reports offscreen
    if (!this.visibleByKey.has(key)) {
      this.visibleByKey.set(key, true);
    }
    this.intersectionObserver?.observe(el);
    this.syncVisibleSurfaceMetric();
  }

  /**
   * Manually override a surface's visibility (e.g., closed drawer/sheet or headless tests).
   */
  public setSurfaceVisible(key: string, visible: boolean): void {
    if (this.disposed) return;
    this.visibleByKey.set(key, visible);
    this.syncVisibleSurfaceMetric();
  }

  /**
   * Returns false if the tab is hidden or the surface has been marked offscreen/hidden.
   */
  public isSurfaceVisible(key: string): boolean {
    if (this.tabHidden || this.paused) return false;
    const val = this.visibleByKey.get(key);
    return val === undefined ? true : val;
  }

  public clearObservedSurfaces(): void {
    if (this.intersectionObserver) {
      for (const el of this.keyToElement.values()) {
        this.intersectionObserver.unobserve(el);
      }
    }
    this.elementToKey.clear();
    this.keyToElement.clear();
    this.visibleByKey.clear();
    this.syncVisibleSurfaceMetric();
  }

  public start(): void {
    if (this.disposed) return;
    this.paused = false;
    if (!this.tabHidden && this.rafId === null) {
      this.lastFrameMs = this.nowFn();
      this.scheduleNext();
    }
  }

  public setPaused(paused: boolean): void {
    if (this.disposed || this.paused === paused) return;
    this.paused = paused;
    if (paused) {
      this.cancelPending();
    } else if (!this.tabHidden) {
      this.domDirty = true;
      this.lastFrameMs = this.nowFn();
      this.scheduleNext();
    }
  }

  public setTabHidden(hidden: boolean): void {
    if (this.disposed || this.tabHidden === hidden) return;
    this.tabHidden = hidden;
    this.proMotionBoost?.setHidden(hidden);
    if (hidden) {
      this.cancelPending();
    } else if (!this.paused) {
      this.domDirty = true;
      this.lastFrameMs = this.nowFn();
      this.scheduleNext();
    }
  }

  private cancelHalfFrame(): void {
    if (this.halfFrameTimer !== null) {
      clearTimeout(this.halfFrameTimer);
      this.halfFrameTimer = null;
    }
    this.pendingHalfFrameToken = -1;
  }

  private ensureHalfFrameChannel(): MessageChannel | null {
    if (this.halfFrameChannel) return this.halfFrameChannel;
    if (typeof MessageChannel === 'undefined') return null;
    const ch = new MessageChannel();
    ch.port1.onmessage = () => {
      const token = this.pendingHalfFrameToken;
      this.pendingHalfFrameToken = -1;
      if (this.disposed || this.paused || this.tabHidden || token < 0) return;
      const boost = this.proMotionBoost;
      if (!boost || !boost.consumeHalfFrameTick(token)) return;
      this.callbacks.onHalfFrame?.(this.nowFn());
    };
    this.halfFrameChannel = ch;
    return ch;
  }

  private scheduleHalfFrameIfBoosted(cycleToken: number, dtMs: number): void {
    const boost = this.proMotionBoost;
    if (!boost || !boost.isActive || !this.callbacks.onHalfFrame) return;
    this.cancelHalfFrame();
    const halfMs = Math.max(4, Math.min(9.5, (dtMs > 0 ? dtMs : 16.67) * 0.5));
    this.pendingHalfFrameToken = cycleToken;
    this.halfFrameTimer = setTimeout(() => {
      this.halfFrameTimer = null;
      if (this.disposed || this.paused || this.tabHidden) return;
      const ch = this.ensureHalfFrameChannel();
      if (ch) {
        ch.port2.postMessage(cycleToken);
      } else if (this.proMotionBoost?.consumeHalfFrameTick(cycleToken)) {
        this.pendingHalfFrameToken = -1;
        this.callbacks.onHalfFrame?.(this.nowFn());
      }
    }, halfMs);
  }

  private cancelPending(): void {
    this.cancelHalfFrame();
    if (this.rafId !== null) {
      this.cancelFrameFn(this.rafId);
      this.rafId = null;
    }
  }

  private scheduleNext(): void {
    if (this.disposed || this.paused || this.tabHidden || this.rafId !== null) return;
    this.rafId = this.reqFrame(this.boundTick);
  }

  private readonly boundTick = (nowMs: number): void => {
    this.rafId = null;
    this.cancelHalfFrame();
    if (this.disposed || this.paused || this.tabHidden) return;
    const cycleToken = this.proMotionBoost ? this.proMotionBoost.notifyRafCycle() : 0;

    // Drain any queued one-shot layout callbacks on this exact rAF boundary
    if (this.postFrameQueue.length > 0) {
      const batch = this.postFrameQueue;
      this.postFrameQueue = [];
      for (let i = 0; i < batch.length; i++) {
        batch[i]();
      }
    }

    if (performanceGuard.beginFrame(nowMs)) {
      const dtMs = this.lastFrameMs > 0 ? nowMs - this.lastFrameMs : 16.67;
      this.lastFrameMs = nowMs;
      const dtSec = dtMs < 1 ? 0.001 : dtMs > 66 ? 0.066 : dtMs * 0.001;

      const physicsInterval = performanceGuard.physicsIntervalMs;
      const runPhysicsLayer =
        this.lastPhysicsMs === 0 ||
        physicsInterval <= 0 ||
        nowMs - this.lastPhysicsMs >= physicsInterval;
      if (runPhysicsLayer) {
        this.lastPhysicsMs = nowMs;
      }

      // Enforce <= 15Hz DOM Telemetry cadence (uiSyncIntervalMs >= 68ms)
      const domInterval = Math.max(67, performanceGuard.uiSyncIntervalMs);
      const runDomTelemetryLayer =
        this.domDirty ||
        this.lastDomMs === 0 ||
        nowMs - this.lastDomMs >= domInterval;
      if (runDomTelemetryLayer) {
        this.domDirty = false;
        this.lastDomMs = nowMs;
      }

      this.ctxScratch.nowMs = nowMs;
      this.ctxScratch.dtSec = dtSec;
      this.ctxScratch.runPhysicsLayer = runPhysicsLayer;
      this.ctxScratch.runDomTelemetryLayer = runDomTelemetryLayer;

      // Layer 1: 60/120fps Audio-Clock Interpolated Layer
      this.callbacks.onAudioInterpolatedFrame(this.ctxScratch);

      // Layer 2: 30–60fps Physical Smoothing / Spectral Glow Layer
      if (runPhysicsLayer && this.callbacks.onPhysicsFrame) {
        this.callbacks.onPhysicsFrame(this.ctxScratch);
      }

      // Layer 3: <= 10–15Hz Diff-Checked DOM Telemetry Layer
      if (runDomTelemetryLayer && this.callbacks.onDomTelemetryFrame) {
        this.callbacks.onDomTelemetryFrame(this.ctxScratch);
      }

      this.domDiff.tickWindow(nowMs);
      performanceGuard.endFrame();
      this.scheduleHalfFrameIfBoosted(cycleToken, dtMs);
    }

    this.scheduleNext();
  };

  private syncVisibleSurfaceMetric(): void {
    let count = 0;
    for (const v of this.visibleByKey.values()) {
      if (v) count += 1;
    }
    performanceGuard.setVisibleSurfaceCount(count);
  }

  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.cancelPending();
    this.postFrameQueue.length = 0;
    if (this.intersectionObserver) {
      this.intersectionObserver.disconnect();
      this.intersectionObserver = null;
    }
    this.elementToKey.clear();
    this.keyToElement.clear();
    this.visibleByKey.clear();
    if (this.visibilityHandler && typeof document !== 'undefined') {
      document.removeEventListener('visibilitychange', this.visibilityHandler);
    }
    this.domDiff.clear();
    if (this.halfFrameChannel) {
      this.halfFrameChannel.port1.onmessage = null;
      this.halfFrameChannel.port1.close();
      this.halfFrameChannel.port2.close();
      this.halfFrameChannel = null;
    }
    this.proMotionBoost = null;
    performanceGuard.setVisibleSurfaceCount(0);
    performanceGuard.setDomWritesPerSec(0);
  }
}
