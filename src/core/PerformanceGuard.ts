/**
 * ARTSS DJ CREATOR — Automatic Adaptive Performance Guard (EMA + Hysteresis)
 *
 * Calibrated for silky-smooth 60 FPS motion with 100% glitch-free AudioCore priority.
 * Runs fully automatically (no manual 3-mode FPS switcher UI):
 * - Tracks EMA frame interval & JS/Canvas render work time with zero heap allocations.
 * - Uses asymmetric hysteresis (24 sustained slow frames to step down; 90 sustained smooth
 *   frames to step back up) so single GC/load spikes NEVER cause tier oscillation.
 * - Adapts ONLY visual load (`maxDpr`, `enableBloom`, `uiSyncIntervalMs`, `shouldDrawJogRing()`),
 *   never touching AudioCore or LookaheadScheduler timing.
 */

export type PerformanceTier = 'ultra' | 'balanced' | 'eco';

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

const DOWNGRADE_STREAK_REQUIRED = 24;
const UPGRADE_STREAK_REQUIRED = 90;

export class PerformanceGuard {
  public readonly isMobileDevice: boolean;
  public readonly enableSecondaryFx = false;
  public readonly waveformMaxWidth: number;

  private currentTier: PerformanceTier = 'ultra';
  private backgrounded = false;
  private lastRafTimestampMs = 0;
  private frameStartPerfMs = 0;
  private ewmaFrameIntervalMs = 16.67;
  private ewmaWorkMs = 2.0;
  private frameCounter = 0;
  private slowStreak = 0;
  private smoothStreak = 0;
  private waveformSurfaceCount = 0;
  private visibleSurfaceCountVal = 0;
  private domWritesPerSecVal = 0;

  constructor(forceMobile?: boolean) {
    this.isMobileDevice = forceMobile ?? detectIsMobileOrIos();
    this.waveformMaxWidth = this.isMobileDevice ? 1536 : 1800;
  }

  public get tier(): PerformanceTier {
    return this.currentTier;
  }

  /**
   * Step 8 Hard DPR Caps:
   * - ultra: <= 2.0 (1.75 on mobile/iOS to avoid 3x Retina GPU overdraw)
   * - balanced: <= 1.5
   * - eco: <= 1.0
   */
  public get maxDpr(): number {
    if (this.currentTier === 'eco') {
      return 1.0;
    }
    if (this.currentTier === 'balanced') {
      return 1.5;
    }
    return this.isMobileDevice ? 1.75 : 2.0;
  }

  public get activeDpr(): number {
    const rawDpr =
      typeof window !== 'undefined' && Number.isFinite(window.devicePixelRatio) && window.devicePixelRatio > 0
        ? window.devicePixelRatio
        : 1;
    return Number(Math.min(rawDpr, this.maxDpr).toFixed(2));
  }

  public get enableBloom(): boolean {
    return this.currentTier !== 'eco';
  }

  /**
   * Physics / Spectral layer cadence (30–60fps adapted by PerformanceGuard):
   * - ultra: ~60fps (16ms)
   * - balanced: ~45fps (22ms)
   * - eco: ~30fps (33ms)
   */
  public get physicsIntervalMs(): number {
    if (this.currentTier === 'eco') return 33;
    if (this.currentTier === 'balanced') return 22;
    return 16;
  }

  /**
   * DOM Telemetry Layer cadence (strictly <= 15 Hz):
   * - ultra: 68ms (~14.7 Hz)
   * - balanced: 88ms (~11.4 Hz)
   * - eco: 115ms (~8.7 Hz)
   */
  public get uiSyncIntervalMs(): number {
    if (this.currentTier === 'eco') return 115;
    if (this.currentTier === 'balanced') return 88;
    return 68;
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

  public get renderWorkMs(): number {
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

  public get activeWaveformSurfaces(): number {
    return this.waveformSurfaceCount;
  }

  public setActiveWaveformSurfaceCount(count: number): void {
    this.waveformSurfaceCount = Math.max(0, count | 0);
  }

  public get domWritesPerSec(): number {
    return this.domWritesPerSecVal;
  }

  public setDomWritesPerSec(writesPerSec: number): void {
    this.domWritesPerSecVal = Math.max(0, Math.round(writesPerSec));
  }

  public get visibleSurfaceCount(): number {
    return this.visibleSurfaceCountVal;
  }

  public setVisibleSurfaceCount(count: number): void {
    this.visibleSurfaceCountVal = Math.max(0, count | 0);
  }

  public shouldDrawJogRing(): boolean {
    if (this.currentTier === 'eco') {
      return (this.frameCounter & 1) === 0;
    }
    return true;
  }

  public setBackgrounded(hidden: boolean): void {
    if (this.backgrounded === hidden) return;
    this.backgrounded = hidden;
    this.lastRafTimestampMs = 0;
    this.slowStreak = 0;
    this.smoothStreak = 0;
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
    this.evaluateHysteresis();
  }

  /**
   * Deterministic test helper to feed frame interval & work samples directly into EMA + hysteresis.
   */
  public recordSampleForTest(frameIntervalMs: number, workMs: number): PerformanceTier {
    if (Number.isFinite(frameIntervalMs) && frameIntervalMs > 2 && frameIntervalMs < 250) {
      this.ewmaFrameIntervalMs = this.ewmaFrameIntervalMs * 0.9 + frameIntervalMs * 0.1;
    }
    if (Number.isFinite(workMs) && workMs >= 0 && workMs < 200) {
      this.ewmaWorkMs = this.ewmaWorkMs * 0.88 + workMs * 0.12;
    }
    this.frameCounter = (this.frameCounter + 1) | 0;
    this.evaluateHysteresis();
    return this.currentTier;
  }

  private evaluateHysteresis(): void {
    const dt = this.ewmaFrameIntervalMs;
    const work = this.ewmaWorkMs;

    if (this.currentTier === 'ultra') {
      if (dt > 22.0 || work > 9.5) {
        this.slowStreak++;
        this.smoothStreak = 0;
        if (this.slowStreak >= DOWNGRADE_STREAK_REQUIRED) {
          this.currentTier = 'balanced';
          this.slowStreak = 0;
        }
      } else {
        this.slowStreak = this.slowStreak > 0 ? this.slowStreak - 1 : 0;
      }
      return;
    }

    if (this.currentTier === 'balanced') {
      if (dt > 28.0 || work > 13.5) {
        this.slowStreak++;
        this.smoothStreak = 0;
        if (this.slowStreak >= DOWNGRADE_STREAK_REQUIRED) {
          this.currentTier = 'eco';
          this.slowStreak = 0;
        }
      } else if (dt < 18.0 && work < 5.0) {
        this.smoothStreak++;
        this.slowStreak = 0;
        if (this.smoothStreak >= UPGRADE_STREAK_REQUIRED) {
          this.currentTier = 'ultra';
          this.smoothStreak = 0;
        }
      } else {
        this.slowStreak = this.slowStreak > 0 ? this.slowStreak - 1 : 0;
        this.smoothStreak = this.smoothStreak > 0 ? this.smoothStreak - 1 : 0;
      }
      return;
    }

    // Current tier: 'eco'
    if (dt < 19.5 && work < 6.0) {
      this.smoothStreak++;
      if (this.smoothStreak >= UPGRADE_STREAK_REQUIRED) {
        this.currentTier = 'balanced';
        this.smoothStreak = 0;
      }
    } else {
      this.smoothStreak = this.smoothStreak > 0 ? this.smoothStreak - 1 : 0;
    }
  }
}

export const performanceGuard = new PerformanceGuard();
