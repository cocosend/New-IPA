/**
 * ARTSS DJ CREATOR — Step 20.09 (Modernization Step 9 of 15) Invariant Suite
 *
 * Verifies the Dual-Mode 60–120 FPS Canvas 2D Engine:
 *  1. 3-step OffscreenCanvas 2D capability probe (iOS <= 16.3 fallback, broken WebKit 2D fallback,
 *     and full `offscreen_worker` mode with transferable `[offscreen]` + probe worker termination).
 *  2. Ironclad `ImageBitmap.close()` audit across 10 sequential replacements + `dispose()` in BOTH
 *     `main_thread_fallback` and `offscreen_worker` pipelines + post-dispose safety (`closed === created`).
 *  3. Duplicate `tryTransferCanvasToOffscreen()` guard (`WeakSet`, `nativeCalls === 1`) + `[1, 2]` DPR clamp.
 *  4. rAF auto-sleep on pause & hidden visibility, outputLatency + modular loop interpolation (`< 1e-6 s`),
 *     and anchor-only transport throttling (no 60 Hz postMessage spam).
 *  5. Full recording-context draw pass for `DeckWaveformPainter` (cached overview + 3-band + 4 MIR phrases)
 *     and `DeckJogPainter` (`CREATOR_PRINT` + `ImageBitmap` @ 33.33 RPM) with 0 exceptions & 0 NaN coords.
 *  6. Static audit across all Step 9 files (0 WebGL, 0 `.commit()`, 0 `setInterval`, 0 `any`/`@ts-ignore`/`TODO`,
 *     0 `window`/`document` in `DeckCanvasPainter.ts` and `canvasRender.worker.ts`).
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import {
  DEFAULT_NEUTRAL_ACCENT,
  PHRASE_ARCHETYPE_LABELS,
  type CanvasArtworkLike,
  type CanvasWorkerOutboundMessage,
  type PhraseSlot,
  type RendererCommand,
  type TransportRenderAnchor,
  type WaveformMipmap3Band,
  type WaveformOverlayMarkers,
} from '../src/contracts';
import {
  clampCanvasDpr,
  detectOffscreenCanvas2DSupport,
  hasCanvasBeenTransferred,
  resetCanvasCapabilityCacheForTesting,
  tryTransferCanvasToOffscreen,
  type CanvasWorkerLike,
  type OffscreenCanvasLike,
  type TransferableCanvasLike,
} from '../src/ui/canvas/CanvasCapabilities';
import {
  DeckCanvasPainter,
  DeckJogPainter,
  DeckWaveformPainter,
  VINYL_33_RPM_PERIOD_SEC,
  computeVinylAngleRad,
  interpolateVisualTrackSec,
  type Canvas2DContextLike,
  type ScratchCanvasLike,
} from '../src/ui/canvas/DeckCanvasPainter';
import { DeckCanvasHost } from '../src/ui/canvas/DeckCanvasHost';
import {
  createCanvasWorkerController,
  type CanvasWorkerController,
} from '../src/workers/canvasRender.worker';

const ROOT = process.cwd();

// ============================================================================
// Headless Recording Canvas 2D Context & Worker Harness
// ============================================================================

interface RecordedContextStats {
  totalCalls: number;
  fillRectCalls: number;
  arcCalls: number;
  drawImageCalls: number;
  rotateAngles: number[];
  textsDrawn: string[];
}

function assertAllFinite(op: string, values: ReadonlyArray<number | undefined>): void {
  for (let i = 0; i < values.length; i++) {
    const v = values[i];
    if (v !== undefined && !Number.isFinite(v)) {
      throw new Error(`Non-finite numeric coordinate in ctx.${op} arg[${i}]: ${String(v)}`);
    }
  }
}

function createRecordingContext(): { ctx: Canvas2DContextLike; stats: RecordedContextStats } {
  const stats: RecordedContextStats = {
    totalCalls: 0,
    fillRectCalls: 0,
    arcCalls: 0,
    drawImageCalls: 0,
    rotateAngles: [],
    textsDrawn: [],
  };

  const ctx: Canvas2DContextLike = {
    fillStyle: '#0A0A0C',
    strokeStyle: '#E4E4E8',
    lineWidth: 1,
    lineCap: 'butt',
    globalAlpha: 1,
    font: '10px monospace',
    textAlign: 'left',
    textBaseline: 'alphabetic',
    setTransform(a, b, c, d, e, f) {
      assertAllFinite('setTransform', [a, b, c, d, e, f]);
      stats.totalCalls += 1;
    },
    save() {
      stats.totalCalls += 1;
    },
    restore() {
      stats.totalCalls += 1;
    },
    clearRect(x, y, w, h) {
      assertAllFinite('clearRect', [x, y, w, h]);
      stats.totalCalls += 1;
    },
    fillRect(x, y, w, h) {
      assertAllFinite('fillRect', [x, y, w, h]);
      stats.totalCalls += 1;
      stats.fillRectCalls += 1;
    },
    strokeRect(x, y, w, h) {
      assertAllFinite('strokeRect', [x, y, w, h]);
      stats.totalCalls += 1;
    },
    beginPath() {
      stats.totalCalls += 1;
    },
    closePath() {
      stats.totalCalls += 1;
    },
    moveTo(x, y) {
      assertAllFinite('moveTo', [x, y]);
      stats.totalCalls += 1;
    },
    lineTo(x, y) {
      assertAllFinite('lineTo', [x, y]);
      stats.totalCalls += 1;
    },
    arc(x, y, r, sa, ea) {
      assertAllFinite('arc', [x, y, r, sa, ea]);
      assert.ok(r >= 0, `Negative arc radius: ${r}`);
      stats.totalCalls += 1;
      stats.arcCalls += 1;
    },
    clip() {
      stats.totalCalls += 1;
    },
    fill() {
      stats.totalCalls += 1;
    },
    stroke() {
      stats.totalCalls += 1;
    },
    translate(x, y) {
      assertAllFinite('translate', [x, y]);
      stats.totalCalls += 1;
    },
    rotate(angle) {
      assertAllFinite('rotate', [angle]);
      stats.totalCalls += 1;
      stats.rotateAngles.push(angle);
    },
    drawImage(_img, sx, sy, sw, sh, dx, dy, dw, dh) {
      assertAllFinite('drawImage', [sx, sy, sw, sh, dx, dy, dw, dh]);
      stats.totalCalls += 1;
      stats.drawImageCalls += 1;
    },
    fillText(text, x, y, maxWidth) {
      assertAllFinite('fillText', [x, y, maxWidth]);
      stats.totalCalls += 1;
      stats.textsDrawn.push(text);
    },
  };

  return { ctx, stats };
}

class FakeFrameClock {
  nowMs = 1_700_000_000_000;
  private nextId = 1;
  private pending = new Map<number, (tsMs: number) => void>();

  readonly scheduleFrame = (cb: (tsMs: number) => void): number => {
    const id = this.nextId++;
    this.pending.set(id, cb);
    return id;
  };

  readonly cancelFrame = (id: number): void => {
    this.pending.delete(id);
  };

  readonly nowEpochMs = (): number => this.nowMs;

  pendingCount(): number {
    return this.pending.size;
  }

  tick(deltaMs = 16.6667): number {
    this.nowMs += deltaMs;
    const entries = [...this.pending.entries()];
    this.pending.clear();
    for (const [, cb] of entries) {
      cb(this.nowMs);
    }
    return entries.length;
  }
}

interface MockOffscreenRecord {
  canvas: OffscreenCanvasLike;
  stats: RecordedContextStats;
}

function createMockOffscreen(supports2D = true): MockOffscreenRecord {
  const { ctx, stats } = createRecordingContext();
  const canvas: OffscreenCanvasLike = {
    width: 320,
    height: 120,
    getContext(contextId: '2d') {
      if (contextId !== '2d') return null;
      return supports2D ? ctx : null;
    },
  };
  return { canvas, stats };
}

function createMockHtmlCanvas(options?: {
  allowTransfer?: boolean;
  supportsOffscreen2D?: boolean;
}): {
  canvas: TransferableCanvasLike;
  getNativeTransferCalls: () => number;
  getOffscreen: () => OffscreenCanvasLike | null;
  fallbackStats: RecordedContextStats;
} {
  const { ctx: fallbackCtx, stats: fallbackStats } = createRecordingContext();
  let nativeTransferCalls = 0;
  let transferredOffscreen: OffscreenCanvasLike | null = null;
  const allowTransfer = options?.allowTransfer ?? true;
  const supportsOffscreen2D = options?.supportsOffscreen2D ?? true;

  const canvas: TransferableCanvasLike = {
    width: 320,
    height: 120,
    getContext(contextId: '2d') {
      if (contextId !== '2d') return null;
      return fallbackCtx;
    },
    ...(allowTransfer
      ? {
          transferControlToOffscreen(): OffscreenCanvasLike {
            nativeTransferCalls += 1;
            if (nativeTransferCalls > 1) {
              throw new Error('DOMException: InvalidStateError — canvas already transferred');
            }
            transferredOffscreen = createMockOffscreen(supportsOffscreen2D).canvas;
            return transferredOffscreen;
          },
        }
      : {}),
  };

  return {
    canvas,
    getNativeTransferCalls: () => nativeTransferCalls,
    getOffscreen: () => transferredOffscreen,
    fallbackStats,
  };
}

interface MockWorkerHarness {
  worker: CanvasWorkerLike;
  controller: CanvasWorkerController;
  postedCommands: Array<{ cmd: RendererCommand; transfer?: Transferable[] }>;
  terminatedCount: () => number;
}

function createMockCanvasWorker(
  clock: FakeFrameClock,
  options?: { probeSupports2D?: boolean }
): MockWorkerHarness {
  const probeSupports2D = options?.probeSupports2D ?? true;
  const msgListeners = new Set<(ev: { data: CanvasWorkerOutboundMessage }) => void>();
  const errListeners = new Set<(ev: { message?: string }) => void>();
  const postedCommands: Array<{ cmd: RendererCommand; transfer?: Transferable[] }> = [];
  let terminated = 0;

  const controller = createCanvasWorkerController(
    (outMsg) => {
      for (const listener of [...msgListeners]) {
        listener({ data: outMsg });
      }
    },
    {
      scheduleFrame: clock.scheduleFrame,
      cancelFrame: clock.cancelFrame,
      nowEpochMs: clock.nowEpochMs,
      createProbeCanvas: () => createMockOffscreen(probeSupports2D).canvas as unknown as {
        getContext(contextId: '2d', options?: CanvasRenderingContext2DSettings): Canvas2DContextLike | null;
      },
      createScratchCanvas: (w, h): ScratchCanvasLike => {
        const rec = createRecordingContext();
        return {
          width: w,
          height: h,
          getContext: () => rec.ctx,
        };
      },
    }
  );

  const worker: CanvasWorkerLike = {
    postMessage(cmd: RendererCommand, transfer?: Transferable[]) {
      postedCommands.push({ cmd, transfer });
      controller.handleCommand(cmd);
    },
    addEventListener(type, listener) {
      if (type === 'message') {
        msgListeners.add(listener as (ev: { data: CanvasWorkerOutboundMessage }) => void);
      } else {
        errListeners.add(listener as (ev: { message?: string }) => void);
      }
    },
    removeEventListener(type, listener) {
      if (type === 'message') {
        msgListeners.delete(listener as (ev: { data: CanvasWorkerOutboundMessage }) => void);
      } else {
        errListeners.delete(listener as (ev: { message?: string }) => void);
      }
    },
    terminate() {
      terminated += 1;
      msgListeners.clear();
      errListeners.clear();
    },
  };

  return {
    worker,
    controller,
    postedCommands,
    terminatedCount: () => terminated,
  };
}

class BitmapTracker {
  created = 0;
  closed = 0;
  doubleClosed = 0;

  create(width = 512, height = 512): CanvasArtworkLike {
    this.created += 1;
    let isClosed = false;
    return {
      width,
      height,
      close: () => {
        if (isClosed) {
          this.doubleClosed += 1;
          return;
        }
        isClosed = true;
        this.closed += 1;
      },
    };
  }
}

function createSyntheticWaveform(columns = 1800, durationSec = 180): WaveformMipmap3Band {
  const bands = new Uint8Array(new ArrayBuffer(columns * 3));
  for (let i = 0; i < columns; i++) {
    const phase = (i / columns) * Math.PI * 16;
    bands[i * 3] = Math.round(110 + 100 * Math.abs(Math.sin(phase)));
    bands[i * 3 + 1] = Math.round(90 + 95 * Math.abs(Math.cos(phase * 1.5)));
    bands[i * 3 + 2] = Math.round(50 + 120 * Math.abs(Math.sin(phase * 3.1)));
  }
  return { columns, durationSec, bands };
}

function createSyntheticPhrases(): readonly [PhraseSlot, PhraseSlot, PhraseSlot, PhraseSlot] {
  const makeSlot = (
    slotIndex: 0 | 1 | 2 | 3,
    archetype: 'vocal' | 'hook' | 'riser' | 'groove',
    startSec: number,
    endSec: number
  ): PhraseSlot => ({
    slotIndex,
    archetype,
    label: PHRASE_ARCHETYPE_LABELS[archetype],
    startSec,
    endSec,
    startBar: Math.round(startSec / 1.875),
    endBar: Math.round(endSec / 1.875),
    bars: Math.max(1, Math.round((endSec - startSec) / 1.875)),
    score: 0.92,
    isPinned: false,
    pinnedId: null,
    pinnedBytes: 0,
    triggerMode: 'gate',
    state: 'ready',
    alternatives: [],
  });

  return [
    makeSlot(0, 'vocal', 30, 45),
    makeSlot(1, 'hook', 60, 75),
    makeSlot(2, 'riser', 45, 60),
    makeSlot(3, 'groove', 15, 30),
  ];
}

// ============================================================================
// TEST 1: 3-step capability probe + iOS 16.3 fallback + offscreen_worker transfer
// ============================================================================

async function testCapabilityProbeAndModes(): Promise<void> {
  resetCanvasCapabilityCacheForTesting();
  const clock = new FakeFrameClock();

  // Case A: iOS <= 16.3 (no OffscreenCanvas, no transferControlToOffscreen)
  const ios163Supported = await detectOffscreenCanvas2DSupport({
    hasOffscreenCanvas: false,
    hasTransferControlToOffscreen: false,
  });
  assert.equal(ios163Supported, false, 'iOS <= 16.3 must report OffscreenCanvas 2D unsupported');

  const hostIos163 = new DeckCanvasHost({
    deckId: 'A',
    role: 'waveform',
    autoBindVisibility: false,
    capabilityEnv: {
      hasOffscreenCanvas: false,
      hasTransferControlToOffscreen: false,
    },
    scheduleFrame: clock.scheduleFrame,
    cancelFrame: clock.cancelFrame,
    nowEpochMs: clock.nowEpochMs,
  });
  const canvasA = createMockHtmlCanvas({ allowTransfer: false });
  const modeA = await hostIos163.mount(canvasA.canvas, { widthCss: 360, heightCss: 96, dpr: 3 });
  assert.equal(modeA, 'main_thread_fallback', 'iOS <= 16.3 must mount in main_thread_fallback');
  assert.equal(hostIos163.getDiagnostics().dpr, 2, '3x Retina DPR must be clamped to 2');
  hostIos163.dispose();

  // Case B: Broken WebKit OffscreenCanvas where getContext('2d') returns null inside Worker
  let brokenProbeTerminations = 0;
  const brokenSupported = await detectOffscreenCanvas2DSupport({
    hasOffscreenCanvas: true,
    hasTransferControlToOffscreen: true,
    createProbeWorker: () => {
      const h = createMockCanvasWorker(clock, { probeSupports2D: false });
      const origTerminate = h.worker.terminate;
      h.worker.terminate = () => {
        brokenProbeTerminations += 1;
        origTerminate();
      };
      return h.worker;
    },
  });
  assert.equal(brokenSupported, false, 'Broken WebKit 2D probe must return false');
  assert.equal(brokenProbeTerminations, 1, 'Broken probe worker must be terminated in finally');

  // Case C: Full iOS 16.4+ / OffscreenCanvas 2D Worker mode
  let okProbeTerminations = 0;
  let renderWorkerHarness: MockWorkerHarness | null = null;
  const hostWorker = new DeckCanvasHost({
    deckId: 'B',
    role: 'jog',
    autoBindVisibility: false,
    capabilityEnv: {
      hasOffscreenCanvas: true,
      hasTransferControlToOffscreen: true,
      createProbeWorker: () => {
        const h = createMockCanvasWorker(clock, { probeSupports2D: true });
        const origTerminate = h.worker.terminate;
        h.worker.terminate = () => {
          okProbeTerminations += 1;
          origTerminate();
        };
        return h.worker;
      },
    },
    createWorker: () => {
      renderWorkerHarness = createMockCanvasWorker(clock, { probeSupports2D: true });
      return renderWorkerHarness.worker;
    },
    scheduleFrame: clock.scheduleFrame,
    cancelFrame: clock.cancelFrame,
    nowEpochMs: clock.nowEpochMs,
  });

  const canvasC = createMockHtmlCanvas({ allowTransfer: true, supportsOffscreen2D: true });
  const modeC = await hostWorker.mount(canvasC.canvas, { widthCss: 220, heightCss: 220, dpr: 2 });
  assert.equal(modeC, 'offscreen_worker', 'Full 2D worker environment must mount offscreen_worker');
  assert.equal(okProbeTerminations, 1, 'Successful probe worker must be terminated in finally');
  assert.ok(renderWorkerHarness !== null, 'Render worker must be created');

  const initCmd = renderWorkerHarness!.postedCommands.find((c) => c.cmd.type === 'INIT');
  assert.ok(initCmd, 'INIT command must be sent to render worker');
  assert.equal(initCmd.transfer?.length, 1, 'INIT must transfer [offscreen] in transfer list');
  assert.equal(
    initCmd.transfer?.[0],
    canvasC.getOffscreen() as unknown as Transferable,
    'Transferred object must be the exact OffscreenCanvas'
  );

  hostWorker.dispose();
  assert.equal(renderWorkerHarness!.terminatedCount(), 1, 'Render worker must be terminated on dispose');
}

// ============================================================================
// TEST 2: Ironclad ImageBitmap.close() audit (0 GPU leaks in both modes)
// ============================================================================

async function testImageBitmapCloseZeroLeaks(): Promise<{
  fallbackClosed: number;
  workerClosed: number;
  postDisposeClosed: number;
}> {
  const clock = new FakeFrameClock();
  const tracker = new BitmapTracker();

  // 2A. Main-thread fallback mode: 10 sequential artwork replacements + dispose
  const fallbackHost = new DeckCanvasHost({
    deckId: 'A',
    role: 'jog',
    autoBindVisibility: false,
    capabilityEnv: { hasOffscreenCanvas: false, hasTransferControlToOffscreen: false },
    scheduleFrame: clock.scheduleFrame,
    cancelFrame: clock.cancelFrame,
    nowEpochMs: clock.nowEpochMs,
  });
  await fallbackHost.mount(createMockHtmlCanvas({ allowTransfer: false }).canvas, {
    widthCss: 200,
    heightCss: 200,
    dpr: 2,
  });

  for (let i = 0; i < 10; i++) {
    fallbackHost.setArtworkBitmap(tracker.create(512, 512));
  }
  // 9 old bitmaps must already be closed; 1 active bitmap remains until dispose
  assert.equal(tracker.created, 10);
  assert.equal(tracker.closed, 9, 'Replacing 10 bitmaps in fallback must close previous 9 immediately');
  fallbackHost.dispose();
  assert.equal(tracker.closed, 10, 'dispose() in fallback must close final active ImageBitmap');
  const fallbackClosed = tracker.closed;

  // 2B. Offscreen worker mode: 10 sequential artwork replacements + dispose
  const workerTracker = new BitmapTracker();
  let workerHarness: MockWorkerHarness | null = null;
  const workerHost = new DeckCanvasHost({
    deckId: 'B',
    role: 'jog',
    autoBindVisibility: false,
    capabilityEnv: {
      hasOffscreenCanvas: true,
      hasTransferControlToOffscreen: true,
      createProbeWorker: () => createMockCanvasWorker(clock, { probeSupports2D: true }).worker,
    },
    createWorker: () => {
      workerHarness = createMockCanvasWorker(clock, { probeSupports2D: true });
      return workerHarness.worker;
    },
    scheduleFrame: clock.scheduleFrame,
    cancelFrame: clock.cancelFrame,
    nowEpochMs: clock.nowEpochMs,
  });
  await workerHost.mount(createMockHtmlCanvas({ allowTransfer: true }).canvas, {
    widthCss: 200,
    heightCss: 200,
    dpr: 2,
  });

  for (let i = 0; i < 10; i++) {
    workerHost.setArtworkBitmap(workerTracker.create(512, 512));
  }
  const artworkPosts = workerHarness!.postedCommands.filter((c) => c.cmd.type === 'SET_ARTWORK');
  assert.equal(artworkPosts.length, 10, 'All 10 SET_ARTWORK commands must be sent to worker');
  for (const post of artworkPosts) {
    assert.equal(post.transfer?.length, 1, 'Every non-null SET_ARTWORK must transfer [bitmap]');
  }
  assert.equal(workerTracker.closed, 9, 'Worker painter must close 9 superseded ImageBitmaps immediately');
  workerHost.dispose();
  assert.equal(workerTracker.closed, 10, 'Worker DISPOSE must close final active ImageBitmap');
  const workerClosed = workerTracker.closed;

  // 2C. Post-dispose artwork transfer safety (must close immediately, 0 leak)
  const postDisposeTracker = new BitmapTracker();
  workerHost.setArtworkBitmap(postDisposeTracker.create(256, 256));
  fallbackHost.setArtworkBitmap(postDisposeTracker.create(256, 256));
  assert.equal(postDisposeTracker.created, 2);
  assert.equal(postDisposeTracker.closed, 2, 'Bitmaps passed after dispose() must be closed immediately');
  assert.equal(tracker.doubleClosed, 0, 'No double-close in fallback');
  assert.equal(workerTracker.doubleClosed, 0, 'No double-close in worker');

  return {
    fallbackClosed,
    workerClosed,
    postDisposeClosed: postDisposeTracker.closed,
  };
}

// ============================================================================
// TEST 3: Duplicate transferControlToOffscreen guard & DPR clamp
// ============================================================================

function testDuplicateTransferGuardAndDprClamp(): void {
  const mock = createMockHtmlCanvas({ allowTransfer: true });

  assert.equal(hasCanvasBeenTransferred(mock.canvas), false);
  const first = tryTransferCanvasToOffscreen(mock.canvas);
  assert.ok(first !== null, 'First transferControlToOffscreen must succeed');
  assert.equal(hasCanvasBeenTransferred(mock.canvas), true);
  assert.equal(mock.getNativeTransferCalls(), 1);

  // Second call on the exact same canvas MUST return null without invoking native API again
  const second = tryTransferCanvasToOffscreen(mock.canvas);
  assert.equal(second, null, 'Duplicate transfer on same canvas must return null safely');
  assert.equal(mock.getNativeTransferCalls(), 1, 'Native transferControlToOffscreen must NEVER be called twice');

  // DPR strict clamp [1, 2]
  assert.equal(clampCanvasDpr(3.0), 2);
  assert.equal(clampCanvasDpr(2.5), 2);
  assert.equal(clampCanvasDpr(2.0), 2);
  assert.equal(clampCanvasDpr(1.5), 1.5);
  assert.equal(clampCanvasDpr(1.0), 1);
  assert.equal(clampCanvasDpr(0.5), 1);
  assert.equal(clampCanvasDpr(0), 1);
  assert.equal(clampCanvasDpr(-3), 1);
  assert.equal(clampCanvasDpr(Number.NaN), 1);
  assert.equal(clampCanvasDpr(Number.POSITIVE_INFINITY), 1);
}

// ============================================================================
// TEST 4: rAF auto-sleep, visibility pause, latency+loop math, anchor throttling
// ============================================================================

async function testAutoSleepInterpolationAndThrottling(): Promise<{
  anchorUpdatesOverOneSecond: number;
  loopInterpErrorSec: number;
}> {
  const clock = new FakeFrameClock();
  let workerHarness: MockWorkerHarness | null = null;

  const host = new DeckCanvasHost({
    deckId: 'A',
    role: 'waveform',
    autoBindVisibility: false,
    softResyncIntervalMs: 500,
    capabilityEnv: {
      hasOffscreenCanvas: true,
      hasTransferControlToOffscreen: true,
      createProbeWorker: () => createMockCanvasWorker(clock, { probeSupports2D: true }).worker,
    },
    createWorker: () => {
      workerHarness = createMockCanvasWorker(clock, { probeSupports2D: true });
      return workerHarness.worker;
    },
    scheduleFrame: clock.scheduleFrame,
    cancelFrame: clock.cancelFrame,
    nowEpochMs: clock.nowEpochMs,
  });

  await host.mount(createMockHtmlCanvas({ allowTransfer: true }).canvas, {
    widthCss: 360,
    heightCss: 96,
    dpr: 2,
  });

  // Initial paused frame renders once, then auto-sleeps
  assert.equal(clock.pendingCount(), 1, 'Initial mount should schedule 1 dirty frame');
  clock.tick(16.67);
  assert.equal(workerHarness!.controller.getState().frameCount, 1);
  assert.equal(workerHarness!.controller.getState().sleeping, true, 'Paused worker must auto-sleep after 1 frame');
  assert.equal(clock.pendingCount(), 0, 'No pending rAF when sleeping');

  // Start playing -> continuous rAF ticks
  host.updateTransportFromAudioClock({
    hasTrack: true,
    isPlaying: true,
    trackSec: 10.0,
    playbackRate: 1.0,
    durationSec: 180.0,
    outputLatencySec: 0.0114,
    loopActive: false,
    loopStartSec: 0,
    loopEndSec: 0,
  });
  assert.equal(clock.pendingCount(), 1, 'Playing state must wake vsync loop');

  for (let i = 0; i < 5; i++) {
    clock.tick(16.67);
    assert.equal(clock.pendingCount(), 1, `Tick ${i + 1} while playing must keep scheduling next frame`);
  }
  assert.equal(workerHarness!.controller.getState().frameCount, 6);
  assert.equal(workerHarness!.controller.getState().sleeping, false);

  // Visibility hidden -> immediately cancels rAF & sleeps
  host.setVisibility(true);
  assert.equal(clock.pendingCount(), 0, 'SET_VISIBILITY(hidden: true) must cancel pending rAF immediately');
  assert.equal(workerHarness!.controller.getState().sleeping, true);

  // Visibility restored -> wakes rAF while playing
  host.setVisibility(false);
  assert.equal(clock.pendingCount(), 1, 'SET_VISIBILITY(hidden: false) must resume rAF while playing');
  clock.tick(16.67);

  // Pause -> renders 1 final dirty frame, then auto-sleeps with 0 further wakeups
  host.updateTransportFromAudioClock({
    hasTrack: true,
    isPlaying: false,
    trackSec: 10.2,
    playbackRate: 1.0,
    durationSec: 180.0,
    outputLatencySec: 0.0114,
    loopActive: false,
    loopStartSec: 0,
    loopEndSec: 0,
  });
  assert.equal(clock.pendingCount(), 1, 'Pause schedules 1 final frame');
  clock.tick(16.67);
  assert.equal(clock.pendingCount(), 0, 'After final paused frame, rAF must auto-sleep completely');
  assert.equal(workerHarness!.controller.getState().sleeping, true);

  // Verify anchor-only throttling (60 calls over 1000 ms during continuous playback -> <= 3 messages)
  const sentBefore = host.getDiagnostics().anchorUpdatesSent;
  const startClockMs = clock.nowMs;
  const baseTrack = 20.0;
  for (let frame = 0; frame < 60; frame++) {
    const elapsedSec = (frame * 16.6667) / 1000;
    clock.nowMs = startClockMs + frame * 16.6667;
    host.updateTransportFromAudioClock({
      hasTrack: true,
      isPlaying: true,
      trackSec: baseTrack + elapsedSec,
      playbackRate: 1.0,
      durationSec: 180.0,
      outputLatencySec: 0.0114,
      loopActive: false,
      loopStartSec: 0,
      loopEndSec: 0,
    });
  }
  const anchorUpdatesOverOneSecond = host.getDiagnostics().anchorUpdatesSent - sentBefore;
  assert.ok(
    anchorUpdatesOverOneSecond <= 3,
    `Expected <= 3 anchor messages per second (soft resync), got ${anchorUpdatesOverOneSecond}`
  );

  // Verify interpolateVisualTrackSec with outputLatencySec = 0.0114 and loop [32.0, 39.5]
  const loopAnchor: TransportRenderAnchor = {
    hasTrack: true,
    isPlaying: true,
    anchorTrackSec: 38.0,
    anchorEpochMs: 1_000_000,
    playbackRate: 1.0,
    durationSec: 180.0,
    outputLatencySec: 0.0114,
    loopActive: true,
    loopStartSec: 32.0,
    loopEndSec: 39.5,
    isInteracting: false,
    isTouchingPlatter: false,
    isRimBending: false,
    jogVisualOffsetRad: 0,
    hasActiveAnimation: false,
  };

  // elapsed = 2.0114 s -> compensated = 2.0000 s -> 38.0 + 2.0 = 40.0 -> wraps [32.0, 39.5) to 32.5
  const wrappedSec = interpolateVisualTrackSec(loopAnchor, 1_002_011.4);
  const loopInterpErrorSec = Math.abs(wrappedSec - 32.5);
  assert.ok(
    loopInterpErrorSec < 1e-6,
    `Loop + latency interpolation error too large: got ${wrappedSec}, expected 32.5`
  );

  // elapsed = 0.5114 s -> compensated = 0.5000 s -> 38.5 (within loop)
  const inLoopSec = interpolateVisualTrackSec(loopAnchor, 1_000_511.4);
  assert.ok(Math.abs(inLoopSec - 38.5) < 1e-6, `Expected 38.5, got ${inLoopSec}`);

  // Verify 33.33 RPM exact vinyl rotation period (1.8 s = 1 full revolution = 2*PI rad)
  assert.equal(VINYL_33_RPM_PERIOD_SEC, 1.8);
  assert.ok(
    Math.abs(computeVinylAngleRad(1.8) - Math.PI * 2) < 1e-12,
    '33.33 RPM platter must complete exactly 2*PI rad in 1.8 s'
  );

  host.dispose();
  return { anchorUpdatesOverOneSecond, loopInterpErrorSec };
}

// ============================================================================
// TEST 5: Full 2D draw pass (Waveform + Jog) with strict NaN guard
// ============================================================================

function testFullPainterDrawPass(): { waveformCalls: number; jogCalls: number } {
  const wfRec = createRecordingContext();
  const overviewRec = createRecordingContext();

  const wfPainter = new DeckWaveformPainter({
    deckId: 'A',
    role: 'waveform',
    widthCss: 390,
    heightCss: 108,
    dpr: 2,
    accent: DEFAULT_NEUTRAL_ACCENT,
    createScratchCanvas: (w, h): ScratchCanvasLike => ({
      width: w,
      height: h,
      getContext: () => overviewRec.ctx,
    }),
  });

  const wfData = createSyntheticWaveform(1800, 180);
  const overlays: WaveformOverlayMarkers = {
    bpm: 128,
    beatOffsetSec: 0.12,
    firstDownbeatSec: 0.12,
    loopActive: true,
    loopStartSec: 32,
    loopEndSec: 39.5,
    cuePointSec: 30,
    hotCues: [
      { index: 0, timeSec: 32, label: 'A' },
      { index: 1, timeSec: 36, label: 'B' },
    ],
    phraseSlots: createSyntheticPhrases(),
    activePhraseSlotIndex: 0,
    queuedPhraseSlotIndex: 2,
  };

  wfPainter.setWaveform(wfData);
  wfPainter.setOverlays(overlays);

  const playingAnchor: TransportRenderAnchor = {
    hasTrack: true,
    isPlaying: true,
    anchorTrackSec: 34.0,
    anchorEpochMs: 10_000,
    playbackRate: 1.0,
    durationSec: 180.0,
    outputLatencySec: 0.0114,
    loopActive: true,
    loopStartSec: 32.0,
    loopEndSec: 39.5,
    isInteracting: false,
    isTouchingPlatter: false,
    isRimBending: false,
    jogVisualOffsetRad: 0,
    hasActiveAnimation: false,
  };

  // Render 2 frames to verify overview cache draws in a single drawImage call per frame
  wfPainter.render(wfRec.ctx, playingAnchor, 10_050);
  const overviewBuildFills = overviewRec.stats.fillRectCalls;
  assert.ok(overviewBuildFills > 10, 'Overview cache should render waveform bars on first build');
  wfPainter.render(wfRec.ctx, playingAnchor, 10_100);
  assert.equal(
    overviewRec.stats.fillRectCalls,
    overviewBuildFills,
    'Overview cache must NOT rebuild on hot scroll frames'
  );
  assert.equal(wfRec.stats.drawImageCalls, 2, 'Each waveform frame must blit overview cache in 1 drawImage');
  assert.ok(wfRec.stats.textsDrawn.includes('ВОКАЛ'), 'Visible MIR phrase label ВОКАЛ must render');
  wfPainter.dispose();

  // Jog painter: CREATOR_PRINT fallback + ImageBitmap artwork + 30 s end warning
  const jogRec = createRecordingContext();
  const jogPainter = new DeckJogPainter({
    deckId: 'B',
    role: 'jog',
    widthCss: 220,
    heightCss: 220,
    dpr: 2,
    accent: DEFAULT_NEUTRAL_ACCENT,
  });

  // Pass 1: CREATOR_PRINT fallback (no artwork)
  jogPainter.render(jogRec.ctx, playingAnchor, 10_050);
  assert.ok(jogRec.stats.textsDrawn.includes('ARTSS'), 'CREATOR_PRINT fallback must render ARTSS emblem');
  assert.equal(jogRec.stats.drawImageCalls, 0, 'CREATOR_PRINT fallback should not call drawImage');

  // Pass 2: With ImageBitmap artwork & 30 s end-of-track warning & touch/bend indicators
  const bmpTracker = new BitmapTracker();
  jogPainter.setArtwork(bmpTracker.create(512, 512));
  const endWarnAnchor: TransportRenderAnchor = {
    ...playingAnchor,
    anchorTrackSec: 162.0,
    loopActive: false,
    isTouchingPlatter: true,
    isRimBending: true,
    jogVisualOffsetRad: 0.25,
  };
  jogPainter.render(jogRec.ctx, endWarnAnchor, 10_100);
  assert.equal(jogRec.stats.drawImageCalls, 1, 'Artwork mode must draw ImageBitmap inside circular clip');
  assert.ok(jogRec.stats.rotateAngles.length >= 2, 'Platter rotation must be applied on every frame');
  jogPainter.dispose();
  assert.equal(bmpTracker.closed, 1, 'JogPainter.dispose() must close its ImageBitmap');

  // Facade sanity check
  const facade = new DeckCanvasPainter({
    deckId: 'A',
    role: 'waveform',
    widthCss: 300,
    heightCss: 90,
    dpr: 2,
  });
  const extraBmp = bmpTracker.create(128, 128);
  facade.setArtwork(extraBmp);
  assert.equal(bmpTracker.closed, 2, 'Waveform role must immediately close any misplaced artwork bitmap');
  facade.dispose();

  return {
    waveformCalls: wfRec.stats.totalCalls,
    jogCalls: jogRec.stats.totalCalls,
  };
}

// ============================================================================
// TEST 6: Static architecture & hygiene audit across all Step 9 files
// ============================================================================

function testStaticHygieneAudit(): void {
  const step9Files = [
    'src/ui/canvas/CanvasCapabilities.ts',
    'src/ui/canvas/DeckCanvasPainter.ts',
    'src/ui/canvas/DeckCanvasHost.ts',
    'src/workers/canvasRender.worker.ts',
  ];

  const domFreeFiles = new Set([
    'src/ui/canvas/DeckCanvasPainter.ts',
    'src/workers/canvasRender.worker.ts',
  ]);

  const forbiddenWebglRe = /getContext\s*\(\s*['"]webgl2?['"]|\bwebgl2?\b/i;
  const forbiddenCommitRe = /\.commit\s*\(/;
  const forbiddenIntervalRe = /\bsetInterval\s*\(/;
  const forbiddenAnyOrTodoRe = /:\s*any\b|\bas\s+any\b|<any>|@ts-ignore|\/\/\s*TODO\b/;
  const forbiddenDomRe = /\b(window|document)\b/;

  for (const rel of step9Files) {
    const abs = path.join(ROOT, rel);
    assert.ok(fs.existsSync(abs), `Missing Step 9 file: ${rel}`);
    const raw = fs.readFileSync(abs, 'utf8');
    const codeOnly = raw.replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, '');

    assert.ok(!forbiddenWebglRe.test(codeOnly), `Forbidden WebGL reference in ${rel}`);
    assert.ok(!forbiddenCommitRe.test(codeOnly), `Forbidden OffscreenCanvas .commit() in ${rel}`);
    assert.ok(!forbiddenIntervalRe.test(codeOnly), `Forbidden setInterval() in ${rel}`);
    assert.ok(!forbiddenAnyOrTodoRe.test(raw), `Forbidden any/@ts-ignore/TODO in ${rel}`);

    if (domFreeFiles.has(rel)) {
      assert.ok(
        !forbiddenDomRe.test(codeOnly),
        `DOM reference (window/document) forbidden in worker-safe module ${rel}`
      );
    }
  }
}

async function main(): Promise<void> {
  await testCapabilityProbeAndModes();
  const bitmapAudit = await testImageBitmapCloseZeroLeaks();
  testDuplicateTransferGuardAndDprClamp();
  const syncAudit = await testAutoSleepInterpolationAndThrottling();
  const drawAudit = testFullPainterDrawPass();
  testStaticHygieneAudit();

  console.log(
    `[STEP20_09_METRICS] bitmapClosed=${bitmapAudit.fallbackClosed}/${bitmapAudit.workerClosed}/${bitmapAudit.postDisposeClosed} ` +
      `anchorUpdatesPerSec=${syncAudit.anchorUpdatesOverOneSecond} ` +
      `loopInterpErr=${syncAudit.loopInterpErrorSec.toExponential(2)} ` +
      `waveformCalls=${drawAudit.waveformCalls} jogCalls=${drawAudit.jogCalls}`
  );
  console.log('ALL_STEP20_09_CANVAS_ENGINE_INVARIANTS_PASSED');
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
