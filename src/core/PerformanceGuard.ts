/**
 * ARTSS DJ CREATOR — Unified High-Fluidity Performance Guard
 *
 * Single calibrated rendering profile engineered between Ultra visual fidelity
 * and Balanced thermal/CPU efficiency, biased toward silky-smooth 60 FPS motion
 * and 100% glitch-free AudioCore priority (Web Audio + Worker LookaheadScheduler).
 *
 * Zero per-frame heap allocations. Automatically pauses GPU painting when tab
 * is backgrounded while AudioCore & AutoMix continue uninterrupted.
 */

function detectIsMobileOrIos(): boolean {
  if (typeof navigator === 'undefined') return false;
  const ua = navigator.userAgent || '';
  const isIos =
    /iPad|iPhone|iPod/i.test(ua) ||
    (navigator.platform === 'MacIntel' && (navigator.maxTouchPoints ?? 0) > 1);
  const isAndroid = /Android/i.test(ua);
  const lowMem =
    typeof (navigator as Navigator & { deviceMemory?: number }).deviceMemory === 'number' &&
    ((navigator as Navigator & { deviceMemory?: number }).deviceMemory ?? 8) <= 4;
  return isIos || isAndroid || lowMem;
}

export class PerformanceGuard {
  public readonly isMobileDevice: boolean;
  public readonly maxDpr: number;
  public readonly enableBloom = true;
  public readonly enableSecondaryFx = false;
  public readonly waveformMaxWidth: number;
  public readonly uiSyncIntervalMs = 72;

  private backgrounded = false;
  private lastRafTimestampMs = 0;
  private frameStartPerfMs = 0;
  private ewmaFrameIntervalMs = 16.67;
  private ewmaWorkMs = 2.0;
  private frameCounter = 0;

  constructor() {
    this.isMobileDevice = detectIsMobileOrIos();
    // Tuned between Ultra & Balanced toward smoothness + audio stability:
    // crisp Retina clarity without wasteful 2.5x–3x overdraw fillrate
    this.maxDpr = this.isMobileDevice ? 1.75 : 2.0;
    this.waveformMaxWidth = this.isMobileDevice ? 1536 : 1800;
  }

  public isBackgrounded(): boolean {
    return this.backgrounded;
  }

  public get avgFrameIntervalMs(): number {
    return this.ewmaFrameIntervalMs;
  }

  public get avgRenderWorkMs(): number {
    return this.ewmaWorkMs;
  }

  public get estimatedFps(): number {
    return this.ewmaFrameIntervalMs > 0.5
      ? Math.min(120, Math.round(1000 / this.ewmaFrameIntervalMs))
      : 60;
  }

  public get frameIndex(): number {
    return this.frameCounter;
  }

  public shouldDrawJogRing(): boolean {
    return true;
  }

  public setBackgrounded(hidden: boolean): void {
    if (this.backgrounded === hidden) return;
    this.backgrounded = hidden;
    this.lastRafTimestampMs = 0;
  }

  /**
   * Called at the top of the rAF callback.
   * Skips all canvas/DOM work cleanly when backgrounded so audio keeps 100% priority.
   * Strictly zero heap allocations.
   */
  public beginFrame(nowMs: number): boolean {
    if (this.backgrounded) return false;

    if (this.lastRafTimestampMs > 0) {
      const rawDt = nowMs - this.lastRafTimestampMs;
      if (rawDt > 2 && rawDt < 250) {
        this.ewmaFrameIntervalMs = this.ewmaFrameIntervalMs * 0.9 + rawDt * 0.1;
      }
    }
    this.lastRafTimestampMs = nowMs;
    this.frameCounter = (this.frameCounter + 1) | 0;
    this.frameStartPerfMs = performance.now();
    return true;
  }

  /**
   * Called at the end of a rendered frame. Strictly zero heap allocations.
   */
  public endFrame(): void {
    const workMs = performance.now() - this.frameStartPerfMs;
    if (workMs >= 0 && workMs < 200) {
      this.ewmaWorkMs = this.ewmaWorkMs * 0.88 + workMs * 0.12;
    }
  }
}

export const performanceGuard = new PerformanceGuard();
