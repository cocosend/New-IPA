/**
 * ARTSS DJ CREATOR — Stage 3 OffscreenCanvas 3-Band RGB Waveform Pre-Renderer
 *
 * Pre-renders static full-track 3-band spectral waveforms onto an OffscreenCanvas
 * (with automatic HTMLCanvasElement fallback on older iOS Safari builds).
 *
 * 3-Band Frequency Palette:
 * - Sub-Bass (<250 Hz): Deep Ultramarine / Violet (#4438F8 -> #7B36FF)
 * - Mid (250 Hz–2.5 kHz): Turquoise / Emerald (#0EE0BC -> #18EC9F)
 * - High (>2.5 kHz): Amber / Warm White (#FFC452 -> #FFF6E6)
 *
 * During rAF, ONLY a single GPU-accelerated `drawImage` blit + lightweight playhead/cue/loop
 * overlay executes — zero per-column DSP sampling and zero per-frame string allocations.
 */

import type {
  DeckId,
  DeckRuntimeState,
  MixAutoPlanState,
  PhraseMarker,
  SpectralWaveformData,
} from '../types';
import { performanceGuard } from '../core/PerformanceGuard';

export type OffscreenSurface = OffscreenCanvas | HTMLCanvasElement;
export type Offscreen2DContext = OffscreenCanvasRenderingContext2D | CanvasRenderingContext2D;

const MAX_CACHED_WAVEFORM_SURFACES = performanceGuard.isMobileDevice ? 4 : 6;

interface EvictableWaveformCache {
  evictOffscreenSurface(): void;
}

// Insertion-ordered Set acts as a zero-overhead LRU queue (oldest at head, MRU at tail)
const activeSurfaceLru = new Set<EvictableWaveformCache>();

function touchSurfaceLru(owner: EvictableWaveformCache): void {
  if (activeSurfaceLru.has(owner)) {
    activeSurfaceLru.delete(owner);
  }
  activeSurfaceLru.add(owner);
  while (activeSurfaceLru.size > MAX_CACHED_WAVEFORM_SURFACES) {
    const oldest = activeSurfaceLru.values().next().value as EvictableWaveformCache | undefined;
    if (!oldest || oldest === owner) break;
    activeSurfaceLru.delete(oldest);
    oldest.evictOffscreenSurface();
  }
  performanceGuard.setActiveWaveformSurfaceCount(activeSurfaceLru.size);
}

function removeSurfaceLru(owner: EvictableWaveformCache): void {
  activeSurfaceLru.delete(owner);
  performanceGuard.setActiveWaveformSurfaceCount(activeSurfaceLru.size);
}

export function getActiveWaveformSurfaceCount(): number {
  return activeSurfaceLru.size;
}

export function createOffscreenSurface(width: number, height: number): {
  surface: OffscreenSurface;
  ctx: Offscreen2DContext | null;
} {
  const safeW = Math.max(1, Math.round(width));
  const safeH = Math.max(1, Math.round(height));
  if (typeof OffscreenCanvas !== 'undefined') {
    try {
      const surface = new OffscreenCanvas(safeW, safeH);
      const ctx = surface.getContext('2d', { alpha: true });
      if (ctx) return { surface, ctx };
    } catch {
      // Fallback to HTMLCanvasElement below
    }
  }
  const surface = document.createElement('canvas');
  surface.width = safeW;
  surface.height = safeH;
  const ctx = surface.getContext('2d', { alpha: true });
  return { surface, ctx };
}

/**
 * Zero-allocation 3-band spectral RGB mixer writing directly into a caller-owned Uint8ClampedArray:
 * - Low  (Sub-Bass): Deep Ultramarine / Violet  (72, 60, 255)
 * - Mid  (Body/Vox): Turquoise / Emerald        (16, 226, 190)
 * - High (Air/Hats): Amber / Warm White         (255, 206, 98 -> 255, 246, 232)
 */
export function writeThreeBandRgb(
  l: number,
  m: number,
  h: number,
  out: Uint8ClampedArray,
  offset = 0
): void {
  const sum = l + m + h + 0.0001;
  const wl = l / sum;
  const wm = m / sum;
  const wh = h / sum;

  // Weighted chromatic blend across the 3 frequency anchors
  let r = wl * 76 + wm * 16 + wh * 255;
  let g = wl * 54 + wm * 228 + wh * 204;
  let b = wl * 255 + wm * 192 + wh * 96;

  // Crisp warm-white specular highlight on bright high-hat transients
  if (wh > 0.34) {
    const airBoost = Math.min(1, (wh - 0.34) * 2.4);
    r += (255 - r) * airBoost * 0.72;
    g += (246 - g) * airBoost * 0.72;
    b += (232 - b) * airBoost * 0.72;
  }

  // Deep violet enrichment when sub-bass dominates cleanly
  if (wl > 0.45) {
    const subBoost = Math.min(1, (wl - 0.45) * 1.9);
    r += subBoost * 38;
    b = Math.min(255, b + subBoost * 18);
  }

  out[offset] = r < 20 ? 20 : r > 255 ? 255 : (r + 0.5) | 0;
  out[offset + 1] = g < 22 ? 22 : g > 255 ? 255 : (g + 0.5) | 0;
  out[offset + 2] = b < 34 ? 34 : b > 255 ? 255 : (b + 0.5) | 0;
}

/**
 * Zero-allocation smooth 3-tap bin sampler writing [low, mid, high, peak] into `out4`.
 */
export function sampleSpectralSmoothInto(
  spec: SpectralWaveformData,
  u01: number,
  out4: Float32Array
): void {
  const n = spec.bins;
  if (n <= 1) {
    out4[0] = 0;
    out4[1] = 0;
    out4[2] = 0;
    out4[3] = 0;
    return;
  }
  const f = (u01 < 0 ? 0 : u01 > 1 ? 1 : u01) * (n - 1);
  const i0 = f | 0;
  const i1 = i0 + 1 < n ? i0 + 1 : n - 1;
  const t = f - i0;
  const inv = 1 - t;
  out4[0] = spec.low[i0] * inv + spec.low[i1] * t;
  out4[1] = spec.mid[i0] * inv + spec.mid[i1] * t;
  out4[2] = spec.high[i0] * inv + spec.high[i1] * t;
  out4[3] = spec.peak[i0] * inv + spec.peak[i1] * t;
}

// Reusable scratch buffers shared strictly on main UI thread (single-threaded, zero alloc)
const SCRATCH_BANDS = new Float32Array(4);
const SCRATCH_RGB = new Uint8ClampedArray(3);

const HOT_CUE_HEX: readonly string[] = ['#FF3B30', '#FF9F0A', '#00E5C4', '#8B5CF6'];

/**
 * Bakes a 3-band RGB waveform into an ImageData buffer in a single direct pixel pass.
 * Drawing via `putImageData` avoids thousands of `fillStyle` string allocations and path strokes,
 * taking < 2ms for a full 1440px–2048px track bitmap!
 */
export function bakeThreeBandWaveformToContext(
  ctx: Offscreen2DContext,
  width: number,
  height: number,
  spec: SpectralWaveformData,
  options?: {
    topMargin?: number;
    bottomMargin?: number;
    drawCenterline?: boolean;
  }
): void {
  const w = Math.max(1, width | 0);
  const h = Math.max(1, height | 0);
  const img = ctx.createImageData(w, h);
  const data = img.data;

  const topM = options?.topMargin ?? 2;
  const botM = options?.bottomMargin ?? 2;
  const availH = Math.max(4, h - topM - botM);
  const midY = topM + availH * 0.5;
  const halfH = availH * 0.48;

  for (let x = 0; x < w; x++) {
    const u = w > 1 ? x / (w - 1) : 0;
    sampleSpectralSmoothInto(spec, u, SCRATCH_BANDS);
    const l = SCRATCH_BANDS[0];
    const m = SCRATCH_BANDS[1];
    const hi = SCRATCH_BANDS[2];
    const pk = SCRATCH_BANDS[3];

    writeThreeBandRgb(l, m, hi, SCRATCH_RGB, 0);
    const baseR = SCRATCH_RGB[0];
    const baseG = SCRATCH_RGB[1];
    const baseB = SCRATCH_RGB[2];

    const ampPx = Math.max(1.2, pk * halfH);
    const subPx = Math.max(0.8, l * halfH * 0.68);
    const yStart = Math.max(0, Math.floor(midY - ampPx));
    const yEnd = Math.min(h - 1, Math.ceil(midY + ampPx));

    for (let y = yStart; y <= yEnd; y++) {
      const dist = Math.abs(y - midY);
      const normDist = dist / Math.max(1, ampPx);
      const idx = (y * w + x) << 2;

      // Core sub-bass energy glows deeper ultramarine/violet near centerline;
      // inner RMS body gains subtle luminous studio punch; outer peaks reveal crisp air tips
      let r = baseR;
      let g = baseG;
      let b = baseB;
      if (dist <= subPx && l > 0.25) {
        const subMix = 0.42 * (1 - dist / Math.max(1, subPx));
        r = r * (1 - subMix) + 88 * subMix;
        g = g * (1 - subMix) + 68 * subMix;
        b = b * (1 - subMix) + 255 * subMix;
      } else if (normDist < 0.36) {
        const coreBoost = (1 - normDist / 0.36) * 0.24;
        r = r + (255 - r) * coreBoost;
        g = g + (255 - g) * coreBoost;
        b = b + (255 - b) * coreBoost;
      } else if (normDist > 0.70 && hi > 0.22) {
        const tipMix = Math.min(1, (normDist - 0.70) * 2.4);
        r = r + (255 - r) * tipMix;
        g = g + (236 - g) * tipMix;
        b = b + (196 - b) * tipMix;
      }

      // Soft vertical edge AA
      const edgeAlpha = normDist > 0.88 ? Math.max(0.25, 1 - (normDist - 0.88) / 0.12) : 1.0;
      // Subtle lower mirror shading (0.86 brightness below centerline for depth)
      const mirrorDim = y > midY ? 0.86 : 1.0;

      data[idx] = (r * mirrorDim) | 0;
      data[idx + 1] = (g * mirrorDim) | 0;
      data[idx + 2] = (b * mirrorDim) | 0;
      data[idx + 3] = (242 * edgeAlpha) | 0;
    }
  }

  // Optional 1px subtle metallic centerline
  if (options?.drawCenterline !== false) {
    const cy = Math.round(midY);
    if (cy >= 0 && cy < h) {
      for (let x = 0; x < w; x++) {
        const idx = (cy * w + x) << 2;
        if (data[idx + 3] < 90) {
          data[idx] = 148;
          data[idx + 1] = 166;
          data[idx + 2] = 198;
          data[idx + 3] = 56;
        }
      }
    }
  }

  ctx.putImageData(img, 0, 0);
}

/**
 * Per-Deck OffscreenCanvas-cached 3-Band RGB Waveform Strip Renderer.
 *
 * - Static waveform + phrase energy backdrop is pre-rendered ONCE into an OffscreenCanvas
 *   whenever the track, canvas size, or PerformanceGuard tier changes.
 * - Per-frame `draw()` performs ONLY 1 `drawImage` blit + played-progress dim veil +
 *   loop region bracket + hot cue markers + razor playhead needle.
 * - Zero heap allocations in `draw()`.
 */
export class DeckRgbWaveformRenderer {
  private readonly canvas: HTMLCanvasElement;
  private readonly ctx: CanvasRenderingContext2D | null;
  private readonly deckId: DeckId;

  private cssW = 0;
  private cssH = 0;
  private dpr = 1;

  private cacheSurface: OffscreenSurface | null = null;
  private cacheCtx: Offscreen2DContext | null = null;
  private cachedSpecRef: SpectralWaveformData | null = null;
  private cachedMarkersRef: PhraseMarker[] | null = null;
  private cachedWidthPx = 0;
  private cachedHeightPx = 0;

  // Compact numeric dirty state (zero string building per frame!)
  private lastProgressBin = -1;
  private lastLoopHash = -1;
  private lastCueHash = -1;
  private lastMixZoneHash = -1;
  private lastHasTrack = false;
  private lastPlaying = false;
  private forceRedraw = true;
  private emptyPlaceholder = 'RGB WAVEFORM · LOAD TRACK';

  constructor(canvas: HTMLCanvasElement, deckId: DeckId) {
    this.canvas = canvas;
    this.deckId = deckId;
    this.ctx = canvas.getContext('2d', { alpha: true });
    this.syncSize();
  }

  public setEmptyPlaceholder(label: string): void {
    if (this.emptyPlaceholder === label) return;
    this.emptyPlaceholder = label;
    this.forceRedraw = true;
  }

  public syncSize(): boolean {
    const rect = this.canvas.getBoundingClientRect();
    if (rect.width < 12 || rect.height < 8) {
      if (this.cssW !== 0 || this.cssH !== 0 || this.canvas.width > 1 || this.canvas.height > 1) {
        this.cssW = 0;
        this.cssH = 0;
        this.canvas.width = 1;
        this.canvas.height = 1;
        this.evictOffscreenSurface();
      }
      return false;
    }
    const nextDpr = Math.min(window.devicePixelRatio || 1, performanceGuard.maxDpr);
    const nextW = Math.round(rect.width);
    const nextH = Math.round(rect.height);
    if (nextW === this.cssW && nextH === this.cssH && Math.abs(nextDpr - this.dpr) < 0.01) {
      return false;
    }
    this.cssW = nextW;
    this.cssH = nextH;
    this.dpr = nextDpr;
    this.canvas.width = Math.max(1, Math.round(nextW * nextDpr));
    this.canvas.height = Math.max(1, Math.round(nextH * nextDpr));
    this.cachedSpecRef = null; // trigger offscreen re-bake at new size/DPR
    this.forceRedraw = true;
    return true;
  }

  public invalidate(): void {
    this.cachedSpecRef = null;
    this.forceRedraw = true;
  }

  private ensureCache(
    spec: SpectralWaveformData | null,
    phraseMarkers: PhraseMarker[]
  ): void {
    const targetW = Math.max(
      1,
      Math.min(performanceGuard.waveformMaxWidth, Math.round(this.cssW * this.dpr))
    );
    const targetH = Math.max(1, Math.round(this.cssH * this.dpr));

    if (
      spec === this.cachedSpecRef &&
      phraseMarkers === this.cachedMarkersRef &&
      targetW === this.cachedWidthPx &&
      targetH === this.cachedHeightPx &&
      this.cacheSurface
    ) {
      touchSurfaceLru(this);
      return;
    }

    this.cachedSpecRef = spec;
    this.cachedMarkersRef = phraseMarkers;
    this.cachedWidthPx = targetW;
    this.cachedHeightPx = targetH;

    if (!this.cacheSurface || this.cacheSurface.width !== targetW || this.cacheSurface.height !== targetH) {
      const created = createOffscreenSurface(targetW, targetH);
      this.cacheSurface = created.surface;
      this.cacheCtx = created.ctx;
    }
    touchSurfaceLru(this);

    const c = this.cacheCtx;
    if (!c) return;
    c.clearRect(0, 0, targetW, targetH);

    // Deep obsidian recessed track bed
    c.fillStyle = '#07090F';
    c.fillRect(0, 0, targetW, targetH);

    // Subtle horizontal gridlines + 16 studio beat-ruler ticks along top
    c.fillStyle = 'rgba(255,255,255,0.055)';
    c.fillRect(0, (targetH * 0.5) | 0, targetW, 1);
    const tickW = Math.max(1, Math.round(this.dpr * 0.75));
    const tickH = Math.max(2, Math.round(this.dpr * 2.5));
    c.fillStyle = 'rgba(255,255,255,0.08)';
    for (let i = 1; i < 16; i++) {
      c.fillRect(Math.round((targetW * i) / 16), 0, tickW, i % 4 === 0 ? tickH + 2 : tickH);
    }

    if (spec && spec.bins > 4) {
      bakeThreeBandWaveformToContext(c, targetW, targetH, spec, {
        topMargin: Math.max(2, Math.round(2 * this.dpr)),
        bottomMargin: Math.max(3, Math.round(3 * this.dpr)),
        drawCenterline: true,
      });

      // Phrase markers & bottom section ribbon baked statically into the offscreen layer
      if (phraseMarkers.length > 0) {
        const railH = Math.max(2, Math.round(2 * this.dpr));
        for (let i = 0; i < phraseMarkers.length; i++) {
          const m = phraseMarkers[i];
          const mx = Math.round(m.pos01 * targetW);
          const nextX =
            i + 1 < phraseMarkers.length
              ? Math.round(phraseMarkers[i + 1].pos01 * targetW)
              : targetW;
          const color =
            m.type === 'drop'
              ? 'rgba(255, 196, 82, 0.52)'
              : m.type === 'outro'
                ? 'rgba(139, 92, 246, 0.48)'
                : m.type === 'build'
                  ? 'rgba(255, 116, 38, 0.42)'
                  : m.type === 'breakdown'
                    ? 'rgba(72, 229, 250, 0.40)'
                    : 'rgba(14, 224, 188, 0.36)';
          c.fillStyle = color;
          c.fillRect(mx, 0, Math.max(1, Math.round(this.dpr)), targetH);
          if (nextX > mx + 2) {
            c.fillRect(mx, targetH - railH, nextX - mx, railH);
          }
        }
      }
    }
    this.forceRedraw = true;
  }

  public draw(
    deck: DeckRuntimeState,
    spec: SpectralWaveformData | null,
    mixAuto?: MixAutoPlanState,
    liveCurrentTimeSec?: number
  ): void {
    const ctx = this.ctx;
    if (!ctx) return;
    if (this.cssW < 12 || this.cssH < 8) {
      if (!this.syncSize()) return;
    }

    this.ensureCache(deck.hasTrack ? spec : null, deck.phraseMarkers);

    const dur = deck.duration > 0.01 ? deck.duration : 1;
    const playTimeSec = liveCurrentTimeSec !== undefined ? liveCurrentTimeSec : deck.currentTime;
    const progress01 = deck.hasTrack ? Math.max(0, Math.min(1, playTimeSec / dur)) : 0;
    // Quantize to device-pixel subpixel resolution for 60/120fps glass-smooth scrolling (0 work when paused)
    const progressBin = Math.round(progress01 * this.cssW * Math.max(2, this.dpr * 2));
    const loopHash =
      deck.loopBeats > 0
        ? (Math.round(deck.loopStartSec * 20) * 131 + Math.round(deck.loopEndSec * 20)) | 0
        : 0;
    const cues = deck.hotCues;
    const cueHash =
      ((cues[0] === null ? -1 : Math.round(cues[0] * 10)) * 31 +
        (cues[1] === null ? -1 : Math.round(cues[1] * 10)) * 17 +
        (cues[2] === null ? -1 : Math.round(cues[2] * 10)) * 7 +
        (cues[3] === null ? -1 : Math.round(cues[3] * 10))) |
      0;

    const transBars = mixAuto ? mixAuto.transitionBars : 16;
    const swapBar = mixAuto ? mixAuto.bassSwapBar : 8;
    const isOutgoingActive =
      !!mixAuto &&
      mixAuto.sourceDeck === this.deckId &&
      (mixAuto.active || mixAuto.fsmState === 'ARMED' || mixAuto.fsmState === 'ALIGNING');
    const isIncomingActive =
      !!mixAuto &&
      mixAuto.targetDeck === this.deckId &&
      (mixAuto.active || mixAuto.fsmState === 'ARMED' || mixAuto.fsmState === 'ALIGNING');
    const isSwapPhase = !!mixAuto && mixAuto.fsmState === 'BASS_SWAP';
    const roleBits =
      (isOutgoingActive ? 1 : 0) |
      (isIncomingActive ? 2 : 0) |
      (mixAuto && mixAuto.active ? 4 : 0) |
      (isSwapPhase ? 8 : 0);
    const mixZoneHash =
      (Math.round(deck.mixInSec * 4) * 97 +
        Math.round(deck.mixOutSec * 4) * 53 +
        transBars * 19 +
        swapBar * 7 +
        roleBits) |
      0;

    if (
      !this.forceRedraw &&
      progressBin === this.lastProgressBin &&
      loopHash === this.lastLoopHash &&
      cueHash === this.lastCueHash &&
      mixZoneHash === this.lastMixZoneHash &&
      deck.hasTrack === this.lastHasTrack &&
      deck.isPlaying === this.lastPlaying
    ) {
      return;
    }

    this.forceRedraw = false;
    this.lastProgressBin = progressBin;
    this.lastLoopHash = loopHash;
    this.lastCueHash = cueHash;
    this.lastMixZoneHash = mixZoneHash;
    this.lastHasTrack = deck.hasTrack;
    this.lastPlaying = deck.isPlaying;

    const w = this.cssW;
    const h = this.cssH;

    ctx.save();
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);

    // 1. Single GPU-accelerated blit of the pre-rendered 3-band RGB OffscreenCanvas
    if (this.cacheSurface) {
      ctx.drawImage(this.cacheSurface, 0, 0, w, h);
    } else {
      ctx.fillStyle = '#07090F';
      ctx.fillRect(0, 0, w, h);
    }

    if (!deck.hasTrack) {
      // Crisp studio empty-deck calibration silhouette + high-contrast legible label
      ctx.fillStyle = this.deckId === 'A' ? 'rgba(72, 229, 250, 0.22)' : 'rgba(255, 116, 38, 0.22)';
      ctx.fillRect(8, h * 0.5 - 0.5, 22, 1);
      ctx.fillRect(w - 30, h * 0.5 - 0.5, 22, 1);
      ctx.fillStyle = 'rgba(218, 230, 248, 0.68)';
      ctx.font = '700 9.5px "JetBrains Mono", ui-monospace, monospace';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(this.emptyPlaceholder, w * 0.5, h * 0.5);
      ctx.restore();
      return;
    }

    const playX = progress01 * w;

    // 2. Subtle played-region veil so remaining track pops in full RGB brilliance
    if (playX > 1) {
      ctx.fillStyle = 'rgba(5, 7, 13, 0.44)';
      ctx.fillRect(0, 0, playX, h);
    }

    // 2.5. AutoMix Phrase Transition Zones (Mix-In, Mix-Out, and Bass-Swap midpoint)
    if (dur > 12) {
      const refBpm = deck.originalBpm > 50 ? deck.originalBpm : deck.bpm > 50 ? deck.bpm : 126;
      const barSec = (60 / refBpm) * 4;
      const spanSec = Math.min(dur * 0.42, Math.max(barSec * 4, transBars * barSec));

      // Mix-In zone (turquoise/emerald entry corridor)
      if (deck.mixInSec >= 0 && deck.mixInSec < dur * 0.72) {
        const inX0 = Math.max(0, Math.min(w, (deck.mixInSec / dur) * w));
        const inX1 = Math.max(inX0 + 3, Math.min(w, ((deck.mixInSec + spanSec) / dur) * w));
        const inW = inX1 - inX0;
        const intense = isIncomingActive && !!mixAuto?.active;
        ctx.fillStyle = intense
          ? 'rgba(14, 224, 188, 0.22)'
          : isIncomingActive
            ? 'rgba(14, 224, 188, 0.14)'
            : 'rgba(14, 224, 188, 0.06)';
        ctx.fillRect(inX0, 0, inW, h);
        ctx.fillStyle = intense
          ? 'rgba(14, 224, 188, 0.85)'
          : isIncomingActive
            ? 'rgba(14, 224, 188, 0.52)'
            : 'rgba(14, 224, 188, 0.24)';
        ctx.fillRect(inX0, 0, inW, 1.5);
        ctx.fillRect(inX0, 0, 1.5, h);
      }

      // Mix-Out zone (ultramarine/violet exit corridor + amber Bass-Swap hairline)
      if (deck.mixOutSec > dur * 0.18 && deck.mixOutSec < dur - 1) {
        const outX0 = Math.max(0, Math.min(w, (deck.mixOutSec / dur) * w));
        const outX1 = Math.max(outX0 + 3, Math.min(w, ((deck.mixOutSec + spanSec) / dur) * w));
        const outW = outX1 - outX0;
        const intense = isOutgoingActive && !!mixAuto?.active;
        ctx.fillStyle = intense
          ? 'rgba(124, 92, 255, 0.24)'
          : isOutgoingActive
            ? 'rgba(124, 92, 255, 0.14)'
            : 'rgba(124, 92, 255, 0.065)';
        ctx.fillRect(outX0, 0, outW, h);
        ctx.fillStyle = intense
          ? 'rgba(154, 130, 255, 0.88)'
          : isOutgoingActive
            ? 'rgba(142, 118, 255, 0.55)'
            : 'rgba(142, 118, 255, 0.26)';
        ctx.fillRect(outX0, h - 1.5, outW, 1.5);
        ctx.fillRect(outX0, 0, 1.5, h);

        // Bass-Swap (Bar 1 of swap phrase) unmistakable marker inside transition corridor
        const swapFrac = Math.max(0.18, Math.min(0.84, swapBar / Math.max(1, transBars)));
        const swapX = Math.max(outX0 + 2, Math.min(outX1 - 2, outX0 + outW * swapFrac));
        ctx.fillStyle =
          isSwapPhase && intense
            ? 'rgba(255, 206, 98, 0.98)'
            : intense
              ? 'rgba(255, 196, 82, 0.82)'
              : 'rgba(255, 196, 82, 0.42)';
        ctx.fillRect(swapX - 0.75, 0, 1.5, h);
        ctx.fillRect(swapX - 3, 0, 6, 2.5);
        ctx.fillRect(swapX - 3, h - 3, 6, 3);
        if ((intense || isOutgoingActive) && outW >= 46 && h >= 22) {
          ctx.font = '700 7px "JetBrains Mono", ui-monospace, monospace';
          ctx.textAlign = 'center';
          ctx.textBaseline = 'top';
          ctx.fillText('SWAP', swapX, 3.5);
        }
      }
    }

    // 3. Active Loop Bracket
    if (deck.loopBeats > 0 && deck.loopEndSec > deck.loopStartSec) {
      const lx0 = Math.max(0, Math.min(w, (deck.loopStartSec / dur) * w));
      const lx1 = Math.max(lx0 + 2, Math.min(w, (deck.loopEndSec / dur) * w));
      ctx.fillStyle = 'rgba(14, 224, 188, 0.18)';
      ctx.fillRect(lx0, 0, lx1 - lx0, h);
      ctx.fillStyle = '#0EE0BC';
      ctx.fillRect(lx0, 0, 1.5, h);
      ctx.fillRect(lx1 - 1.5, 0, 1.5, h);
      ctx.fillRect(lx0, 0, lx1 - lx0, 1.5);
    }

    // 4. Hot Cue Markers (top ticks)
    for (let i = 0; i < cues.length; i++) {
      const ct = cues[i];
      if (ct === null) continue;
      const cx = Math.max(1, Math.min(w - 2, (ct / dur) * w));
      ctx.fillStyle = HOT_CUE_HEX[i] ?? '#FFFFFF';
      ctx.fillRect(cx - 1, 0, 2, 5);
      ctx.fillRect(cx - 0.5, 5, 1, h - 5);
    }

    // 5. High-Precision Razor Playhead Needle + Subtle Luminous Studio Halo
    if (performanceGuard.enableBloom) {
      const haloColor =
        this.deckId === 'A'
          ? deck.isPlaying
            ? 'rgba(0, 180, 255, 0.30)'
            : 'rgba(0, 180, 255, 0.14)'
          : deck.isPlaying
            ? 'rgba(255, 118, 42, 0.30)'
            : 'rgba(255, 118, 42, 0.14)';
      ctx.fillStyle = haloColor;
      ctx.fillRect(playX - 4, 0, 8, h);
    }
    ctx.fillStyle = '#FFFFFF';
    ctx.fillRect(playX - 0.75, 0, 1.5, h);
    // Crisp top & bottom laser needle caps
    ctx.fillStyle = this.deckId === 'A' ? '#38BDF8' : '#FF7A2F';
    ctx.fillRect(playX - 3, 0, 6, 2.5);
    ctx.fillRect(playX - 2, h - 2, 4, 2);

    ctx.restore();
  }

  public evictOffscreenSurface(): void {
    removeSurfaceLru(this);
    if (this.cacheSurface) {
      this.cacheSurface.width = 1;
      this.cacheSurface.height = 1;
    }
    this.cacheSurface = null;
    this.cacheCtx = null;
    this.cachedSpecRef = null;
    this.cachedWidthPx = 0;
    this.cachedHeightPx = 0;
    this.forceRedraw = true;
  }

  public dispose(): void {
    this.evictOffscreenSurface();
  }
}
