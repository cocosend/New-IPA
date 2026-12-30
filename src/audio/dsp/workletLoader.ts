/**
 * ARTSS DJ CREATOR — Shared WKWebView-Safe AudioWorklet Module Loader (Step 11)
 *
 * Used by both `masterDsp.worklet.ts` and `wsolaKeyLock.worklet.ts`.
 *
 * Security & iOS WebKit / Capacitor WKWebView Guarantees:
 * 1. Strictly rejects `data:` URLs (fragile / blocked in WebKit & WKWebView).
 * 2. Caches registered module URLs per `BaseAudioContext` via `WeakMap<BaseAudioContext, Set<string>>`
 *    so recreated contexts (after iOS Screen-Lock Watchdog recovery) ALWAYS re-register modules cleanly,
 *    while preventing duplicate `addModule()` calls on the same live context.
 * 3. Primary path: loads the standalone static ESM JS asset URL (`dist/assets/*.worklet-*.js`).
 * 4. Fallback path (Capacitor custom schemes / WKWebView edge cases): fetches static JS via
 *    `fetchLocalAssetResponse` (honoring `status === 0`), creates a temporary `Blob` URL,
 *    registers it, and IMMEDIATELY calls `URL.revokeObjectURL(blobUrl)` in `finally`.
 */

import { fetchLocalAssetResponse } from './StreamingWavDecoder';

const registeredModulesByContext = new WeakMap<BaseAudioContext, Set<string>>();
const inFlightModulesByContext = new WeakMap<BaseAudioContext, Map<string, Promise<boolean>>>();
const serialQueueByContext = new WeakMap<BaseAudioContext, Promise<void>>();

function getContextRegistry(ctx: BaseAudioContext): Set<string> {
  let set = registeredModulesByContext.get(ctx);
  if (!set) {
    set = new Set<string>();
    registeredModulesByContext.set(ctx, set);
  }
  return set;
}

function getInFlightMap(ctx: BaseAudioContext): Map<string, Promise<boolean>> {
  let map = inFlightModulesByContext.get(ctx);
  if (!map) {
    map = new Map<string, Promise<boolean>>();
    inFlightModulesByContext.set(ctx, map);
  }
  return map;
}

function enqueueOnContext<T>(ctx: BaseAudioContext, task: () => Promise<T>): Promise<T> {
  const prev = serialQueueByContext.get(ctx) ?? Promise.resolve();
  const next = prev.then(task, task);
  serialQueueByContext.set(
    ctx,
    next.then(
      () => undefined,
      () => undefined
    )
  );
  return next;
}

export function isAudioWorkletModuleRegistered(
  ctx: BaseAudioContext,
  moduleUrl: string
): boolean {
  const set = registeredModulesByContext.get(ctx);
  return set ? set.has(moduleUrl) : false;
}

export async function loadAudioWorkletModuleSafely(
  ctx: AudioContext,
  moduleUrl: string
): Promise<boolean> {
  if (!ctx.audioWorklet || typeof ctx.audioWorklet.addModule !== 'function') {
    return false;
  }
  if (!moduleUrl || moduleUrl.trimStart().startsWith('data:')) {
    return false;
  }

  const registry = getContextRegistry(ctx);
  if (registry.has(moduleUrl)) {
    return true;
  }

  const inFlight = getInFlightMap(ctx);
  const existingPromise = inFlight.get(moduleUrl);
  if (existingPromise) {
    return existingPromise;
  }

  const loadPromise = enqueueOnContext(ctx, async (): Promise<boolean> => {
    if (registry.has(moduleUrl)) {
      return true;
    }

    // Primary: static ESM asset URL (dist/assets/*.worklet-*.js)
    try {
      await ctx.audioWorklet.addModule(moduleUrl);
      registry.add(moduleUrl);
      return true;
    } catch {
      // Fall through to temporary Blob URL fallback for Capacitor/WKWebView custom schemes
    }

    let blobUrl: string | null = null;
    try {
      const res = await fetchLocalAssetResponse(moduleUrl);
      const scriptText = await res.text();
      if (!scriptText || scriptText.trim().length === 0) {
        return false;
      }
      const blob = new Blob([scriptText], { type: 'application/javascript' });
      blobUrl = URL.createObjectURL(blob);
      await ctx.audioWorklet.addModule(blobUrl);
      registry.add(moduleUrl);
      return true;
    } catch {
      return false;
    } finally {
      if (blobUrl) {
        try {
          URL.revokeObjectURL(blobUrl);
        } catch {
          // ignore revoke failures
        }
      }
    }
  }).finally(() => {
    inFlight.delete(moduleUrl);
  });

  inFlight.set(moduleUrl, loadPromise);
  return loadPromise;
}
