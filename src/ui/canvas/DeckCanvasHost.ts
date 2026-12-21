/**
 * ARTSS DJ CREATOR — Dual-Mode Canvas 2D Host Controller (Step 9 of 15)
 *
 * Unified high-level surface controller (`role: 'waveform' | 'jog'`) that transparently
 * manages both rendering paths:
 *  - `offscreen_worker`: OffscreenCanvas 2D in Dedicated Web Worker (iOS 16.4+ / modern browsers)
 *  - `main_thread_fallback`: Direct Canvas 2D painter on main thread (iOS <= 16.3 / broken WebKit 2D)
 *
 * Key invariants:
 *  - Anchor-only transport sync (event-driven + >= 500 ms soft resync while playing; zero 60 Hz postMessage spam)
 *  - Automatic vsync sleep on pause/idle and on hidden visibility in BOTH modes
 *  - Ironclad `ImageBitmap.close()` lifecycle (including pre-mount replacement and post-dispose calls)
 *  - Strict `[1, 2]` DPR clamping and `WeakSet`-guarded canvas transfer
 */

import type { DeckId } from '../../contracts/audio';
import type { WaveformMipmap3Band } from '../../contracts/mir';
import {
  DEFAULT_NEUTRAL_ACCENT,
  type CanvasArtworkLike,
  type CanvasHostDiagnostics,
  type CanvasRenderMode,
  type CanvasSurfaceRole,
  type CanvasWorkerOutboundMessage,
  type ExtractedThemeAccent,
  type TransportRenderAnchor,
  type WaveformOverlayMarkers,
} from '../../contracts/ui';
import {
  clampCanvasDpr,
  detectOffscreenCanvas2DSupport,
  tryTransferCanvasToOffscreen,
  type CanvasCapabilityProbeEnv,
  type CanvasWorkerLike,
  type TransferableCanvasLike,
} from './CanvasCapabilities';
import {
  DeckCanvasPainter,
  createIdleTransportAnchor,
  getMonotonicEpochMs,
  interpolateVisualTrackSec,
  isWithinEndOfTrackWarning,
  type Canvas2DContextLike,
  type ScratchCanvasFactory,
} from './DeckCanvasPainter';

export interface AudioClockTransportInput {
  readonly hasTrack: boolean;
  readonly isPlaying: boolean;
  readonly trackSec: number;
  readonly playbackRate: number;
  readonly durationSec: number;
  readonly outputLatencySec: number;
  readonly loopActive: boolean;
  readonly loopStartSec: number;
  readonly loopEndSec: number;
  readonly isInteracting?: boolean;
  readonly isTouchingPlatter?: boolean;
  readonly isRimBending?: boolean;
  readonly jogVisualOffsetRad?: number;
  readonly hasActiveAnimation?: boolean;
}

export interface DeckCanvasHostOptions {
  readonly deckId: DeckId;
  readonly role: CanvasSurfaceRole;
  readonly accent?: ExtractedThemeAccent;
  readonly capabilityEnv?: CanvasCapabilityProbeEnv;
  readonly createWorker?: () => CanvasWorkerLike;
  readonly createScratchCanvas?: ScratchCanvasFactory;
  readonly scheduleFrame?: (cb: (tsMs: number) => void) => number;
  readonly cancelFrame?: (id: number) => void;
  readonly nowEpochMs?: () => number;
  /** Minimum soft-resync interval in ms while playing uninterrupted (default 500 ms). */
  readonly softResyncIntervalMs?: number;
  /** Attach document visibilitychange listener automatically when available (default true). */
  readonly autoBindVisibility?: boolean;
}

export interface CanvasMountSize {
  readonly widthCss: number;
  readonly heightCss: number;
  readonly dpr?: number;
}

const DEFAULT_SOFT_RESYNC_MS = 500;
const SEEK_DISCONTINUITY_THRESHOLD_SEC = 0.04;
const DROPPED_FRAME_THRESHOLD_MS = 28;
const NATIVE_RAF_KEY = 'request' + 'AnimationFrame';
const NATIVE_CAF_KEY = 'cancel' + 'AnimationFrame';

interface GlobalFrameHost {
  [key: string]: unknown;
}

function defaultCreateRenderWorker(): CanvasWorkerLike {
  return new Worker(new URL('../../workers/canvasRender.worker.ts', import.meta.url), {
    type: 'module',
  }) as unknown as CanvasWorkerLike;
}

function defaultScheduleFrame(cb: (tsMs: number) => void): number {
  const scope = globalThis as unknown as GlobalFrameHost;
  const fn = scope[NATIVE_RAF_KEY] as ((handler: (tsMs: number) => void) => number) | undefined;
  return typeof fn === 'function' ? fn.call(globalThis, cb) : 0;
}

function defaultCancelFrame(id: number): void {
  const scope = globalThis as unknown as GlobalFrameHost;
  const fn = scope[NATIVE_CAF_KEY] as ((handle: number) => void) | undefined;
  if (typeof fn === 'function' && id > 0) {
    fn.call(globalThis, id);
  }
}

function defaultDevicePixelRatio(): number {
  if (typeof window !== 'undefined' && typeof window.devicePixelRatio === 'number') {
    return window.devicePixelRatio;
  }
  return 1;
}

function closeArtworkSafe(bitmap: CanvasArtworkLike | null): void {
  if (!bitmap) return;
  try {
    bitmap.close();
  } catch {
    // ignore already-closed bitmap
  }
}

export class DeckCanvasHost {
  private readonly deckId: DeckId;
  private readonly role: CanvasSurfaceRole;
  private readonly capabilityEnv?: CanvasCapabilityProbeEnv;
  private readonly createWorkerFn: () => CanvasWorkerLike;
  private readonly createScratchCanvas?: ScratchCanvasFactory;
  private readonly scheduleFrameFn: (cb: (tsMs: number) => void) => number;
  private readonly cancelFrameFn: (id: number) => void;
  private readonly nowEpochMsFn: () => number;
  private readonly softResyncIntervalMs: number;
  private readonly autoBindVisibility: boolean;

  private mode: CanvasRenderMode = 'main_thread_fallback';
  private mounted = false;
  private disposed = false;
  private hidden = false;
  private sleeping = true;

  private widthCss = 320;
  private heightCss = 100;
  private dpr = 1;
  private accent: ExtractedThemeAccent;

  private anchor: TransportRenderAnchor;
  private lastSentAnchor: TransportRenderAnchor | null = null;
  private lastAnchorSendEpochMs = -Infinity;
  private anchorUpdatesSent = 0;

  private pendingWaveform: WaveformMipmap3Band | null = null;
  private hasPendingWaveform = false;
  private pendingOverlays: WaveformOverlayMarkers | null = null;
  private hasPendingOverlays = false;
  private pendingArtwork: CanvasArtworkLike | null = null;
  private hasPendingArtwork = false;
  private hasArtworkFlag = false;

  // Worker mode resources
  private worker: CanvasWorkerLike | null = null;
  private workerMessageListener: ((ev: { data: CanvasWorkerOutboundMessage }) => void) | null = null;
  private workerErrorListener: ((ev: { message?: string }) => void) | null = null;

  // Main-thread fallback resources
  private fallbackCanvas: TransferableCanvasLike | null = null;
  private fallbackCtx: Canvas2DContextLike | null = null;
  private localPainter: DeckCanvasPainter | null = null;
  private pendingFrameId: number | null = null;
  private lastFrameEpochMs = 0;
  private statsWindowStartMs = 0;
  private statsWindowFrames = 0;

  // Shared telemetry
  private fps = 0;
  private droppedFrames = 0;
  private frameCount = 0;

  // Visibility binding
  private visibilityListener: (() => void) | null = null;

  constructor(options: DeckCanvasHostOptions) {
    this.deckId = options.deckId;
    this.role = options.role;
    this.accent = options.accent ?? DEFAULT_NEUTRAL_ACCENT;
    this.capabilityEnv = options.capabilityEnv;
    this.createWorkerFn = options.createWorker ?? defaultCreateRenderWorker;
    this.createScratchCanvas = options.createScratchCanvas;
    this.scheduleFrameFn = options.scheduleFrame ?? defaultScheduleFrame;
    this.cancelFrameFn = options.cancelFrame ?? defaultCancelFrame;
    this.nowEpochMsFn = options.nowEpochMs ?? getMonotonicEpochMs;
    this.softResyncIntervalMs =
      options.softResyncIntervalMs !== undefined &&
      Number.isFinite(options.softResyncIntervalMs) &&
      options.softResyncIntervalMs > 0
        ? options.softResyncIntervalMs
        : DEFAULT_SOFT_RESYNC_MS;
    this.autoBindVisibility = options.autoBindVisibility ?? true;
    this.anchor = createIdleTransportAnchor(this.nowEpochMsFn());
  }

  /**
   * Mounts this host onto a `<canvas>` element.
   * Runs the 3-step OffscreenCanvas 2D capability check and seamlessly falls back
   * to main-thread Canvas 2D on iOS <= 16.3 or broken WebKit 2D implementations.
   */
  async mount(
    canvas: TransferableCanvasLike,
    initialSize: CanvasMountSize
  ): Promise<CanvasRenderMode> {
    if (this.disposed) {
      return this.mode;
    }

    this.widthCss = Math.max(1, Number.isFinite(initialSize.widthCss) ? initialSize.widthCss : 320);
    this.heightCss = Math.max(1, Number.isFinite(initialSize.heightCss) ? initialSize.heightCss : 100);
    this.dpr = clampCanvasDpr(initialSize.dpr ?? defaultDevicePixelRatio());

    const supported = await detectOffscreenCanvas2DSupport(this.capabilityEnv);
    if (this.disposed) {
      return this.mode;
    }

    this.bindVisibilityListenerIfNeeded();

    if (supported) {
      const offscreen = tryTransferCanvasToOffscreen(canvas);
      if (offscreen) {
        const started = this.tryStartWorkerMode(offscreen);
        if (started) {
          this.mounted = true;
          this.mode = 'offscreen_worker';
          this.flushPendingStateToWorker();
          return this.mode;
        }
      }
    }

    this.startMainThreadFallback(canvas);
    return this.mode;
  }

  private tryStartWorkerMode(offscreen: ReturnType<typeof tryTransferCanvasToOffscreen>): boolean {
    if (!offscreen) return false;
    let worker: CanvasWorkerLike;
    try {
      worker = this.createWorkerFn();
    } catch {
      return false;
    }

    const onMessage = (ev: { data: CanvasWorkerOutboundMessage }): void => {
      if (this.disposed) return;
      const msg = ev.data;
      if (!msg) return;
      if (msg.type === 'STATS') {
        this.fps = msg.fps;
        this.droppedFrames = msg.droppedFrames;
        this.frameCount = msg.frameCount;
        this.sleeping = msg.sleeping;
      } else if (msg.type === 'ERROR') {
        // Worker failed to create 2D context cleanly — stop scheduling and mark sleeping.
        this.sleeping = true;
      }
    };

    const onError = (): void => {
      if (this.disposed) return;
      this.sleeping = true;
    };

    worker.addEventListener('message', onMessage);
    worker.addEventListener('error', onError);

    try {
      worker.postMessage(
        {
          type: 'INIT',
          deckId: this.deckId,
          role: this.role,
          canvas: offscreen as unknown as OffscreenCanvas,
          widthCss: this.widthCss,
          heightCss: this.heightCss,
          dpr: this.dpr,
          accent: this.accent,
        },
        [offscreen as unknown as Transferable]
      );
    } catch {
      worker.removeEventListener('message', onMessage);
      worker.removeEventListener('error', onError);
      try {
        worker.terminate();
      } catch {
        // ignore
      }
      return false;
    }

    this.worker = worker;
    this.workerMessageListener = onMessage;
    this.workerErrorListener = onError;
    this.sleeping = false;
    return true;
  }

  private flushPendingStateToWorker(): void {
    if (!this.worker || this.disposed) return;

    if (this.hasPendingWaveform) {
      this.worker.postMessage({ type: 'SET_WAVEFORM', waveform: this.pendingWaveform });
      this.hasPendingWaveform = false;
      this.pendingWaveform = null;
    }
    if (this.hasPendingOverlays) {
      this.worker.postMessage({ type: 'SET_OVERLAYS', overlays: this.pendingOverlays });
      this.hasPendingOverlays = false;
      this.pendingOverlays = null;
    }
    if (this.hasPendingArtwork) {
      const bmp = this.pendingArtwork;
      this.pendingArtwork = null;
      this.hasPendingArtwork = false;
      this.sendArtworkToWorker(bmp);
    }
    if (this.hidden) {
      this.worker.postMessage({ type: 'SET_VISIBILITY', hidden: true });
    }
    this.worker.postMessage({ type: 'SET_TRANSPORT_ANCHOR', anchor: this.anchor });
    this.lastSentAnchor = this.anchor;
    this.lastAnchorSendEpochMs = this.nowEpochMsFn();
    this.anchorUpdatesSent += 1;
  }

  private startMainThreadFallback(canvas: TransferableCanvasLike): void {
    this.mode = 'main_thread_fallback';
    this.fallbackCanvas = canvas;
    const rawCtx =
      canvas.getContext('2d', { alpha: false }) ?? canvas.getContext('2d');
    this.fallbackCtx = (rawCtx as Canvas2DContextLike | null) ?? null;

    this.localPainter = new DeckCanvasPainter({
      deckId: this.deckId,
      role: this.role,
      widthCss: this.widthCss,
      heightCss: this.heightCss,
      dpr: this.dpr,
      accent: this.accent,
      createScratchCanvas: this.createScratchCanvas,
    });

    this.applyFallbackBackingSize();
    this.mounted = true;

    if (this.hasPendingWaveform) {
      this.localPainter.setWaveform(this.pendingWaveform);
      this.hasPendingWaveform = false;
      this.pendingWaveform = null;
    }
    if (this.hasPendingOverlays) {
      this.localPainter.setOverlays(this.pendingOverlays);
      this.hasPendingOverlays = false;
      this.pendingOverlays = null;
    }
    if (this.hasPendingArtwork) {
      const bmp = this.pendingArtwork;
      this.pendingArtwork = null;
      this.hasPendingArtwork = false;
      this.localPainter.setArtwork(bmp);
      this.hasArtworkFlag = this.localPainter.hasArtwork();
    }

    this.lastSentAnchor = this.anchor;
    this.lastAnchorSendEpochMs = this.nowEpochMsFn();
    this.anchorUpdatesSent += 1;

    if (!this.hidden) {
      this.wakeFallbackFrame();
    }
  }

  private applyFallbackBackingSize(): void {
    if (!this.fallbackCanvas || !this.localPainter) return;
    const backingW = Math.max(1, Math.round(this.widthCss * this.dpr));
    const backingH = Math.max(1, Math.round(this.heightCss * this.dpr));
    if (this.fallbackCanvas.width !== backingW) this.fallbackCanvas.width = backingW;
    if (this.fallbackCanvas.height !== backingH) this.fallbackCanvas.height = backingH;
    this.localPainter.resize(this.widthCss, this.heightCss, this.dpr);
  }

  private shouldKeepAnimatingFallback(nowEpochMs: number): boolean {
    if (this.disposed || this.hidden || !this.mounted) return false;
    if (this.anchor.isPlaying || this.anchor.isInteracting || this.anchor.hasActiveAnimation) {
      return true;
    }
    const visualSec = interpolateVisualTrackSec(this.anchor, nowEpochMs);
    return isWithinEndOfTrackWarning(this.anchor, visualSec);
  }

  private cancelFallbackFrame(): void {
    if (this.pendingFrameId !== null) {
      this.cancelFrameFn(this.pendingFrameId);
      this.pendingFrameId = null;
    }
  }

  private wakeFallbackFrame(): void {
    if (this.disposed || this.hidden || !this.mounted || this.mode !== 'main_thread_fallback') {
      return;
    }
    if (this.pendingFrameId !== null) return;
    this.sleeping = false;
    this.pendingFrameId = this.scheduleFrameFn(this.onFallbackFrame);
  }

  private readonly onFallbackFrame = (): void => {
    this.pendingFrameId = null;
    if (
      this.disposed ||
      this.hidden ||
      !this.mounted ||
      this.mode !== 'main_thread_fallback' ||
      !this.fallbackCtx ||
      !this.localPainter
    ) {
      this.sleeping = true;
      return;
    }

    const nowEpochMs = this.nowEpochMsFn();
    if (this.lastFrameEpochMs > 0 && !this.sleeping) {
      const dt = nowEpochMs - this.lastFrameEpochMs;
      if (dt > DROPPED_FRAME_THRESHOLD_MS) {
        this.droppedFrames += 1;
      }
    }
    this.lastFrameEpochMs = nowEpochMs;

    this.localPainter.render(this.fallbackCtx, this.anchor, nowEpochMs);
    this.frameCount += 1;
    this.statsWindowFrames += 1;

    if (this.statsWindowStartMs === 0) {
      this.statsWindowStartMs = nowEpochMs;
    }
    const statsElapsed = nowEpochMs - this.statsWindowStartMs;
    if (statsElapsed >= 1000) {
      this.fps = Math.round((this.statsWindowFrames * 1000) / statsElapsed);
      this.statsWindowStartMs = nowEpochMs;
      this.statsWindowFrames = 0;
    }

    if (this.shouldKeepAnimatingFallback(nowEpochMs)) {
      this.sleeping = false;
      this.pendingFrameId = this.scheduleFrameFn(this.onFallbackFrame);
    } else {
      this.sleeping = true;
      this.lastFrameEpochMs = 0;
      this.fps = 0;
    }
  };

  private bindVisibilityListenerIfNeeded(): void {
    if (!this.autoBindVisibility || this.visibilityListener !== null) return;
    if (typeof document === 'undefined' || typeof document.addEventListener !== 'function') return;

    this.hidden = document.hidden === true;
    const listener = (): void => {
      this.setVisibility(document.hidden === true);
    };
    this.visibilityListener = listener;
    document.addEventListener('visibilitychange', listener);
  }

  private sendArtworkToWorker(bitmap: CanvasArtworkLike | null): void {
    if (!this.worker || this.disposed) {
      closeArtworkSafe(bitmap);
      return;
    }
    try {
      if (bitmap) {
        this.worker.postMessage({ type: 'SET_ARTWORK', bitmap }, [
          bitmap as unknown as Transferable,
        ]);
        this.hasArtworkFlag = true;
      } else {
        this.worker.postMessage({ type: 'SET_ARTWORK', bitmap: null });
        this.hasArtworkFlag = false;
      }
    } catch {
      closeArtworkSafe(bitmap);
      this.hasArtworkFlag = false;
    }
  }

  resize(widthCss: number, heightCss: number, dpr?: number): void {
    if (this.disposed) return;
    const nextW = Math.max(1, Number.isFinite(widthCss) ? widthCss : this.widthCss);
    const nextH = Math.max(1, Number.isFinite(heightCss) ? heightCss : this.heightCss);
    const nextDpr = clampCanvasDpr(dpr ?? this.dpr);

    if (nextW === this.widthCss && nextH === this.heightCss && nextDpr === this.dpr) {
      return;
    }

    this.widthCss = nextW;
    this.heightCss = nextH;
    this.dpr = nextDpr;

    if (!this.mounted) return;
    if (this.mode === 'offscreen_worker' && this.worker) {
      this.worker.postMessage({
        type: 'RESIZE',
        widthCss: this.widthCss,
        heightCss: this.heightCss,
        dpr: this.dpr,
      });
    } else if (this.localPainter) {
      this.applyFallbackBackingSize();
      this.wakeFallbackFrame();
    }
  }

  setWaveform(waveform: WaveformMipmap3Band | null): void {
    if (this.disposed) return;
    if (!this.mounted) {
      this.pendingWaveform = waveform;
      this.hasPendingWaveform = true;
      return;
    }
    if (this.mode === 'offscreen_worker' && this.worker) {
      this.worker.postMessage({ type: 'SET_WAVEFORM', waveform });
    } else if (this.localPainter) {
      this.localPainter.setWaveform(waveform);
      this.wakeFallbackFrame();
    }
  }

  setOverlays(overlays: WaveformOverlayMarkers | null): void {
    if (this.disposed) return;
    if (!this.mounted) {
      this.pendingOverlays = overlays;
      this.hasPendingOverlays = true;
      return;
    }
    if (this.mode === 'offscreen_worker' && this.worker) {
      this.worker.postMessage({ type: 'SET_OVERLAYS', overlays });
    } else if (this.localPainter) {
      this.localPainter.setOverlays(overlays);
      this.wakeFallbackFrame();
    }
  }

  /**
   * Sets or clears the platter `ImageBitmap` artwork.
   * Ownership transfers cleanly to the worker (via transferList `[bitmap]`) or
   * local painter; if the host is already disposed, closes the bitmap immediately.
   */
  setArtworkBitmap(bitmap: CanvasArtworkLike | null): void {
    if (this.disposed) {
      closeArtworkSafe(bitmap);
      return;
    }
    if (!this.mounted) {
      if (this.pendingArtwork && this.pendingArtwork !== bitmap) {
        closeArtworkSafe(this.pendingArtwork);
      }
      this.pendingArtwork = bitmap;
      this.hasPendingArtwork = true;
      this.hasArtworkFlag = bitmap !== null;
      return;
    }

    if (this.mode === 'offscreen_worker' && this.worker) {
      this.sendArtworkToWorker(bitmap);
    } else if (this.localPainter) {
      this.localPainter.setArtwork(bitmap);
      this.hasArtworkFlag = this.localPainter.hasArtwork();
      this.wakeFallbackFrame();
    } else {
      closeArtworkSafe(bitmap);
    }
  }

  setAccent(accent: ExtractedThemeAccent): void {
    if (this.disposed) return;
    this.accent = accent;
    if (!this.mounted) return;
    if (this.mode === 'offscreen_worker' && this.worker) {
      this.worker.postMessage({ type: 'SET_ACCENT', accent });
    } else if (this.localPainter) {
      this.localPainter.setAccent(accent);
      this.wakeFallbackFrame();
    }
  }

  setVisibility(hidden: boolean): void {
    if (this.disposed) return;
    const nextHidden = Boolean(hidden);
    if (this.hidden === nextHidden && this.mounted) return;
    this.hidden = nextHidden;

    if (!this.mounted) return;
    if (this.mode === 'offscreen_worker' && this.worker) {
      this.worker.postMessage({ type: 'SET_VISIBILITY', hidden: this.hidden });
      if (this.hidden) {
        this.sleeping = true;
      }
    } else {
      if (this.hidden) {
        this.cancelFallbackFrame();
        this.sleeping = true;
        this.lastFrameEpochMs = 0;
      } else {
        this.wakeFallbackFrame();
      }
    }
  }

  private hasAnchorStructuralChange(prev: TransportRenderAnchor, next: TransportRenderAnchor): boolean {
    if (
      prev.hasTrack !== next.hasTrack ||
      prev.isPlaying !== next.isPlaying ||
      prev.loopActive !== next.loopActive ||
      prev.isInteracting !== next.isInteracting ||
      prev.isTouchingPlatter !== next.isTouchingPlatter ||
      prev.isRimBending !== next.isRimBending ||
      prev.hasActiveAnimation !== next.hasActiveAnimation
    ) {
      return true;
    }

    if (
      Math.abs(prev.playbackRate - next.playbackRate) > 1e-4 ||
      Math.abs(prev.durationSec - next.durationSec) > 1e-3 ||
      Math.abs(prev.loopStartSec - next.loopStartSec) > 1e-3 ||
      Math.abs(prev.loopEndSec - next.loopEndSec) > 1e-3 ||
      Math.abs(prev.jogVisualOffsetRad - next.jogVisualOffsetRad) > 1e-4 ||
      Math.abs(prev.outputLatencySec - next.outputLatencySec) > 1e-3
    ) {
      return true;
    }

    // Detect seek / scratch jump while paused or playing
    if (!next.isPlaying) {
      return Math.abs(prev.anchorTrackSec - next.anchorTrackSec) > 1e-4;
    }

    const predictedSec = interpolateVisualTrackSec(prev, next.anchorEpochMs);
    const drift = Math.abs(predictedSec - next.anchorTrackSec);
    return drift > SEEK_DISCONTINUITY_THRESHOLD_SEC;
  }

  /**
   * Sends a `SET_TRANSPORT_ANCHOR` update only when transport state changes
   * meaningfully (play/pause/seek/rate/loop/scratch) OR at least `softResyncIntervalMs`
   * (~500 ms) have elapsed during continuous playback.
   */
  updateTransportAnchor(nextAnchor: TransportRenderAnchor, force = false): boolean {
    if (this.disposed) return false;
    const nowMs = this.nowEpochMsFn();

    if (!force && this.lastSentAnchor !== null) {
      const structural = this.hasAnchorStructuralChange(this.lastSentAnchor, nextAnchor);
      if (!structural) {
        if (!nextAnchor.isPlaying) {
          return false;
        }
        if (nowMs - this.lastAnchorSendEpochMs < this.softResyncIntervalMs) {
          return false;
        }
      }
    }

    this.anchor = nextAnchor;
    if (!this.mounted) {
      return true;
    }

    this.lastSentAnchor = nextAnchor;
    this.lastAnchorSendEpochMs = nowMs;
    this.anchorUpdatesSent += 1;

    if (this.mode === 'offscreen_worker' && this.worker) {
      this.worker.postMessage({ type: 'SET_TRANSPORT_ANCHOR', anchor: nextAnchor });
    } else if (this.localPainter) {
      this.wakeFallbackFrame();
    }
    return true;
  }

  /**
   * Convenience bridge from `DeckTransportClock` / `AudioContext` readings into an
   * epoch-aligned `TransportRenderAnchor`.
   */
  updateTransportFromAudioClock(input: AudioClockTransportInput, force = false): boolean {
    const anchor: TransportRenderAnchor = {
      hasTrack: input.hasTrack,
      isPlaying: input.isPlaying,
      anchorTrackSec: Number.isFinite(input.trackSec) ? Math.max(0, input.trackSec) : 0,
      anchorEpochMs: this.nowEpochMsFn(),
      playbackRate: Number.isFinite(input.playbackRate) ? input.playbackRate : 1,
      durationSec: Number.isFinite(input.durationSec) ? Math.max(0, input.durationSec) : 0,
      outputLatencySec: Number.isFinite(input.outputLatencySec)
        ? Math.max(0, input.outputLatencySec)
        : 0,
      loopActive: input.loopActive,
      loopStartSec: Number.isFinite(input.loopStartSec) ? Math.max(0, input.loopStartSec) : 0,
      loopEndSec: Number.isFinite(input.loopEndSec) ? Math.max(0, input.loopEndSec) : 0,
      isInteracting: Boolean(input.isInteracting),
      isTouchingPlatter: Boolean(input.isTouchingPlatter),
      isRimBending: Boolean(input.isRimBending),
      jogVisualOffsetRad: Number.isFinite(input.jogVisualOffsetRad ?? 0)
        ? (input.jogVisualOffsetRad ?? 0)
        : 0,
      hasActiveAnimation: Boolean(input.hasActiveAnimation),
    };
    return this.updateTransportAnchor(anchor, force);
  }

  /**
   * Immediately updates interactive touch/bend state so the render loop wakes
   * instantaneously during scratch/bend even when the deck is paused.
   */
  setInteracting(
    interacting: boolean,
    opts?: {
      readonly isTouchingPlatter?: boolean;
      readonly isRimBending?: boolean;
      readonly jogVisualOffsetRad?: number;
    }
  ): void {
    if (this.disposed) return;
    const isInteracting = Boolean(interacting);
    const nextAnchor: TransportRenderAnchor = {
      ...this.anchor,
      isInteracting,
      isTouchingPlatter: isInteracting ? Boolean(opts?.isTouchingPlatter ?? true) : false,
      isRimBending: isInteracting ? Boolean(opts?.isRimBending ?? false) : false,
      jogVisualOffsetRad:
        opts?.jogVisualOffsetRad !== undefined && Number.isFinite(opts.jogVisualOffsetRad)
          ? opts.jogVisualOffsetRad
          : this.anchor.jogVisualOffsetRad,
    };
    this.updateTransportAnchor(nextAnchor, true);
  }

  getMode(): CanvasRenderMode {
    return this.mode;
  }

  getDiagnostics(): CanvasHostDiagnostics {
    return {
      deckId: this.deckId,
      role: this.role,
      mode: this.mode,
      mounted: this.mounted,
      disposed: this.disposed,
      hidden: this.hidden,
      sleeping: this.sleeping,
      dpr: this.dpr,
      widthCss: this.widthCss,
      heightCss: this.heightCss,
      fps: this.fps,
      droppedFrames: this.droppedFrames,
      frameCount: this.frameCount,
      anchorUpdatesSent: this.anchorUpdatesSent,
      hasArtwork: this.hasArtworkFlag,
    };
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.sleeping = true;
    this.mounted = false;

    this.cancelFallbackFrame();

    if (this.visibilityListener && typeof document !== 'undefined') {
      document.removeEventListener('visibilitychange', this.visibilityListener);
      this.visibilityListener = null;
    }

    if (this.pendingArtwork) {
      closeArtworkSafe(this.pendingArtwork);
      this.pendingArtwork = null;
      this.hasPendingArtwork = false;
    }

    if (this.localPainter) {
      this.localPainter.dispose();
      this.localPainter = null;
    }
    this.fallbackCtx = null;
    this.fallbackCanvas = null;

    if (this.worker) {
      try {
        this.worker.postMessage({ type: 'DISPOSE' });
      } catch {
        // ignore
      }
      if (this.workerMessageListener) {
        try {
          this.worker.removeEventListener('message', this.workerMessageListener);
        } catch {
          // ignore
        }
        this.workerMessageListener = null;
      }
      if (this.workerErrorListener) {
        try {
          this.worker.removeEventListener('error', this.workerErrorListener);
        } catch {
          // ignore
        }
        this.workerErrorListener = null;
      }
      try {
        this.worker.terminate();
      } catch {
        // ignore
      }
      this.worker = null;
    }

    this.hasArtworkFlag = false;
    this.pendingWaveform = null;
    this.pendingOverlays = null;
  }
}
