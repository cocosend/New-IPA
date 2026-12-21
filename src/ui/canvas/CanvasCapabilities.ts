/**
 * ARTSS DJ CREATOR — OffscreenCanvas 2D Capability Probe & Safe Transfer Guard (Step 9 of 15)
 *
 * Guarantees rock-solid runtime branching between:
 *  - `offscreen_worker` (iOS 16.4+ / Safari 16.4+ / modern Chromium / Firefox)
 *  - `main_thread_fallback` (iOS <= 16.3 / Safari <= 16.3 where OffscreenCanvas 2D in Worker is absent or broken)
 *
 * Key invariants:
 *  - 3-step probe: OffscreenCanvas class -> transferControlToOffscreen -> real Worker 2D context handshake (400 ms timeout)
 *  - Probe worker is ALWAYS terminated in `finally`
 *  - Session-cached result with reset hook for headless tests
 *  - `WeakSet` guard prevents duplicate `transferControlToOffscreen()` (`InvalidStateError`) on the same canvas
 *  - DPR strictly clamped to `[1, 2]` to protect iOS 3x Retina backing-store RAM
 */

import type { CanvasWorkerOutboundMessage, RendererCommand } from '../../contracts/ui';

export interface OffscreenCanvasLike {
  width: number;
  height: number;
  getContext(contextId: '2d', options?: CanvasRenderingContext2DSettings): unknown;
}

export interface TransferableCanvasLike {
  width: number;
  height: number;
  getContext(contextId: '2d', options?: CanvasRenderingContext2DSettings): unknown;
  transferControlToOffscreen?: () => OffscreenCanvasLike;
}

export interface CanvasWorkerLike {
  postMessage(message: RendererCommand, transfer?: Transferable[]): void;
  addEventListener(type: 'message', listener: (ev: { data: CanvasWorkerOutboundMessage }) => void): void;
  addEventListener(type: 'error', listener: (ev: { message?: string }) => void): void;
  removeEventListener(type: 'message', listener: (ev: { data: CanvasWorkerOutboundMessage }) => void): void;
  removeEventListener(type: 'error', listener: (ev: { message?: string }) => void): void;
  terminate(): void;
}

export interface CanvasCapabilityProbeEnv {
  readonly hasOffscreenCanvas?: boolean;
  readonly hasTransferControlToOffscreen?: boolean;
  readonly createProbeWorker?: () => CanvasWorkerLike;
  readonly timeoutMs?: number;
}

const DEFAULT_PROBE_TIMEOUT_MS = 400;
const MIN_CANVAS_DPR = 1;
const MAX_CANVAS_DPR = 2;

let cachedSupportPromise: Promise<boolean> | null = null;
const transferredCanvases = new WeakSet<object>();

/**
 * Clamps devicePixelRatio strictly to `[1, 2]`.
 * On iPhone 3x OLED screens, capping at 2x cuts Canvas backing-store VRAM by 55%
 * while remaining razor-sharp at mobile viewing distance.
 */
export function clampCanvasDpr(rawDpr: number): number {
  if (!Number.isFinite(rawDpr) || rawDpr <= 0) {
    return MIN_CANVAS_DPR;
  }
  if (rawDpr < MIN_CANVAS_DPR) return MIN_CANVAS_DPR;
  if (rawDpr > MAX_CANVAS_DPR) return MAX_CANVAS_DPR;
  return rawDpr;
}

/**
 * Guarded wrapper around `HTMLCanvasElement.prototype.transferControlToOffscreen()`.
 * Uses a module-level `WeakSet` so a canvas can NEVER be transferred twice
 * (which would otherwise throw `DOMException: InvalidStateError`).
 */
export function tryTransferCanvasToOffscreen(
  canvas: TransferableCanvasLike
): OffscreenCanvasLike | null {
  if (transferredCanvases.has(canvas)) {
    return null;
  }
  if (typeof canvas.transferControlToOffscreen !== 'function') {
    return null;
  }
  try {
    const offscreen = canvas.transferControlToOffscreen();
    if (!offscreen) {
      return null;
    }
    transferredCanvases.add(canvas);
    return offscreen;
  } catch {
    return null;
  }
}

export function hasCanvasBeenTransferred(canvas: object): boolean {
  return transferredCanvases.has(canvas);
}

/**
 * Resets the session-level probe cache. Intended strictly for deterministic unit tests.
 */
export function resetCanvasCapabilityCacheForTesting(): void {
  cachedSupportPromise = null;
}

function defaultHasOffscreenCanvas(): boolean {
  return typeof OffscreenCanvas !== 'undefined';
}

function defaultHasTransferControl(): boolean {
  return (
    typeof HTMLCanvasElement !== 'undefined' &&
    typeof HTMLCanvasElement.prototype.transferControlToOffscreen === 'function'
  );
}

function createDefaultProbeWorker(): CanvasWorkerLike {
  return new Worker(new URL('../../workers/canvasRender.worker.ts', import.meta.url), {
    type: 'module',
  }) as unknown as CanvasWorkerLike;
}

async function runThreeStepProbe(env?: CanvasCapabilityProbeEnv): Promise<boolean> {
  // Step 1: Global OffscreenCanvas constructor presence
  const hasOffscreen = env?.hasOffscreenCanvas ?? defaultHasOffscreenCanvas();
  if (!hasOffscreen) {
    return false;
  }

  // Step 2: HTMLCanvasElement.prototype.transferControlToOffscreen availability
  const hasTransfer = env?.hasTransferControlToOffscreen ?? defaultHasTransferControl();
  if (!hasTransfer) {
    return false;
  }

  // Step 3: Real Dedicated Worker 2D context handshake with 400 ms timeout.
  // Early WebKit/Safari builds exposed OffscreenCanvas only for WebGL, returning null for getContext('2d').
  const workerFactory = env?.createProbeWorker ?? createDefaultProbeWorker;
  const timeoutMs =
    env?.timeoutMs !== undefined && Number.isFinite(env.timeoutMs) && env.timeoutMs > 0
      ? env.timeoutMs
      : DEFAULT_PROBE_TIMEOUT_MS;

  let worker: CanvasWorkerLike | null = null;
  try {
    worker = workerFactory();
  } catch {
    return false;
  }

  let timerId: ReturnType<typeof setTimeout> | null = null;
  let onMessage: ((ev: { data: CanvasWorkerOutboundMessage }) => void) | null = null;
  let onError: ((ev: { message?: string }) => void) | null = null;

  try {
    const supported = await new Promise<boolean>((resolve) => {
      let settled = false;
      const finish = (value: boolean): void => {
        if (settled) return;
        settled = true;
        resolve(value);
      };

      onMessage = (ev: { data: CanvasWorkerOutboundMessage }): void => {
        const msg = ev.data;
        if (msg && msg.type === 'PROBE_RESULT') {
          finish(msg.supported === true);
        }
      };

      onError = (): void => {
        finish(false);
      };

      worker!.addEventListener('message', onMessage);
      worker!.addEventListener('error', onError);

      timerId = setTimeout(() => {
        finish(false);
      }, timeoutMs);

      try {
        worker!.postMessage({ type: 'PROBE_2D' });
      } catch {
        finish(false);
      }
    });

    return supported;
  } catch {
    return false;
  } finally {
    if (timerId !== null) {
      clearTimeout(timerId);
    }
    if (worker) {
      if (onMessage) {
        try {
          worker.removeEventListener('message', onMessage);
        } catch {
          // ignore cleanup failure
        }
      }
      if (onError) {
        try {
          worker.removeEventListener('error', onError);
        } catch {
          // ignore cleanup failure
        }
      }
      try {
        worker.terminate();
      } catch {
        // ignore termination failure
      }
    }
  }
}

/**
 * Performs the 3-step OffscreenCanvas 2D capability check.
 * When called without a custom `env`, caches the result once per browser session.
 */
export function detectOffscreenCanvas2DSupport(
  env?: CanvasCapabilityProbeEnv
): Promise<boolean> {
  if (env !== undefined) {
    return runThreeStepProbe(env);
  }
  if (cachedSupportPromise === null) {
    cachedSupportPromise = runThreeStepProbe(undefined);
  }
  return cachedSupportPromise;
}
