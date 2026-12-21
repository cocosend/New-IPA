/**
 * ARTSS DJ CREATOR — Pure Canvas 2D Deck Painter (Step 9 of 15)
 *
 * Renders both 60–120 FPS surfaces in either an OffscreenCanvas Dedicated Worker
 * or the main-thread fallback with zero DOM coupling (`0` global DOM refs):
 *  - `DeckWaveformPainter`: Cached overview strip (single `drawImage` per frame)
 *    + scrolling 3-band waveform, beatgrid/downbeats, loop fill, Hot Cues,
 *    4 MIR phrase regions (`ВОКАЛ`, `ХУК`, `РАЗГОН`, `ГРУВ`), and central playhead.
 *  - `DeckJogPainter`: True 33.33 RPM (`1.8 s/rev`) vinyl platter physics, `#0A0A0C`
 *    matte obsidian base, strobe rim, track progress ring, 30 s end-of-track warning,
 *    touch/bend indicators, circular clipped `ImageBitmap` artwork, and monochrome-graphic
 *    `CREATOR_PRINT` emblem fallback.
 *
 * Memory invariant:
 *  - Every replaced or disposed `ImageBitmap` (`CanvasArtworkLike`) is deterministically
 *    released via `.close()` to guarantee zero iOS WebKit GPU texture leaks.
 */

import type { DeckId } from '../../contracts/audio';
import type { WaveformMipmap3Band } from '../../contracts/mir';
import {
  DEFAULT_NEUTRAL_ACCENT,
  type CanvasArtworkLike,
  type CanvasSurfaceRole,
  type ExtractedThemeAccent,
  type TransportRenderAnchor,
  type WaveformOverlayMarkers,
} from '../../contracts/ui';
import { clampCanvasDpr } from './CanvasCapabilities';

/** True 33 1/3 RPM vinyl period in seconds (`60 / 33.3333... = 1.8 s/rev`). */
export const VINYL_33_RPM_PERIOD_SEC = 1.8;
const TWO_PI = Math.PI * 2;
const WAVEFORM_WINDOW_SEC = 8.0;
const END_OF_TRACK_WARN_SEC = 30.0;
const BASE_BG_HEX = '#0A0A0C';
const SURFACE_DIVIDER_HEX = '#1E1E24';
const HIGH_BAND_HEX = '#E4E4E8';
const MUTED_TEXT_HEX = '#8E8E98';

/**
 * Minimal structural Canvas 2D context interface shared by:
 *  - `CanvasRenderingContext2D`
 *  - `OffscreenCanvasRenderingContext2D`
 *  - Headless recording mocks in invariant tests
 */
export interface Canvas2DContextLike {
  fillStyle: string | CanvasGradient | CanvasPattern;
  strokeStyle: string | CanvasGradient | CanvasPattern;
  lineWidth: number;
  lineCap?: CanvasLineCap;
  globalAlpha: number;
  font: string;
  textAlign: CanvasTextAlign;
  textBaseline: CanvasTextBaseline;
  setTransform(a: number, b: number, c: number, d: number, e: number, f: number): void;
  save(): void;
  restore(): void;
  clearRect(x: number, y: number, w: number, h: number): void;
  fillRect(x: number, y: number, w: number, h: number): void;
  strokeRect(x: number, y: number, w: number, h: number): void;
  beginPath(): void;
  closePath(): void;
  moveTo(x: number, y: number): void;
  lineTo(x: number, y: number): void;
  arc(
    x: number,
    y: number,
    radius: number,
    startAngle: number,
    endAngle: number,
    counterclockwise?: boolean
  ): void;
  clip(): void;
  fill(): void;
  stroke(): void;
  translate(x: number, y: number): void;
  rotate(angle: number): void;
  drawImage(
    image: CanvasArtworkLike | ScratchCanvasLike,
    sx: number,
    sy: number,
    sw?: number,
    sh?: number,
    dx?: number,
    dy?: number,
    dw?: number,
    dh?: number
  ): void;
  fillText(text: string, x: number, y: number, maxWidth?: number): void;
}

export interface ScratchCanvasLike {
  width: number;
  height: number;
  getContext(contextId: '2d', options?: CanvasRenderingContext2DSettings): Canvas2DContextLike | null;
}

export type ScratchCanvasFactory = (widthPx: number, heightPx: number) => ScratchCanvasLike | null;

export interface DeckPainterConfig {
  readonly deckId: DeckId;
  readonly role: CanvasSurfaceRole;
  readonly widthCss: number;
  readonly heightCss: number;
  readonly dpr: number;
  readonly accent?: ExtractedThemeAccent;
  readonly createScratchCanvas?: ScratchCanvasFactory;
}

interface AccentPalette {
  readonly hex: string;
  readonly lowFill: string;
  readonly midFill: string;
  readonly loopFill: string;
  readonly loopStroke: string;
  readonly phraseFill: string;
  readonly phraseActiveFill: string;
  readonly phraseQueuedStroke: string;
  readonly glowSoft: string;
  readonly warnStroke: string;
}

function buildAccentPalette(accent: ExtractedThemeAccent): AccentPalette {
  const r = clampByte(accent.rgb.r);
  const g = clampByte(accent.rgb.g);
  const b = clampByte(accent.rgb.b);
  return {
    hex: accent.hex || DEFAULT_NEUTRAL_ACCENT.hex,
    lowFill: `rgba(${r}, ${g}, ${b}, 0.52)`,
    midFill: `rgba(${r}, ${g}, ${b}, 0.85)`,
    loopFill: `rgba(${r}, ${g}, ${b}, 0.14)`,
    loopStroke: `rgba(${r}, ${g}, ${b}, 0.72)`,
    phraseFill: `rgba(${r}, ${g}, ${b}, 0.10)`,
    phraseActiveFill: `rgba(${r}, ${g}, ${b}, 0.26)`,
    phraseQueuedStroke: `rgba(${r}, ${g}, ${b}, 0.90)`,
    glowSoft: `rgba(${r}, ${g}, ${b}, 0.28)`,
    warnStroke: 'rgba(235, 94, 85, 0.92)',
  };
}

function clampByte(v: number): number {
  if (!Number.isFinite(v)) return 228;
  return Math.max(0, Math.min(255, Math.round(v)));
}

function safeNum(v: number | undefined, fallback = 0): number {
  return typeof v === 'number' && Number.isFinite(v) ? v : fallback;
}

function clampRange(v: number, min: number, max: number): number {
  if (!Number.isFinite(v)) return min;
  if (v < min) return min;
  if (v > max) return max;
  return v;
}

function defaultCreateScratchCanvas(widthPx: number, heightPx: number): ScratchCanvasLike | null {
  if (typeof OffscreenCanvas === 'undefined') {
    return null;
  }
  const w = Math.max(1, Math.round(safeNum(widthPx, 1)));
  const h = Math.max(1, Math.round(safeNum(heightPx, 1)));
  try {
    return new OffscreenCanvas(w, h) as unknown as ScratchCanvasLike;
  } catch {
    return null;
  }
}

/**
 * Returns the current monotonic epoch timestamp in milliseconds, aligned between
 * main thread and Dedicated Workers via `performance.timeOrigin + performance.now()`.
 */
export function getMonotonicEpochMs(): number {
  if (typeof performance !== 'undefined') {
    const origin =
      typeof performance.timeOrigin === 'number' && Number.isFinite(performance.timeOrigin)
        ? performance.timeOrigin
        : 0;
    const now = performance.now();
    if (Number.isFinite(now)) {
      return origin > 0 ? origin + now : Date.now();
    }
  }
  return Date.now();
}

/**
 * Creates a safe idle `TransportRenderAnchor` for freshly mounted canvases.
 */
export function createIdleTransportAnchor(nowEpochMs = getMonotonicEpochMs()): TransportRenderAnchor {
  return {
    hasTrack: false,
    isPlaying: false,
    anchorTrackSec: 0,
    anchorEpochMs: safeNum(nowEpochMs, 0),
    playbackRate: 1,
    durationSec: 0,
    outputLatencySec: 0,
    loopActive: false,
    loopStartSec: 0,
    loopEndSec: 0,
    isInteracting: false,
    isTouchingPlatter: false,
    isRimBending: false,
    jogVisualOffsetRad: 0,
    hasActiveAnimation: false,
  };
}

/**
 * Locally extrapolates visual track time (in seconds) from a `TransportRenderAnchor`,
 * compensating for `outputLatencySec` and wrapping modularly inside active loops.
 *
 * Eliminates 60 Hz postMessage playhead spam while keeping audio/visual phase lock.
 */
export function interpolateVisualTrackSec(
  anchor: TransportRenderAnchor,
  nowEpochMs: number = getMonotonicEpochMs()
): number {
  if (!anchor.hasTrack) {
    return 0;
  }

  const durationSec = Math.max(0, safeNum(anchor.durationSec, 0));
  const baseTrackSec = safeNum(anchor.anchorTrackSec, 0);

  if (!anchor.isPlaying) {
    return durationSec > 0 ? clampRange(baseTrackSec, 0, durationSec) : Math.max(0, baseTrackSec);
  }

  const rate = safeNum(anchor.playbackRate, 1);
  const latencySec = Math.max(0, safeNum(anchor.outputLatencySec, 0));
  const elapsedSec = (safeNum(nowEpochMs, anchor.anchorEpochMs) - safeNum(anchor.anchorEpochMs, 0)) / 1000;
  const compensatedElapsedSec = elapsedSec - latencySec;
  let trackSec = baseTrackSec + compensatedElapsedSec * rate;

  if (anchor.loopActive) {
    const loopStart = Math.max(0, safeNum(anchor.loopStartSec, 0));
    const loopEnd = Math.max(loopStart, safeNum(anchor.loopEndSec, loopStart));
    const span = loopEnd - loopStart;
    if (span > 1e-4 && trackSec >= loopStart) {
      const wrapped = (((trackSec - loopStart) % span) + span) % span;
      trackSec = loopStart + wrapped;
    }
  }

  return durationSec > 0 ? clampRange(trackSec, 0, durationSec) : Math.max(0, trackSec);
}

/**
 * Checks whether the track is within the 30-second end-of-track visual warning window.
 */
export function isWithinEndOfTrackWarning(
  anchor: TransportRenderAnchor,
  visualTrackSec: number
): boolean {
  if (!anchor.hasTrack || !anchor.isPlaying) return false;
  const dur = safeNum(anchor.durationSec, 0);
  if (dur <= END_OF_TRACK_WARN_SEC) return false;
  const remaining = dur - visualTrackSec;
  return remaining > 0 && remaining <= END_OF_TRACK_WARN_SEC;
}

/**
 * Computes exact 33.33 RPM platter rotation angle in radians for a given track position.
 */
export function computeVinylAngleRad(trackSec: number, visualOffsetRad = 0): number {
  const safeTrack = safeNum(trackSec, 0);
  const safeOffset = safeNum(visualOffsetRad, 0);
  return (safeTrack / VINYL_33_RPM_PERIOD_SEC) * TWO_PI + safeOffset;
}

// ============================================================================
// 1. DeckWaveformPainter
// ============================================================================

export class DeckWaveformPainter {
  private readonly deckId: DeckId;
  private readonly createScratchCanvas: ScratchCanvasFactory;
  private widthCss: number;
  private heightCss: number;
  private dpr: number;
  private palette: AccentPalette;
  private waveform: WaveformMipmap3Band | null = null;
  private overlays: WaveformOverlayMarkers | null = null;

  private overviewCanvas: ScratchCanvasLike | null = null;
  private overviewDirty = true;
  private overviewWidthPx = 0;
  private overviewHeightPx = 0;

  constructor(config: DeckPainterConfig) {
    this.deckId = config.deckId;
    this.createScratchCanvas = config.createScratchCanvas ?? defaultCreateScratchCanvas;
    this.widthCss = Math.max(1, safeNum(config.widthCss, 320));
    this.heightCss = Math.max(1, safeNum(config.heightCss, 96));
    this.dpr = clampCanvasDpr(config.dpr);
    this.palette = buildAccentPalette(config.accent ?? DEFAULT_NEUTRAL_ACCENT);
  }

  resize(widthCss: number, heightCss: number, dpr: number): void {
    const nextW = Math.max(1, safeNum(widthCss, this.widthCss));
    const nextH = Math.max(1, safeNum(heightCss, this.heightCss));
    const nextDpr = clampCanvasDpr(dpr);
    if (nextW !== this.widthCss || nextH !== this.heightCss || nextDpr !== this.dpr) {
      this.widthCss = nextW;
      this.heightCss = nextH;
      this.dpr = nextDpr;
      this.overviewDirty = true;
    }
  }

  setWaveform(waveform: WaveformMipmap3Band | null): void {
    this.waveform = waveform;
    this.overviewDirty = true;
  }

  setOverlays(overlays: WaveformOverlayMarkers | null): void {
    this.overlays = overlays;
    this.overviewDirty = true;
  }

  setAccent(accent: ExtractedThemeAccent): void {
    this.palette = buildAccentPalette(accent);
    this.overviewDirty = true;
  }

  private getOverviewHeightCss(): number {
    return Math.max(14, Math.min(28, Math.round(this.heightCss * 0.24)));
  }

  private rebuildOverviewCacheIfNeeded(): void {
    if (!this.overviewDirty) return;
    this.overviewDirty = false;

    const overviewH = this.getOverviewHeightCss();
    const targetW = Math.max(1, Math.round(this.widthCss * this.dpr));
    const targetH = Math.max(1, Math.round(overviewH * this.dpr));

    if (
      !this.overviewCanvas ||
      this.overviewWidthPx !== targetW ||
      this.overviewHeightPx !== targetH
    ) {
      this.overviewCanvas = this.createScratchCanvas(targetW, targetH);
      this.overviewWidthPx = targetW;
      this.overviewHeightPx = targetH;
    }

    if (!this.overviewCanvas) return;
    const octx = this.overviewCanvas.getContext('2d', { alpha: false });
    if (!octx) return;

    octx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    this.drawOverviewStripInto(octx, this.widthCss, overviewH);
  }

  private drawOverviewStripInto(
    ctx: Canvas2DContextLike,
    w: number,
    h: number
  ): void {
    ctx.fillStyle = BASE_BG_HEX;
    ctx.fillRect(0, 0, w, h);

    const wf = this.waveform;
    const durationSec = wf && wf.durationSec > 0 ? wf.durationSec : 0;

    // 4 MIR phrase region bands on overview
    if (this.overlays?.phraseSlots && durationSec > 0) {
      for (let i = 0; i < 4; i++) {
        const slot = this.overlays.phraseSlots[i];
        if (!slot || slot.endSec <= slot.startSec) continue;
        const x0 = clampRange((slot.startSec / durationSec) * w, 0, w);
        const x1 = clampRange((slot.endSec / durationSec) * w, x0, w);
        const isActive = this.overlays.activePhraseSlotIndex === i;
        ctx.fillStyle = isActive ? this.palette.phraseActiveFill : this.palette.phraseFill;
        ctx.fillRect(x0, 0, Math.max(1, x1 - x0), h);
      }
    }

    // 3-band compact overview waveform bars
    if (wf && wf.columns > 0 && wf.bands.length >= wf.columns * 3) {
      const cols = wf.columns;
      const midY = h * 0.5;
      const maxAmp = Math.max(2, h * 0.44);
      const stepPx = Math.max(1, Math.floor(w / Math.min(w, cols)));
      for (let px = 0; px < w; px += stepPx) {
        const colIdx = Math.min(cols - 1, Math.floor((px / w) * cols));
        const base = colIdx * 3;
        const low = (wf.bands[base] ?? 0) / 255;
        const mid = (wf.bands[base + 1] ?? 0) / 255;
        const high = (wf.bands[base + 2] ?? 0) / 255;
        const combined = Math.min(1, low * 0.65 + mid * 0.35 + high * 0.2);
        const barH = Math.max(1, combined * maxAmp);
        ctx.fillStyle = high > 0.55 ? HIGH_BAND_HEX : this.palette.midFill;
        ctx.fillRect(px, midY - barH, stepPx, barH * 2);
      }
    }

    // Bottom divider
    ctx.fillStyle = SURFACE_DIVIDER_HEX;
    ctx.fillRect(0, h - 1, w, 1);
  }

  render(
    ctx: Canvas2DContextLike,
    anchor: TransportRenderAnchor,
    nowEpochMs: number
  ): void {
    const w = this.widthCss;
    const h = this.heightCss;
    const overviewH = this.getOverviewHeightCss();
    const detailY = overviewH;
    const detailH = Math.max(12, h - overviewH);
    const centerX = w * 0.5;

    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    ctx.globalAlpha = 1;
    ctx.fillStyle = BASE_BG_HEX;
    ctx.fillRect(0, 0, w, h);

    const visualSec = interpolateVisualTrackSec(anchor, nowEpochMs);
    const durationSec = Math.max(
      0,
      safeNum(anchor.durationSec, this.waveform?.durationSec ?? 0)
    );

    // 1. Overview strip (single cached drawImage when scratch canvas is available)
    this.rebuildOverviewCacheIfNeeded();
    if (this.overviewCanvas) {
      ctx.drawImage(
        this.overviewCanvas,
        0,
        0,
        this.overviewWidthPx,
        this.overviewHeightPx,
        0,
        0,
        w,
        overviewH
      );
    } else {
      this.drawOverviewStripInto(ctx, w, overviewH);
    }

    // Overview playhead & viewport window box
    if (durationSec > 0) {
      const ovPlayX = clampRange((visualSec / durationSec) * w, 0, w);
      const winHalfW = clampRange((WAVEFORM_WINDOW_SEC * 0.5 / durationSec) * w, 2, w * 0.5);
      ctx.fillStyle = 'rgba(255, 255, 255, 0.08)';
      ctx.fillRect(clampRange(ovPlayX - winHalfW, 0, w), 1, Math.min(w, winHalfW * 2), overviewH - 2);
      ctx.fillStyle = '#FFFFFF';
      ctx.fillRect(clampRange(ovPlayX - 0.75, 0, w - 1.5), 0, 1.5, overviewH - 1);
    }

    if (!anchor.hasTrack || !this.waveform || this.waveform.columns <= 0) {
      // Idle monochrome deck state
      ctx.strokeStyle = SURFACE_DIVIDER_HEX;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(0, detailY + detailH * 0.5);
      ctx.lineTo(w, detailY + detailH * 0.5);
      ctx.stroke();

      ctx.fillStyle = MUTED_TEXT_HEX;
      ctx.font = '600 11px ui-monospace, SFMono-Regular, Menlo, monospace';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(`DECK ${this.deckId} // NO TRACK`, centerX, detailY + detailH * 0.5 - 10);
      return;
    }

    const pxPerSec = w / WAVEFORM_WINDOW_SEC;
    const windowStartSec = visualSec - WAVEFORM_WINDOW_SEC * 0.5;
    const windowEndSec = visualSec + WAVEFORM_WINDOW_SEC * 0.5;
    const timeToX = (tSec: number): number => centerX + (tSec - visualSec) * pxPerSec;

    // 2. MIR 4-phrase regions (`ВОКАЛ`, `ХУК`, `РАЗГОН`, `ГРУВ`) in scrolling detail pane
    const overlays = this.overlays;
    if (overlays?.phraseSlots) {
      for (let i = 0; i < 4; i++) {
        const slot = overlays.phraseSlots[i];
        if (!slot || slot.endSec <= windowStartSec || slot.startSec >= windowEndSec) continue;
        const x0 = clampRange(timeToX(slot.startSec), 0, w);
        const x1 = clampRange(timeToX(slot.endSec), x0, w);
        const bw = x1 - x0;
        if (bw <= 0.5) continue;

        const isActive = overlays.activePhraseSlotIndex === i;
        const isQueued = overlays.queuedPhraseSlotIndex === i;
        ctx.fillStyle = isActive ? this.palette.phraseActiveFill : this.palette.phraseFill;
        ctx.fillRect(x0, detailY, bw, detailH);

        if (isActive || isQueued) {
          ctx.strokeStyle = this.palette.phraseQueuedStroke;
          ctx.lineWidth = isActive ? 1.5 : 1;
          ctx.strokeRect(x0 + 0.5, detailY + 0.5, Math.max(1, bw - 1), Math.max(1, detailH - 1));
        }

        if (bw >= 34) {
          ctx.fillStyle = isActive ? '#FFFFFF' : this.palette.hex;
          ctx.font = '600 9px ui-monospace, SFMono-Regular, Menlo, monospace';
          ctx.textAlign = 'left';
          ctx.textBaseline = 'top';
          ctx.fillText(slot.label, x0 + 4, detailY + 3);
        }
      }
    }

    // 3. Active loop overlay fill
    const loopActive = anchor.loopActive || Boolean(overlays?.loopActive);
    const loopStartSec = anchor.loopActive ? anchor.loopStartSec : (overlays?.loopStartSec ?? 0);
    const loopEndSec = anchor.loopActive ? anchor.loopEndSec : (overlays?.loopEndSec ?? 0);
    if (loopActive && loopEndSec > loopStartSec && loopEndSec > windowStartSec && loopStartSec < windowEndSec) {
      const lx0 = clampRange(timeToX(loopStartSec), 0, w);
      const lx1 = clampRange(timeToX(loopEndSec), lx0, w);
      ctx.fillStyle = this.palette.loopFill;
      ctx.fillRect(lx0, detailY, lx1 - lx0, detailH);
      ctx.fillStyle = this.palette.loopStroke;
      ctx.fillRect(lx0, detailY, lx1 - lx0, 2);
    }

    // 4. Beatgrid & 4/4 Downbeats
    const bpm = overlays && Number.isFinite(overlays.bpm) && overlays.bpm > 20 ? overlays.bpm : 0;
    if (bpm > 0) {
      const beatSec = 60 / bpm;
      const downbeatOrigin = safeNum(overlays?.firstDownbeatSec, safeNum(overlays?.beatOffsetSec, 0));
      const firstBeatIndex = Math.floor((windowStartSec - downbeatOrigin) / beatSec);
      const lastBeatIndex = Math.ceil((windowEndSec - downbeatOrigin) / beatSec);
      const maxBeats = Math.min(lastBeatIndex, firstBeatIndex + 128);

      for (let bi = firstBeatIndex; bi <= maxBeats; bi++) {
        const bt = downbeatOrigin + bi * beatSec;
        if (bt < 0 || bt > durationSec) continue;
        const bx = timeToX(bt);
        if (bx < -2 || bx > w + 2) continue;
        const isDownbeat = ((bi % 4) + 4) % 4 === 0;
        ctx.fillStyle = isDownbeat ? this.palette.hex : 'rgba(228, 228, 232, 0.18)';
        ctx.fillRect(bx, detailY, isDownbeat ? 1.5 : 1, isDownbeat ? detailH : detailH * 0.25);
        if (!isDownbeat) {
          ctx.fillRect(bx, detailY + detailH * 0.75, 1, detailH * 0.25);
        }
      }
    }

    // 5. Scrolling 3-band detail waveform (Low / Mid / High)
    const wf = this.waveform;
    const cols = wf.columns;
    const wfDur = wf.durationSec > 0 ? wf.durationSec : durationSec;
    if (wfDur > 0 && wf.bands.length >= cols * 3) {
      const midY = detailY + detailH * 0.5;
      const maxHalfH = Math.max(4, detailH * 0.44);
      const barStep = 2;

      for (let x = 0; x < w; x += barStep) {
        const t = windowStartSec + (x / w) * WAVEFORM_WINDOW_SEC;
        if (t < 0 || t > wfDur) continue;
        const colIdx = clampRange(Math.floor((t / wfDur) * cols), 0, cols - 1);
        const base = colIdx * 3;
        const low = (wf.bands[base] ?? 0) / 255;
        const mid = (wf.bands[base + 1] ?? 0) / 255;
        const high = (wf.bands[base + 2] ?? 0) / 255;

        const lowH = low * maxHalfH;
        const midH = mid * maxHalfH * 0.78;
        const highH = high * maxHalfH * 0.52;

        if (lowH > 0.5) {
          ctx.fillStyle = this.palette.lowFill;
          ctx.fillRect(x, midY - lowH, barStep - 0.5, lowH * 2);
        }
        if (midH > 0.5) {
          ctx.fillStyle = this.palette.midFill;
          ctx.fillRect(x, midY - midH, barStep - 0.5, midH * 2);
        }
        if (highH > 0.5) {
          ctx.fillStyle = HIGH_BAND_HEX;
          ctx.fillRect(x, midY - highH, barStep - 0.5, highH * 2);
        }
      }
    }

    // 6. Cue point & Hot Cue flags
    if (overlays) {
      if (overlays.cuePointSec !== null && Number.isFinite(overlays.cuePointSec)) {
        const cx = timeToX(overlays.cuePointSec);
        if (cx >= -6 && cx <= w + 6) {
          ctx.fillStyle = '#FFFFFF';
          ctx.beginPath();
          ctx.moveTo(cx, detailY);
          ctx.lineTo(cx - 4, detailY + 6);
          ctx.lineTo(cx + 4, detailY + 6);
          ctx.closePath();
          ctx.fill();
        }
      }

      for (let i = 0; i < overlays.hotCues.length; i++) {
        const hc = overlays.hotCues[i];
        if (!hc || !Number.isFinite(hc.timeSec)) continue;
        const hx = timeToX(hc.timeSec);
        if (hx < -8 || hx > w + 8) continue;
        ctx.fillStyle = hc.colorHex ?? this.palette.hex;
        ctx.fillRect(hx - 0.5, detailY, 1.5, detailH);
        ctx.fillRect(hx, detailY, 11, 10);
        ctx.fillStyle = BASE_BG_HEX;
        ctx.font = '700 8px ui-monospace, SFMono-Regular, Menlo, monospace';
        ctx.textAlign = 'left';
        ctx.textBaseline = 'top';
        ctx.fillText(hc.label ?? String(hc.index + 1), hx + 2, detailY + 1);
      }
    }

    // 7. Central playhead
    ctx.fillStyle = '#FFFFFF';
    ctx.fillRect(centerX - 1, detailY, 2, detailH);
  }

  dispose(): void {
    this.overviewCanvas = null;
    this.waveform = null;
    this.overlays = null;
  }
}

// ============================================================================
// 2. DeckJogPainter
// ============================================================================

export class DeckJogPainter {
  private readonly deckId: DeckId;
  private widthCss: number;
  private heightCss: number;
  private dpr: number;
  private palette: AccentPalette;
  private artwork: CanvasArtworkLike | null = null;
  private disposed = false;

  constructor(config: DeckPainterConfig) {
    this.deckId = config.deckId;
    this.widthCss = Math.max(1, safeNum(config.widthCss, 220));
    this.heightCss = Math.max(1, safeNum(config.heightCss, 220));
    this.dpr = clampCanvasDpr(config.dpr);
    this.palette = buildAccentPalette(config.accent ?? DEFAULT_NEUTRAL_ACCENT);
  }

  resize(widthCss: number, heightCss: number, dpr: number): void {
    this.widthCss = Math.max(1, safeNum(widthCss, this.widthCss));
    this.heightCss = Math.max(1, safeNum(heightCss, this.heightCss));
    this.dpr = clampCanvasDpr(dpr);
  }

  setAccent(accent: ExtractedThemeAccent): void {
    this.palette = buildAccentPalette(accent);
  }

  /**
   * Atomically replaces the active platter artwork (`ImageBitmap`).
   * Deterministically calls `.close()` on any superseded bitmap (or immediately on
   * the incoming bitmap if this painter has already been disposed).
   */
  setArtwork(nextBitmap: CanvasArtworkLike | null): void {
    if (this.disposed) {
      if (nextBitmap) {
        try {
          nextBitmap.close();
        } catch {
          // ignore double-close
        }
      }
      return;
    }

    if (this.artwork && this.artwork !== nextBitmap) {
      try {
        this.artwork.close();
      } catch {
        // ignore double-close
      }
    }
    this.artwork = nextBitmap;
  }

  hasArtwork(): boolean {
    return this.artwork !== null;
  }

  render(
    ctx: Canvas2DContextLike,
    anchor: TransportRenderAnchor,
    nowEpochMs: number
  ): void {
    const w = this.widthCss;
    const h = this.heightCss;
    const cx = w * 0.5;
    const cy = h * 0.5;
    const outerRadius = Math.max(16, Math.min(w, h) * 0.48);
    const rimRadius = outerRadius * 0.94;
    const discRadius = outerRadius * 0.82;
    const spindleRadius = Math.max(4, discRadius * 0.085);

    const visualSec = interpolateVisualTrackSec(anchor, nowEpochMs);
    const durationSec = Math.max(0, safeNum(anchor.durationSec, 0));
    const progress = durationSec > 0 ? clampRange(visualSec / durationSec, 0, 1) : 0;
    const theta = computeVinylAngleRad(visualSec, anchor.jogVisualOffsetRad);
    const endWarn = isWithinEndOfTrackWarning(anchor, visualSec);

    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    ctx.globalAlpha = 1;
    ctx.fillStyle = BASE_BG_HEX;
    ctx.fillRect(0, 0, w, h);

    // 1. Matte obsidian outer bezel
    ctx.beginPath();
    ctx.arc(cx, cy, outerRadius, 0, TWO_PI);
    ctx.fillStyle = '#111115';
    ctx.fill();
    ctx.strokeStyle = anchor.isRimBending ? this.palette.hex : '#24242C';
    ctx.lineWidth = anchor.isRimBending ? 2 : 1;
    ctx.stroke();

    // 2. Precision 60-dot strobe rim
    const strobeCount = 60;
    const strobeOffset = theta * 0.25;
    for (let i = 0; i < strobeCount; i++) {
      const a = strobeOffset + (i / strobeCount) * TWO_PI;
      const isMajor = i % 5 === 0;
      const r0 = rimRadius - (isMajor ? 4 : 2.2);
      const r1 = rimRadius;
      ctx.beginPath();
      ctx.moveTo(cx + Math.cos(a) * r0, cy + Math.sin(a) * r0);
      ctx.lineTo(cx + Math.cos(a) * r1, cy + Math.sin(a) * r1);
      ctx.strokeStyle = isMajor ? 'rgba(228, 228, 232, 0.34)' : 'rgba(228, 228, 232, 0.14)';
      ctx.lineWidth = isMajor ? 1.4 : 0.9;
      ctx.stroke();
    }

    // 3. Track progress ring + 30 s end-of-track pulse warning
    const ringRadius = outerRadius * 0.875;
    ctx.beginPath();
    ctx.arc(cx, cy, ringRadius, 0, TWO_PI);
    ctx.strokeStyle = '#1C1C22';
    ctx.lineWidth = 3;
    ctx.stroke();

    if (anchor.hasTrack && progress > 0) {
      const startAngle = -Math.PI * 0.5;
      const endAngle = startAngle + progress * TWO_PI;
      const pulseAlpha = endWarn
        ? 0.55 + 0.45 * Math.abs(Math.sin((safeNum(nowEpochMs, 0) / 1000) * Math.PI * 2.2))
        : 1;
      ctx.save();
      ctx.globalAlpha = pulseAlpha;
      ctx.beginPath();
      ctx.arc(cx, cy, ringRadius, startAngle, endAngle);
      ctx.strokeStyle = endWarn ? this.palette.warnStroke : this.palette.hex;
      ctx.lineWidth = 3;
      ctx.lineCap = 'round';
      ctx.stroke();
      ctx.restore();
    }

    // 4. Touch / scratch & pitch-bend tactile ring highlight
    if (anchor.isTouchingPlatter || anchor.isRimBending) {
      ctx.beginPath();
      ctx.arc(cx, cy, discRadius + 2.5, 0, TWO_PI);
      ctx.strokeStyle = anchor.isTouchingPlatter ? this.palette.hex : this.palette.glowSoft;
      ctx.lineWidth = anchor.isTouchingPlatter ? 2.2 : 1.6;
      ctx.stroke();
    }

    // 5. Rotating circular platter (clipped `ImageBitmap` OR monochrome-graphic `CREATOR_PRINT`)
    ctx.save();
    ctx.beginPath();
    ctx.arc(cx, cy, discRadius, 0, TWO_PI);
    ctx.clip();

    ctx.translate(cx, cy);
    ctx.rotate(theta);

    if (this.artwork && this.artwork.width > 0 && this.artwork.height > 0) {
      const imgW = this.artwork.width;
      const imgH = this.artwork.height;
      const side = Math.min(imgW, imgH);
      const sx = (imgW - side) * 0.5;
      const sy = (imgH - side) * 0.5;
      ctx.drawImage(
        this.artwork,
        sx,
        sy,
        side,
        side,
        -discRadius,
        -discRadius,
        discRadius * 2,
        discRadius * 2
      );

      // Subtle vinyl groove sheen over custom artwork
      ctx.strokeStyle = 'rgba(10, 10, 12, 0.24)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.arc(0, 0, discRadius * 0.72, 0, TWO_PI);
      ctx.stroke();
    } else {
      this.drawCreatorPrintEmblem(ctx, discRadius);
    }

    // Crisp rotating 12-o'clock vinyl cue needle on platter
    ctx.beginPath();
    ctx.moveTo(0, -discRadius * 0.34);
    ctx.lineTo(0, -discRadius * 0.94);
    ctx.strokeStyle = this.palette.hex;
    ctx.lineWidth = 2.4;
    ctx.lineCap = 'round';
    ctx.stroke();

    ctx.restore();

    // 6. Fixed 12-o'clock reference notch on outer bezel
    ctx.beginPath();
    ctx.moveTo(cx, cy - outerRadius + 1);
    ctx.lineTo(cx, cy - discRadius - 4);
    ctx.strokeStyle = '#FFFFFF';
    ctx.lineWidth = 2;
    ctx.stroke();

    // 7. Center spindle cap
    ctx.beginPath();
    ctx.arc(cx, cy, spindleRadius, 0, TWO_PI);
    ctx.fillStyle = '#0A0A0C';
    ctx.fill();
    ctx.strokeStyle = '#383842';
    ctx.lineWidth = 1.5;
    ctx.stroke();

    ctx.beginPath();
    ctx.arc(cx, cy, Math.max(2, spindleRadius * 0.38), 0, TWO_PI);
    ctx.fillStyle = this.palette.hex;
    ctx.fill();
  }

  /**
   * Default monochrome-graphic `CREATOR_PRINT` vinyl disc emblem
   * rendered whenever no user artwork `ImageBitmap` is loaded.
   */
  private drawCreatorPrintEmblem(ctx: Canvas2DContextLike, discRadius: number): void {
    // Deep matte vinyl base
    ctx.fillStyle = '#0D0D11';
    ctx.beginPath();
    ctx.arc(0, 0, discRadius, 0, TWO_PI);
    ctx.fill();

    // Precision concentric micro-grooves
    const grooveFactors = [0.92, 0.84, 0.76, 0.68, 0.58, 0.44];
    for (let i = 0; i < grooveFactors.length; i++) {
      const f = grooveFactors[i] ?? 0.5;
      ctx.beginPath();
      ctx.arc(0, 0, discRadius * f, 0, TWO_PI);
      ctx.strokeStyle = i % 2 === 0 ? 'rgba(228, 228, 232, 0.08)' : 'rgba(228, 228, 232, 0.04)';
      ctx.lineWidth = 1;
      ctx.stroke();
    }

    // Minimal architectural crosshairs (4 cardinal ticks)
    const tickInner = discRadius * 0.48;
    const tickOuter = discRadius * 0.64;
    ctx.strokeStyle = 'rgba(228, 228, 232, 0.16)';
    ctx.lineWidth = 1;
    for (let q = 0; q < 4; q++) {
      const a = q * (Math.PI * 0.5);
      ctx.beginPath();
      ctx.moveTo(Math.cos(a) * tickInner, Math.sin(a) * tickInner);
      ctx.lineTo(Math.cos(a) * tickOuter, Math.sin(a) * tickOuter);
      ctx.stroke();
    }

    // Inner CREATOR_PRINT graphic label ring
    const labelRadius = discRadius * 0.40;
    ctx.beginPath();
    ctx.arc(0, 0, labelRadius, 0, TWO_PI);
    ctx.fillStyle = '#14141A';
    ctx.fill();
    ctx.strokeStyle = this.palette.hex;
    ctx.lineWidth = 1.2;
    ctx.stroke();

    // Monochrome editorial typography
    ctx.fillStyle = '#E4E4E8';
    ctx.font = `700 ${Math.max(8, Math.round(discRadius * 0.12))}px ui-monospace, SFMono-Regular, Menlo, monospace`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('ARTSS', 0, -labelRadius * 0.32);

    ctx.fillStyle = MUTED_TEXT_HEX;
    ctx.font = `600 ${Math.max(7, Math.round(discRadius * 0.085))}px ui-monospace, SFMono-Regular, Menlo, monospace`;
    ctx.fillText(`CREATOR // ${this.deckId}`, 0, labelRadius * 0.36);
  }

  dispose(): void {
    this.disposed = true;
    if (this.artwork) {
      try {
        this.artwork.close();
      } catch {
        // ignore double-close
      }
      this.artwork = null;
    }
  }
}

// ============================================================================
// 3. Unified DeckCanvasPainter facade
// ============================================================================

export class DeckCanvasPainter {
  private readonly role: CanvasSurfaceRole;
  private readonly waveformPainter: DeckWaveformPainter | null;
  private readonly jogPainter: DeckJogPainter | null;

  constructor(config: DeckPainterConfig) {
    this.role = config.role;
    if (config.role === 'waveform') {
      this.waveformPainter = new DeckWaveformPainter(config);
      this.jogPainter = null;
    } else {
      this.waveformPainter = null;
      this.jogPainter = new DeckJogPainter(config);
    }
  }

  getRole(): CanvasSurfaceRole {
    return this.role;
  }

  resize(widthCss: number, heightCss: number, dpr: number): void {
    this.waveformPainter?.resize(widthCss, heightCss, dpr);
    this.jogPainter?.resize(widthCss, heightCss, dpr);
  }

  setWaveform(waveform: WaveformMipmap3Band | null): void {
    this.waveformPainter?.setWaveform(waveform);
  }

  setOverlays(overlays: WaveformOverlayMarkers | null): void {
    this.waveformPainter?.setOverlays(overlays);
  }

  setArtwork(bitmap: CanvasArtworkLike | null): void {
    if (this.jogPainter) {
      this.jogPainter.setArtwork(bitmap);
    } else if (bitmap) {
      // Waveform surface does not hold artwork bitmaps — immediately release GPU memory.
      try {
        bitmap.close();
      } catch {
        // ignore double-close
      }
    }
  }

  hasArtwork(): boolean {
    return this.jogPainter?.hasArtwork() ?? false;
  }

  setAccent(accent: ExtractedThemeAccent): void {
    this.waveformPainter?.setAccent(accent);
    this.jogPainter?.setAccent(accent);
  }

  render(
    ctx: Canvas2DContextLike,
    anchor: TransportRenderAnchor,
    nowEpochMs: number
  ): void {
    if (this.waveformPainter) {
      this.waveformPainter.render(ctx, anchor, nowEpochMs);
    } else if (this.jogPainter) {
      this.jogPainter.render(ctx, anchor, nowEpochMs);
    }
  }

  dispose(): void {
    this.waveformPainter?.dispose();
    this.jogPainter?.dispose();
  }
}
