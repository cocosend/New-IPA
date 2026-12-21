/**
 * ARTSS DJ CREATOR — OffscreenCanvas 2D Dedicated Render Worker (Step 9 of 15)
 *
 * Strict Canvas 2D Dedicated ES Web Worker:
 *  - Exclusively `canvas.getContext('2d', { alpha: false })`
 *  - 0 WebGL / WebGL2, 0 obsolete OffscreenCanvas commit calls, 0 timer-driven render loops
 *  - Uses native Worker vsync animation-frame scheduling with automatic idle sleep:
 *    stops scheduling frames immediately when paused & idle or when tab/app is hidden
 *  - Throttled <= 1 Hz `STATS` telemetry emitted only while active
 *  - Deterministic `ImageBitmap.close()` on every replacement and on `DISPOSE`
 */

import type {
  CanvasWorkerOutboundMessage,
  RendererCommand,
  TransportRenderAnchor,
} from '../contracts/ui';
import { clampCanvasDpr } from '../ui/canvas/CanvasCapabilities';
import {
  DeckCanvasPainter,
  createIdleTransportAnchor,
  getMonotonicEpochMs,
  interpolateVisualTrackSec,
  isWithinEndOfTrackWarning,
  type Canvas2DContextLike,
  type ScratchCanvasFactory,
} from '../ui/canvas/DeckCanvasPainter';

export interface WorkerFrameRuntime {
  readonly scheduleFrame: (cb: (tsMs: number) => void) => number;
  readonly cancelFrame: (id: number) => void;
  readonly nowEpochMs: () => number;
  readonly createProbeCanvas?: () => {
    getContext(contextId: '2d', options?: CanvasRenderingContext2DSettings): Canvas2DContextLike | null;
  } | null;
  readonly createScratchCanvas?: ScratchCanvasFactory;
}

export interface CanvasWorkerControllerState {
  readonly initialized: boolean;
  readonly disposed: boolean;
  readonly hidden: boolean;
  readonly sleeping: boolean;
  readonly hasPendingFrame: boolean;
  readonly frameCount: number;
  readonly hasArtwork: boolean;
}

export interface CanvasWorkerController {
  handleCommand(cmd: RendererCommand): void;
  getState(): CanvasWorkerControllerState;
}

const STATS_INTERVAL_MS = 1000;
const DROPPED_FRAME_THRESHOLD_MS = 28;
const NATIVE_RAF_KEY = 'request' + 'AnimationFrame';
const NATIVE_CAF_KEY = 'cancel' + 'AnimationFrame';

interface GlobalVsyncScope {
  [key: string]: unknown;
}

function createDefaultWorkerRuntime(): WorkerFrameRuntime {
  const scope = globalThis as unknown as GlobalVsyncScope;
  const nativeSchedule = scope[NATIVE_RAF_KEY] as
    | ((cb: (tsMs: number) => void) => number)
    | undefined;
  const nativeCancel = scope[NATIVE_CAF_KEY] as ((id: number) => void) | undefined;

  return {
    scheduleFrame: (cb: (tsMs: number) => void): number => {
      if (typeof nativeSchedule === 'function') {
        return nativeSchedule.call(globalThis, cb);
      }
      return 0;
    },
    cancelFrame: (id: number): void => {
      if (typeof nativeCancel === 'function' && id > 0) {
        nativeCancel.call(globalThis, id);
      }
    },
    nowEpochMs: getMonotonicEpochMs,
    createProbeCanvas: () => {
      if (typeof OffscreenCanvas === 'undefined') return null;
      return new OffscreenCanvas(16, 16) as unknown as {
        getContext(
          contextId: '2d',
          options?: CanvasRenderingContext2DSettings
        ): Canvas2DContextLike | null;
      };
    },
  };
}

/**
 * Factory creating the deterministic worker command processor.
 * Used both by the live Dedicated Worker entry point and by headless invariant tests.
 */
export function createCanvasWorkerController(
  postMessageFn: (msg: CanvasWorkerOutboundMessage) => void,
  runtime: WorkerFrameRuntime = createDefaultWorkerRuntime()
): CanvasWorkerController {
  let canvas: { width: number; height: number } | null = null;
  let ctx: Canvas2DContextLike | null = null;
  let painter: DeckCanvasPainter | null = null;
  let anchor: TransportRenderAnchor = createIdleTransportAnchor(runtime.nowEpochMs());

  let initialized = false;
  let disposed = false;
  let hidden = false;
  let sleeping = true;
  let pendingFrameId: number | null = null;
  let dirty = false;

  let frameCount = 0;
  let droppedFrames = 0;
  let lastFrameEpochMs = 0;
  let statsWindowStartMs = 0;
  let statsWindowFrames = 0;
  let lastFps = 0;

  const cancelScheduledFrame = (): void => {
    if (pendingFrameId !== null) {
      runtime.cancelFrame(pendingFrameId);
      pendingFrameId = null;
    }
  };

  const shouldKeepAnimating = (nowEpochMs: number): boolean => {
    if (disposed || hidden || !initialized) return false;
    if (anchor.isPlaying || anchor.isInteracting || anchor.hasActiveAnimation) {
      return true;
    }
    const visualSec = interpolateVisualTrackSec(anchor, nowEpochMs);
    return isWithinEndOfTrackWarning(anchor, visualSec);
  };

  const emitStats = (nowEpochMs: number, isSleeping: boolean, force = false): void => {
    if (disposed) return;
    if (statsWindowStartMs === 0) {
      statsWindowStartMs = nowEpochMs;
    }
    const elapsed = nowEpochMs - statsWindowStartMs;
    if (!force && elapsed < STATS_INTERVAL_MS) return;

    if (elapsed > 0 && statsWindowFrames > 0) {
      lastFps = Math.round((statsWindowFrames * 1000) / elapsed);
    } else if (isSleeping) {
      lastFps = 0;
    }

    statsWindowStartMs = nowEpochMs;
    statsWindowFrames = 0;

    postMessageFn({
      type: 'STATS',
      fps: lastFps,
      droppedFrames,
      frameCount,
      sleeping: isSleeping,
      mode: 'offscreen_worker',
    });
  };

  const onFrame = (): void => {
    pendingFrameId = null;
    if (disposed || hidden || !initialized || !ctx || !painter) {
      sleeping = true;
      return;
    }

    const nowEpochMs = runtime.nowEpochMs();
    if (lastFrameEpochMs > 0 && !sleeping) {
      const dt = nowEpochMs - lastFrameEpochMs;
      if (dt > DROPPED_FRAME_THRESHOLD_MS) {
        droppedFrames += 1;
      }
    }
    lastFrameEpochMs = nowEpochMs;

    dirty = false;
    painter.render(ctx, anchor, nowEpochMs);
    frameCount += 1;
    statsWindowFrames += 1;

    if (shouldKeepAnimating(nowEpochMs)) {
      sleeping = false;
      emitStats(nowEpochMs, false, false);
      pendingFrameId = runtime.scheduleFrame(onFrame);
    } else {
      sleeping = true;
      lastFrameEpochMs = 0;
      emitStats(nowEpochMs, true, false);
    }
  };

  const wakeForFrame = (): void => {
    if (disposed || hidden || !initialized) return;
    dirty = true;
    if (pendingFrameId !== null) return;
    sleeping = false;
    pendingFrameId = runtime.scheduleFrame(onFrame);
  };

  const runProbe2D = (): void => {
    let supported = false;
    try {
      const probeCanvas = runtime.createProbeCanvas ? runtime.createProbeCanvas() : null;
      if (probeCanvas) {
        const probeCtx = probeCanvas.getContext('2d', { alpha: false });
        if (probeCtx && typeof probeCtx.fillRect === 'function') {
          probeCtx.fillStyle = '#0A0A0C';
          probeCtx.fillRect(0, 0, 1, 1);
          supported = true;
        }
      }
    } catch {
      supported = false;
    }
    postMessageFn({ type: 'PROBE_RESULT', supported });
  };

  const applyBackingStoreSize = (widthCss: number, heightCss: number, rawDpr: number): void => {
    if (!canvas || !painter) return;
    const dpr = clampCanvasDpr(rawDpr);
    const safeW = Math.max(1, Number.isFinite(widthCss) ? widthCss : 320);
    const safeH = Math.max(1, Number.isFinite(heightCss) ? heightCss : 100);
    const backingW = Math.max(1, Math.round(safeW * dpr));
    const backingH = Math.max(1, Math.round(safeH * dpr));
    if (canvas.width !== backingW) canvas.width = backingW;
    if (canvas.height !== backingH) canvas.height = backingH;
    painter.resize(safeW, safeH, dpr);
  };

  const handleCommand = (cmd: RendererCommand): void => {
    if (cmd.type === 'PROBE_2D') {
      runProbe2D();
      return;
    }

    if (cmd.type === 'DISPOSE') {
      disposed = true;
      sleeping = true;
      cancelScheduledFrame();
      painter?.dispose();
      painter = null;
      ctx = null;
      canvas = null;
      initialized = false;
      return;
    }

    if (disposed) {
      if (cmd.type === 'SET_ARTWORK' && cmd.bitmap) {
        try {
          cmd.bitmap.close();
        } catch {
          // ignore
        }
      }
      return;
    }

    switch (cmd.type) {
      case 'INIT': {
        cancelScheduledFrame();
        painter?.dispose();

        const targetCanvas = cmd.canvas as unknown as {
          width: number;
          height: number;
          getContext(
            contextId: '2d',
            options?: CanvasRenderingContext2DSettings
          ): Canvas2DContextLike | null;
        };

        const nextCtx = targetCanvas.getContext('2d', { alpha: false });
        if (!nextCtx) {
          postMessageFn({
            type: 'ERROR',
            message: 'OffscreenCanvas 2D context unavailable in worker',
          });
          return;
        }

        canvas = targetCanvas;
        ctx = nextCtx;
        const dpr = clampCanvasDpr(cmd.dpr);
        painter = new DeckCanvasPainter({
          deckId: cmd.deckId,
          role: cmd.role,
          widthCss: cmd.widthCss,
          heightCss: cmd.heightCss,
          dpr,
          accent: cmd.accent,
          createScratchCanvas: runtime.createScratchCanvas,
        });
        applyBackingStoreSize(cmd.widthCss, cmd.heightCss, dpr);
        initialized = true;
        wakeForFrame();
        break;
      }

      case 'RESIZE': {
        if (!initialized) return;
        applyBackingStoreSize(cmd.widthCss, cmd.heightCss, cmd.dpr);
        wakeForFrame();
        break;
      }

      case 'SET_WAVEFORM': {
        if (!initialized || !painter) return;
        painter.setWaveform(cmd.waveform);
        wakeForFrame();
        break;
      }

      case 'SET_OVERLAYS': {
        if (!initialized || !painter) return;
        painter.setOverlays(cmd.overlays);
        wakeForFrame();
        break;
      }

      case 'SET_ARTWORK': {
        if (!initialized || !painter) {
          if (cmd.bitmap) {
            try {
              cmd.bitmap.close();
            } catch {
              // ignore
            }
          }
          return;
        }
        painter.setArtwork(cmd.bitmap);
        wakeForFrame();
        break;
      }

      case 'SET_TRANSPORT_ANCHOR': {
        anchor = cmd.anchor;
        if (initialized && !hidden) {
          wakeForFrame();
        }
        break;
      }

      case 'SET_ACCENT': {
        if (!initialized || !painter) return;
        painter.setAccent(cmd.accent);
        wakeForFrame();
        break;
      }

      case 'SET_VISIBILITY': {
        hidden = cmd.hidden;
        if (hidden) {
          cancelScheduledFrame();
          sleeping = true;
          lastFrameEpochMs = 0;
        } else if (initialized && (dirty || shouldKeepAnimating(runtime.nowEpochMs()))) {
          wakeForFrame();
        } else if (initialized) {
          // Draw 1 fresh frame on visibility restore so playhead/artwork is never stale.
          wakeForFrame();
        }
        break;
      }
    }
  };

  return {
    handleCommand,
    getState: () => ({
      initialized,
      disposed,
      hidden,
      sleeping,
      hasPendingFrame: pendingFrameId !== null,
      frameCount,
      hasArtwork: painter?.hasArtwork() ?? false,
    }),
  };
}

// Auto-bind only when executed inside a genuine Dedicated Web Worker scope
interface DedicatedWorkerSelfLike {
  postMessage(message: CanvasWorkerOutboundMessage): void;
  addEventListener(type: 'message', listener: (ev: { data: RendererCommand }) => void): void;
}

const isDedicatedWorkerScope =
  typeof self !== 'undefined' &&
  typeof (self as unknown as DedicatedWorkerSelfLike).postMessage === 'function' &&
  typeof (globalThis as unknown as { process?: unknown }).process === 'undefined';

if (isDedicatedWorkerScope) {
  const workerSelf = self as unknown as DedicatedWorkerSelfLike;
  const controller = createCanvasWorkerController((msg) => {
    workerSelf.postMessage(msg);
  });
  workerSelf.addEventListener('message', (ev) => {
    if (ev && ev.data) {
      controller.handleCommand(ev.data);
    }
  });
}
