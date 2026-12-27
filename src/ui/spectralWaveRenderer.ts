import { performanceGuard } from '../core/PerformanceGuard';
import {
  ActiveFxName,
  DjEngineState,
  SpectralWaveformData,
} from '../types';
import { HardwareSkinSpec } from './jogPlatterEngine';
import {
  createOffscreenSurface,
  sampleSpectralSmoothInto,
  writeThreeBandRgb,
  type Offscreen2DContext,
  type OffscreenSurface,
} from './OffscreenWaveformCache';

// Reusable main-thread scratch typed arrays (ZERO per-frame heap allocations)
const WAVE_BANDS_SCRATCH = new Float32Array(4);
const WAVE_RGB_SCRATCH = new Uint8ClampedArray(3);
const LIVE_BLEND_LABELS: readonly string[] = Array.from(
  { length: 101 },
  (_, pct) => `LIVE BLEND · ${pct}%`
);

class SizedCanvas {
  protected canvas: HTMLCanvasElement;
  protected ctx: CanvasRenderingContext2D | null;
  protected w = 0;
  protected h = 0;
  protected dpr = 1;
  protected dirty = true;
  private ro: ResizeObserver | null = null;

  constructor(canvas: HTMLCanvasElement) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d', { alpha: false });
    this.syncSize();
    if (typeof ResizeObserver !== 'undefined') {
      this.ro = new ResizeObserver(() => {
        this.syncSize();
        this.invalidate();
      });
      this.ro.observe(canvas);
    }
  }

  public syncSize(): void {
    const rect = this.canvas.getBoundingClientRect();
    const w = Math.round(rect.width);
    const h = Math.round(rect.height);
    if (w < 8 || h < 8) return;
    const dpr = Math.min(window.devicePixelRatio || 1, performanceGuard.maxDpr);
    if (w === this.w && h === this.h && Math.abs(dpr - this.dpr) < 0.01) return;
    this.w = w;
    this.h = h;
    this.dpr = dpr;
    this.canvas.width = Math.max(1, Math.round(w * dpr));
    this.canvas.height = Math.max(1, Math.round(h * dpr));
    this.dirty = true;
  }

  public invalidate(): void {
    this.dirty = true;
  }

  public dispose(): void {
    this.ro?.disconnect();
    this.ro = null;
  }
}

/**
 * 1. MIXAUTO Blend Curve Canvas — Stage 3 OffscreenCanvas Dual-Layer Renderer
 *
 * - Static layer (OffscreenCanvas): studio backdrop + bar grid + dual 3-band RGB waveforms
 *   (Sub-Bass = ultramarine/violet, Mid = turquoise/emerald, High = amber/white) +
 *   crossfade curves + bass-swap contour + vignette. Re-baked ONLY on track/style/resize/tier change.
 * - Dynamic layer (per rAF): 1 GPU `drawImage` blit + moving playhead laser + beat-phase micro-gauge.
 */
export class MixAutoPlanCanvasRenderer extends SizedCanvas {
  private staticSurface: OffscreenSurface | null = null;
  private staticCtx: Offscreen2DContext | null = null;

  // Track static-layer identity via reference + primitives (zero string concat per frame)
  private bakedSpecA: SpectralWaveformData | null = null;
  private bakedSpecB: SpectralWaveformData | null = null;
  private bakedSkinId = '';
  private bakedStyle = '';
  private bakedBars = -1;
  private bakedSwapBar = -1;
  private bakedSourceDeck = '';
  private bakedQuality = -1;
  private bakedStrategy = '';
  private bakedBridge = '';
  private bakedPocketRef: readonly number[] | undefined = undefined;
  private bakedW = 0;
  private bakedH = 0;
  private bakedDpr = 0;
  private bakedBloom = true;

  // Track dynamic-layer identity via primitives (zero string allocation per frame)
  private lastActive = false;
  private lastProgressQ = -1;
  private lastPhaseQ = 9999;
  private lastSwapPulseQ = 0;

  public override invalidate(): void {
    super.invalidate();
    this.bakedW = 0;
  }

  private ensureStaticLayer(
    state: DjEngineState,
    specA: SpectralWaveformData | null,
    specB: SpectralWaveformData | null,
    skin: HardwareSkinSpec
  ): void {
    const ma = state.mixAuto;
    const bloom = performanceGuard.enableBloom;
    const qualityIdx = ma.transitionQualityIndex ?? 0;
    const strat = ma.strategyLabel ?? '';
    const bridge = ma.sectionBridgeLabel ?? '';
    if (
      this.staticSurface &&
      this.bakedSpecA === specA &&
      this.bakedSpecB === specB &&
      this.bakedSkinId === skin.id &&
      this.bakedStyle === ma.style &&
      this.bakedBars === ma.transitionBars &&
      this.bakedSwapBar === ma.bassSwapBar &&
      this.bakedSourceDeck === ma.sourceDeck &&
      this.bakedQuality === qualityIdx &&
      this.bakedStrategy === strat &&
      this.bakedBridge === bridge &&
      this.bakedPocketRef === ma.perBarVocalPocketDb &&
      this.bakedW === this.w &&
      this.bakedH === this.h &&
      Math.abs(this.bakedDpr - this.dpr) < 0.01 &&
      this.bakedBloom === bloom
    ) {
      return;
    }

    this.bakedSpecA = specA;
    this.bakedSpecB = specB;
    this.bakedSkinId = skin.id;
    this.bakedStyle = ma.style;
    this.bakedBars = ma.transitionBars;
    this.bakedSwapBar = ma.bassSwapBar;
    this.bakedSourceDeck = ma.sourceDeck;
    this.bakedQuality = qualityIdx;
    this.bakedStrategy = strat;
    this.bakedBridge = bridge;
    this.bakedPocketRef = ma.perBarVocalPocketDb;
    this.bakedW = this.w;
    this.bakedH = this.h;
    this.bakedDpr = this.dpr;
    this.bakedBloom = bloom;
    this.dirty = true;

    const pxW = Math.max(1, Math.round(this.w * this.dpr));
    const pxH = Math.max(1, Math.round(this.h * this.dpr));
    if (!this.staticSurface || this.staticSurface.width !== pxW || this.staticSurface.height !== pxH) {
      const created = createOffscreenSurface(pxW, pxH);
      this.staticSurface = created.surface;
      this.staticCtx = created.ctx;
    }
    const ctx = this.staticCtx;
    if (!ctx) return;

    const w = this.w;
    const h = this.h;
    const srcSpec = ma.sourceDeck === 'A' ? specA : specB;
    const tgtSpec = ma.targetDeck === 'A' ? specA : specB;
    const srcColor = ma.sourceDeck === 'A' ? skin.deckAColor : skin.deckBColor;
    const tgtColor = ma.targetDeck === 'A' ? skin.deckAColor : skin.deckBColor;

    ctx.save();
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);

    // Rich studio mastering backdrop gradient
    const bgGrad = ctx.createLinearGradient(0, 0, 0, h);
    if (skin.isDark) {
      bgGrad.addColorStop(0, '#0B0E16');
      bgGrad.addColorStop(0.5, '#080A10');
      bgGrad.addColorStop(1, '#06070B');
    } else {
      bgGrad.addColorStop(0, '#F7F9FC');
      bgGrad.addColorStop(0.55, '#EFF3F9');
      bgGrad.addColorStop(1, '#E6ECF5');
    }
    ctx.fillStyle = bgGrad;
    ctx.fillRect(0, 0, w, h);

    const blendStart = w * 0.16;
    const blendEnd = w * 0.84;
    const blendW = blendEnd - blendStart;
    const topBand = 24;
    const botBand = h - 26;

    // Subtle recessed active-corridor studio backing
    ctx.fillStyle = skin.isDark ? 'rgba(255,255,255,0.022)' : 'rgba(15,23,42,0.028)';
    ctx.fillRect(blendStart, topBand, blendW, botBand - topBand);

    // Phrase-bar vertical gridlines + bar labels + 4-bar phrase emphasis
    const ticks = 8;
    const barStep = Math.max(1, Math.round(ma.transitionBars / ticks));
    ctx.font = '700 7.5px "JetBrains Mono", monospace';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';
    for (let i = 0; i <= ticks; i++) {
      const gx = blendStart + (blendW * i) / ticks;
      const isMajor = i % 2 === 0;
      ctx.strokeStyle = skin.isDark
        ? isMajor
          ? 'rgba(255,255,255,0.09)'
          : 'rgba(255,255,255,0.04)'
        : isMajor
          ? 'rgba(15,23,42,0.10)'
          : 'rgba(15,23,42,0.05)';
      ctx.lineWidth = isMajor ? 1.1 : 0.8;
      ctx.beginPath();
      ctx.moveTo(gx, topBand);
      ctx.lineTo(gx, botBand);
      ctx.stroke();
      if (i < ticks) {
        ctx.fillStyle = skin.isDark ? 'rgba(255,255,255,0.34)' : 'rgba(15,23,42,0.45)';
        ctx.fillText(String(i * barStep + 1), gx + 6, 14);
      }
    }

    // V3 Auto-Section Header Strip: Strategy Tag + Section Bridge + Quality Index
    ctx.font = '700 7.5px "JetBrains Mono", monospace';
    ctx.textBaseline = 'top';
    ctx.textAlign = 'left';
    ctx.fillStyle = skin.isDark ? 'rgba(255,255,255,0.52)' : 'rgba(15,23,42,0.56)';
    ctx.fillText(bridge || 'OUTRO → DROP', 10, 4);

    if (qualityIdx > 0 || strat) {
      ctx.textAlign = 'right';
      ctx.fillStyle = qualityIdx >= 80 ? '#14B88A' : skin.mixAutoColor;
      const rightMeta = qualityIdx > 0 ? `${strat || 'V3'} · Q${qualityIdx}` : strat;
      ctx.fillText(rightMeta, w - 10, 4);
    }

    // Center horizon hairline + quarter gain guide rails
    const horizonY = (topBand + botBand) * 0.5;
    ctx.strokeStyle = skin.isDark ? 'rgba(255,255,255,0.075)' : 'rgba(15,23,42,0.085)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(10, horizonY);
    ctx.lineTo(w - 10, horizonY);
    ctx.stroke();

    // V3 Per-Bar Vocal Mid-Pocket Carve & High-Carve Visualization Columns
    const vocalPocket = ma.perBarVocalPocketDb;
    const highCarve = ma.perBarHighCarveDb;
    const totalB = Math.max(1, ma.transitionBars);
    const colW = blendW / totalB;
    if (vocalPocket && vocalPocket.length > 0) {
      for (let b = 0; b < totalB && b < vocalPocket.length; b++) {
        const cutDb = vocalPocket[b] ?? 0;
        if (cutDb < -0.5) {
          const bx = blendStart + b * colW;
          const depth = Math.min(1, Math.abs(cutDb) / 6);
          const barH = (botBand - topBand) * (0.14 + depth * 0.16);
          ctx.fillStyle = skin.isDark ? 'rgba(255, 196, 82, 0.16)' : 'rgba(217, 119, 6, 0.12)';
          ctx.fillRect(bx + 0.5, horizonY - barH * 0.5, Math.max(1, colW - 1), barH);
          ctx.fillStyle = skin.isDark ? 'rgba(255, 196, 82, 0.65)' : 'rgba(217, 119, 6, 0.55)';
          ctx.fillRect(bx + 0.5, horizonY - barH * 0.5, Math.max(1, colW - 1), 1.5);
        }
        const hiDb = highCarve?.[b] ?? 0;
        if (hiDb < -0.5) {
          const bx = blendStart + b * colW;
          ctx.fillStyle = skin.isDark ? 'rgba(72, 229, 250, 0.34)' : 'rgba(14, 165, 233, 0.28)';
          ctx.fillRect(bx + 0.5, topBand, Math.max(1, colW - 1), 2.5);
        }
      }
    }

    // Pre-rendered 3-Band RGB Spectral Energy Ribbons (baked once into OffscreenCanvas!)
    const topY = topBand + (botBand - topBand) * 0.28;
    const botY = topBand + (botBand - topBand) * 0.72;
    const maxH = (botBand - topBand) * 0.21;

    if (srcSpec || tgtSpec) {
      const stepX = 2;
      for (let x = 12; x < w - 12; x += stepX) {
        const norm = x / w;
        const outEnv = norm < 0.16 ? 1 : norm > 0.84 ? 0.03 : 1 - ((norm - 0.16) / 0.68) * 0.97;
        const inEnv = norm < 0.16 ? 0.03 : norm > 0.84 ? 1 : 0.03 + ((norm - 0.16) / 0.68) * 0.97;

        if (srcSpec) {
          sampleSpectralSmoothInto(srcSpec, norm * 0.8 + 0.1, WAVE_BANDS_SCRATCH);
          const ampA = Math.max(1.2, WAVE_BANDS_SCRATCH[3] * maxH * outEnv);
          writeThreeBandRgb(
            WAVE_BANDS_SCRATCH[0],
            WAVE_BANDS_SCRATCH[1],
            WAVE_BANDS_SCRATCH[2],
            WAVE_RGB_SCRATCH,
            0
          );
          ctx.fillStyle = `rgb(${WAVE_RGB_SCRATCH[0]},${WAVE_RGB_SCRATCH[1]},${WAVE_RGB_SCRATCH[2]})`;
          ctx.globalAlpha = 0.22 + outEnv * 0.68;
          ctx.fillRect(x, topY - ampA, 1.5, ampA * 2);
          ctx.fillStyle = srcColor;
          ctx.globalAlpha = 0.06 + outEnv * 0.18;
          ctx.fillRect(x, topY - ampA * 0.52, 1.5, ampA * 1.04);
        }
        if (tgtSpec) {
          sampleSpectralSmoothInto(tgtSpec, norm * 0.8, WAVE_BANDS_SCRATCH);
          const ampB = Math.max(1.2, WAVE_BANDS_SCRATCH[3] * maxH * inEnv);
          writeThreeBandRgb(
            WAVE_BANDS_SCRATCH[0],
            WAVE_BANDS_SCRATCH[1],
            WAVE_BANDS_SCRATCH[2],
            WAVE_RGB_SCRATCH,
            0
          );
          ctx.fillStyle = `rgb(${WAVE_RGB_SCRATCH[0]},${WAVE_RGB_SCRATCH[1]},${WAVE_RGB_SCRATCH[2]})`;
          ctx.globalAlpha = 0.22 + inEnv * 0.68;
          ctx.fillRect(x, botY - ampB, 1.5, ampB * 2);
          ctx.fillStyle = tgtColor;
          ctx.globalAlpha = 0.06 + inEnv * 0.18;
          ctx.fillRect(x, botY - ampB * 0.52, 1.5, ampB * 1.04);
        }
      }
      ctx.globalAlpha = 1;
    }

    // Sculpted crossfade bezier curves shaped to the active MixAuto profile
    const curveTop = topBand + 4;
    const curveBot = botBand - 4;
    const cStart = ma.style === 'TENSION_EXIT' ? blendStart + blendW * 0.34 : blendStart;
    const cEnd = ma.style === 'TENSION_EXIT' ? blendStart + blendW * 0.82 : blendEnd;
    const cSpan = cEnd - cStart;
    const cp1Frac = ma.style === 'TENSION_EXIT' ? 0.56 : 0.44;
    const cp2Frac = ma.style === 'TENSION_EXIT' ? 0.72 : 0.56;

    const drawCurve = (isOutgoing: boolean, color: string): void => {
      const yStart = isOutgoing ? curveTop : curveBot;
      const yEnd = isOutgoing ? curveBot : curveTop;

      ctx.beginPath();
      ctx.moveTo(10, yStart);
      ctx.lineTo(cStart, yStart);
      ctx.bezierCurveTo(
        cStart + cSpan * cp1Frac,
        yStart,
        cStart + cSpan * cp2Frac,
        yEnd,
        cEnd,
        yEnd
      );
      ctx.lineTo(w - 10, yEnd);
      ctx.lineTo(w - 10, curveBot + 4);
      ctx.lineTo(10, curveBot + 4);
      ctx.closePath();
      ctx.fillStyle = color;
      ctx.globalAlpha = srcSpec || tgtSpec ? 0.065 : 0.11;
      ctx.fill();

      ctx.beginPath();
      ctx.moveTo(10, yStart);
      ctx.lineTo(cStart, yStart);
      ctx.bezierCurveTo(
        cStart + cSpan * cp1Frac,
        yStart,
        cStart + cSpan * cp2Frac,
        yEnd,
        cEnd,
        yEnd
      );
      ctx.lineTo(w - 10, yEnd);
      ctx.strokeStyle = color;
      ctx.lineCap = 'round';
      if (bloom) {
        ctx.globalAlpha = 0.24;
        ctx.lineWidth = 6.5;
        ctx.stroke();
      }
      ctx.globalAlpha = srcSpec || tgtSpec ? 0.78 : 0.96;
      ctx.lineWidth = 2.15;
      ctx.stroke();
    };

    drawCurve(true, srcColor);
    drawCurve(false, tgtColor);

    // Bass-swap dashed contour + V3 Pre-Swap HPF Tension Lift Ramp
    const swapFrac = Math.max(0.25, Math.min(0.8, ma.bassSwapBar / Math.max(8, ma.transitionBars)));
    const swapCenter = blendStart + blendW * swapFrac;
    if (ma.style === 'CLUB_SWAP' || ma.style === 'HARMONIC_FLOW') {
      const swapHalf = blendW * (ma.style === 'CLUB_SWAP' ? 0.10 : 0.14);
      const swapLeft = Math.max(blendStart, swapCenter - swapHalf);
      const swapRight = Math.min(blendEnd, swapCenter + swapHalf);
      ctx.setLineDash([3, 3]);
      ctx.lineWidth = 1.25;
      ctx.globalAlpha = 0.58;

      ctx.beginPath();
      ctx.moveTo(10, curveTop + 3);
      ctx.lineTo(swapLeft, curveTop + 3);
      ctx.lineTo(swapRight, curveBot - 3);
      ctx.lineTo(w - 10, curveBot - 3);
      ctx.strokeStyle = srcColor;
      ctx.stroke();

      ctx.beginPath();
      ctx.moveTo(10, curveBot - 3);
      ctx.lineTo(swapLeft, curveBot - 3);
      ctx.lineTo(swapRight, curveTop + 3);
      ctx.lineTo(w - 10, curveTop + 3);
      ctx.strokeStyle = tgtColor;
      ctx.stroke();

      // V3 Pre-Swap HPF Tension Lift Arc (1-2 bars right before Bar-1 swap)
      if (ma.style === 'CLUB_SWAP') {
        const liftSpanPx = blendW * (ma.transitionBars >= 16 ? 0.125 : 0.125);
        const liftX0 = Math.max(blendStart, swapCenter - liftSpanPx);
        ctx.setLineDash([2, 2]);
        ctx.strokeStyle = skin.isDark ? '#FFD166' : '#D97706';
        ctx.globalAlpha = 0.72;
        ctx.lineWidth = 1.4;
        ctx.beginPath();
        ctx.moveTo(liftX0, curveBot - 6);
        ctx.quadraticCurveTo((liftX0 + swapCenter) * 0.5, horizonY + 8, swapCenter, horizonY - 12);
        ctx.lineTo(swapCenter, curveBot - 6);
        ctx.stroke();
      }
      ctx.setLineDash([]);
    }
    ctx.globalAlpha = 1;

    // Static OUT / IN footer edge labels
    ctx.font = '700 9px "JetBrains Mono", monospace';
    ctx.textBaseline = 'bottom';
    ctx.fillStyle = srcColor;
    ctx.textAlign = 'left';
    ctx.fillText(`OUT ${ma.sourceDeck}`, 12, h - 6);

    ctx.fillStyle = tgtColor;
    ctx.textAlign = 'right';
    ctx.fillText(`IN ${ma.targetDeck}`, w - 12, h - 6);

    // Optical top/bottom vignette
    const edgeGrad = ctx.createLinearGradient(0, 0, 0, h);
    edgeGrad.addColorStop(0, skin.isDark ? 'rgba(0,0,0,0.28)' : 'rgba(15,23,42,0.05)');
    edgeGrad.addColorStop(0.14, 'rgba(0,0,0,0)');
    edgeGrad.addColorStop(0.84, 'rgba(0,0,0,0)');
    edgeGrad.addColorStop(1, skin.isDark ? 'rgba(0,0,0,0.34)' : 'rgba(15,23,42,0.07)');
    ctx.fillStyle = edgeGrad;
    ctx.fillRect(0, 0, w, h);

    ctx.restore();
  }

  public draw(
    state: DjEngineState,
    specA: SpectralWaveformData | null,
    specB: SpectralWaveformData | null,
    skin: HardwareSkinSpec,
    bassSwapImpulse = 0,
    interpolatedPhaseDelta?: number
  ): void {
    if (!this.ctx || this.w < 20 || this.h < 20) return;

    this.ensureStaticLayer(state, specA, specB, skin);

    const ma = state.mixAuto;
    const bothPlaying = state.decks.A.isPlaying && state.decks.B.isPlaying;
    const phaseDelta =
      interpolatedPhaseDelta !== undefined ? interpolatedPhaseDelta : state.syncPhaseDelta;
    const progressQ = Math.round(ma.progress * 320);
    const phaseQ = bothPlaying ? Math.round(phaseDelta * 64) : 9999;
    const swapPulseQ = Math.round(Math.max(0, Math.min(1, bassSwapImpulse)) * 32);

    if (
      !this.dirty &&
      ma.active === this.lastActive &&
      progressQ === this.lastProgressQ &&
      phaseQ === this.lastPhaseQ &&
      swapPulseQ === this.lastSwapPulseQ
    ) {
      return;
    }

    this.dirty = false;
    this.lastActive = ma.active;
    this.lastProgressQ = progressQ;
    this.lastPhaseQ = phaseQ;
    this.lastSwapPulseQ = swapPulseQ;

    const ctx = this.ctx;
    const w = this.w;
    const h = this.h;
    const blendStart = w * 0.16;
    const blendEnd = w * 0.84;
    const blendW = blendEnd - blendStart;
    const curveTop = 28;
    const curveBot = h - 30;

    ctx.save();
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);

    // 1. Single GPU-accelerated blit of the cached OffscreenCanvas waveform + grid + curves
    if (this.staticSurface) {
      ctx.drawImage(this.staticSurface, 0, 0, w, h);
    }

    // 2. Dynamic active blend aurora highlight
    if (ma.active && performanceGuard.enableBloom) {
      const livePulse = 0.09 + Math.sin(ma.progress * Math.PI) * 0.13;
      ctx.fillStyle = skin.mixAutoColor;
      ctx.globalAlpha = livePulse;
      ctx.fillRect(blendStart, 24, blendW, h - 50);
      ctx.globalAlpha = 1;
    }

    // 3. Dual-deck beat-phase convergence micro-gauge (60/120fps audio-clock interpolated)
    if (bothPlaying) {
      const midX = w * 0.5;
      const gaugeW = Math.min(88, blendW * 0.42);
      const halfG = gaugeW * 0.5;
      const gaugeY = 8.5;
      const isLocked = Math.abs(phaseDelta) < 0.06;
      const shiftPx = phaseDelta * gaugeW;

      ctx.strokeStyle = skin.isDark ? 'rgba(255,255,255,0.18)' : 'rgba(15,23,42,0.20)';
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.moveTo(midX - halfG, gaugeY);
      ctx.lineTo(midX + halfG, gaugeY);
      ctx.stroke();

      ctx.fillStyle = isLocked ? '#14E3A0' : skin.isDark ? 'rgba(255,255,255,0.45)' : 'rgba(15,23,42,0.45)';
      ctx.beginPath();
      ctx.moveTo(midX, gaugeY - 3);
      ctx.lineTo(midX + 3, gaugeY);
      ctx.lineTo(midX, gaugeY + 3);
      ctx.lineTo(midX - 3, gaugeY);
      ctx.closePath();
      ctx.fill();

      const pipAx = Math.max(midX - halfG, Math.min(midX + halfG, midX - shiftPx * 0.5));
      const pipBx = Math.max(midX - halfG, Math.min(midX + halfG, midX + shiftPx * 0.5));
      ctx.fillStyle = skin.deckAColor;
      ctx.fillRect(pipAx - 1.5, gaugeY - 3, 3, 6);
      ctx.fillStyle = skin.deckBColor;
      ctx.fillRect(pipBx - 1.5, gaugeY - 3, 3, 6);
    }

    // 4. Bass-Swap / Release diamond marker + dual chromatic shockwave rings
    const swapFrac = Math.max(0.25, Math.min(0.8, ma.bassSwapBar / Math.max(8, ma.transitionBars)));
    const midX = blendStart + blendW * swapFrac;
    const midY = (curveTop + curveBot) * 0.5;
    if (bassSwapImpulse > 0.02 && performanceGuard.enableBloom) {
      const pulseRadius = 7 + (1 - bassSwapImpulse) * 18;
      ctx.strokeStyle = '#FFD166';
      ctx.globalAlpha = bassSwapImpulse * 0.78;
      ctx.lineWidth = 1.9;
      ctx.beginPath();
      ctx.arc(midX, midY, pulseRadius, 0, Math.PI * 2);
      ctx.stroke();

      const outerRadius = 13 + (1 - bassSwapImpulse) * 28;
      ctx.strokeStyle = skin.mixAutoColor;
      ctx.globalAlpha = bassSwapImpulse * 0.42;
      ctx.lineWidth = 1.1;
      ctx.beginPath();
      ctx.arc(midX, midY, outerRadius, 0, Math.PI * 2);
      ctx.stroke();

      // Subtle vertical chromatic hairline flash at the exact Bar-1 swap boundary
      ctx.strokeStyle = '#FFFFFF';
      ctx.globalAlpha = bassSwapImpulse * 0.36;
      ctx.lineWidth = 1.3;
      ctx.beginPath();
      ctx.moveTo(midX, 20);
      ctx.lineTo(midX, h - 24);
      ctx.stroke();
    }

    ctx.fillStyle = bassSwapImpulse > 0.25 ? '#FFE599' : skin.mixAutoColor;
    ctx.globalAlpha = ma.active ? 0.96 : 0.52;
    const dSize = 4.8 + bassSwapImpulse * 2.0;
    ctx.beginPath();
    ctx.moveTo(midX, midY - dSize);
    ctx.lineTo(midX + dSize, midY);
    ctx.lineTo(midX, midY + dSize);
    ctx.lineTo(midX - dSize, midY);
    ctx.closePath();
    ctx.fill();
    ctx.globalAlpha = 1;

    // 5. Moving laser playhead during active AutoMix transition
    const cursorX = ma.active ? blendStart + blendW * ma.progress : blendStart;
    if (performanceGuard.enableBloom) {
      ctx.strokeStyle = skin.mixAutoColor;
      ctx.globalAlpha = ma.active ? 0.36 : 0.18;
      ctx.lineWidth = 6.5;
      ctx.beginPath();
      ctx.moveTo(cursorX, 18);
      ctx.lineTo(cursorX, h - 24);
      ctx.stroke();
    }

    ctx.strokeStyle = ma.active ? '#FFFFFF' : skin.mixAutoColor;
    ctx.globalAlpha = ma.active ? 0.96 : 0.78;
    ctx.lineWidth = 1.75;
    ctx.beginPath();
    ctx.moveTo(cursorX, 18);
    ctx.lineTo(cursorX, h - 24);
    ctx.stroke();

    // Precision top playhead triangle cap
    ctx.fillStyle = ma.active ? '#FFFFFF' : skin.mixAutoColor;
    ctx.beginPath();
    ctx.moveTo(cursorX - 3.5, 18);
    ctx.lineTo(cursorX + 3.5, 18);
    ctx.lineTo(cursorX, 22.5);
    ctx.closePath();
    ctx.fill();

    // 6. Dynamic center footer label (zero-alloc lookup during live blend)
    ctx.globalAlpha = 1;
    ctx.font = '700 9px "JetBrains Mono", monospace';
    ctx.textBaseline = 'bottom';
    ctx.fillStyle = skin.mixAutoColor;
    ctx.textAlign = 'center';
    const pctIdx = Math.max(0, Math.min(100, Math.round(ma.progress * 100)));
    ctx.fillText(
      ma.active
        ? LIVE_BLEND_LABELS[pctIdx]
        : `${ma.activeProfileName} · ${ma.transitionBars} BARS`,
      w * 0.5,
      h - 6
    );

    ctx.restore();
  }

  public override dispose(): void {
    super.dispose();
    if (this.staticSurface) {
      this.staticSurface.width = 1;
      this.staticSurface.height = 1;
    }
    this.staticSurface = null;
    this.staticCtx = null;
    this.bakedSpecA = null;
    this.bakedSpecB = null;
    this.bakedPocketRef = undefined;
  }
}

/**
 * 2. Interactive XY Touch FX Pad V2 (FX-specific DSP visual signatures + polar depth field)
 */
export class FxXyPadRenderer extends SizedCanvas {
  private lastSkinId = '';
  private lastFx: ActiveFxName = null;
  private lastXQ = -1;
  private lastYQ = -1;
  private lastActive = false;
  private lastAnimQ = -1;

  public draw(
    fx: ActiveFxName,
    x01: number,
    y01: number,
    active: boolean,
    skin: HardwareSkinSpec,
    timeMs: number
  ): void {
    if (!this.ctx || this.w < 20 || this.h < 20) return;

    const animStepMs = 20;
    const animQ = active || fx ? Math.floor(timeMs / animStepMs) : 0;
    const xQ = Math.round(x01 * 100);
    const yQ = Math.round(y01 * 100);

    if (
      !this.dirty &&
      skin.id === this.lastSkinId &&
      fx === this.lastFx &&
      xQ === this.lastXQ &&
      yQ === this.lastYQ &&
      active === this.lastActive &&
      animQ === this.lastAnimQ
    ) {
      return;
    }

    this.dirty = false;
    this.lastSkinId = skin.id;
    this.lastFx = fx;
    this.lastXQ = xQ;
    this.lastYQ = yQ;
    this.lastActive = active;
    this.lastAnimQ = animQ;

    const ctx = this.ctx;
    const w = this.w;
    const h = this.h;
    const bloom = performanceGuard.enableBloom;
    const secondary = performanceGuard.enableSecondaryFx;
    const accent =
      fx === 'phaser'
        ? '#B398FF'
        : fx === 'gate'
          ? '#14E3A0'
          : fx === 'crush' || fx === 'flanger'
            ? '#FF6B1A'
            : fx === 'riser'
              ? '#FFB84D'
              : skin.deckAColor;

    ctx.save();
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);

    if (bloom) {
      const padBg = ctx.createRadialGradient(w * 0.5, h * 0.5, 6, w * 0.5, h * 0.5, Math.max(w, h) * 0.72);
      if (skin.isDark) {
        padBg.addColorStop(0, '#131722');
        padBg.addColorStop(1, '#080A0F');
      } else {
        padBg.addColorStop(0, '#F8FAFD');
        padBg.addColorStop(1, '#E7EDF6');
      }
      ctx.fillStyle = padBg;
    } else {
      ctx.fillStyle = skin.isDark ? '#0B0D12' : '#ECEFF5';
    }
    ctx.fillRect(0, 0, w, h);

    // Subtle polar resonance rings centered on pad
    if (secondary) {
      const maxRingR = Math.min(w, h) * 0.44;
      ctx.strokeStyle = skin.isDark ? 'rgba(255,255,255,0.04)' : 'rgba(15,23,42,0.05)';
      ctx.lineWidth = 1;
      for (let rIdx = 1; rIdx <= 3; rIdx++) {
        ctx.beginPath();
        ctx.arc(w * 0.5, h * 0.5, (maxRingR * rIdx) / 3, 0, Math.PI * 2);
        ctx.stroke();
      }
    }

    for (let i = 1; i < 6; i++) {
      const gx = (w / 6) * i;
      const isCenter = i === 3;
      ctx.strokeStyle = skin.isDark
        ? isCenter
          ? 'rgba(255,255,255,0.10)'
          : 'rgba(255,255,255,0.038)'
        : isCenter
          ? 'rgba(15,23,42,0.13)'
          : 'rgba(15,23,42,0.055)';
      ctx.lineWidth = isCenter ? 1.1 : 0.9;
      ctx.beginPath();
      ctx.moveTo(gx, 0);
      ctx.lineTo(gx, h);
      ctx.stroke();
    }
    for (let j = 1; j < 4; j++) {
      const gy = (h / 4) * j;
      const isCenter = j === 2;
      ctx.strokeStyle = skin.isDark
        ? isCenter
          ? 'rgba(255,255,255,0.10)'
          : 'rgba(255,255,255,0.038)'
        : isCenter
          ? 'rgba(15,23,42,0.13)'
          : 'rgba(15,23,42,0.055)';
      ctx.lineWidth = isCenter ? 1.1 : 0.9;
      ctx.beginPath();
      ctx.moveTo(0, gy);
      ctx.lineTo(w, gy);
      ctx.stroke();
    }

    // Corner calibration brackets
    const bLen = 9;
    const bPad = 6;
    ctx.strokeStyle = skin.isDark ? 'rgba(255,255,255,0.16)' : 'rgba(15,23,42,0.18)';
    ctx.lineWidth = 1.1;
    ctx.beginPath();
    ctx.moveTo(bPad, bPad + bLen);
    ctx.lineTo(bPad, bPad);
    ctx.lineTo(bPad + bLen, bPad);
    ctx.moveTo(w - bPad - bLen, bPad);
    ctx.lineTo(w - bPad, bPad);
    ctx.lineTo(w - bPad, bPad + bLen);
    ctx.moveTo(bPad, h - bPad - bLen);
    ctx.lineTo(bPad, h - bPad);
    ctx.lineTo(bPad + bLen, h - bPad);
    ctx.moveTo(w - bPad - bLen, h - bPad);
    ctx.lineTo(w - bPad, h - bPad);
    ctx.lineTo(w - bPad, h - bPad - bLen);
    ctx.stroke();

    const px = Math.max(14, Math.min(w - 14, x01 * w));
    const py = Math.max(14, Math.min(h - 14, (1 - y01) * h));
    const phase = (timeMs * 0.0048) % (Math.PI * 2);

    // FX-Specific DSP Visual Signature Layer (Ultra / Balanced)
    if (secondary) {
      if (fx === 'gate') {
        const cols = 16;
        const barW = (w - 28) / cols;
        for (let c = 0; c < cols; c++) {
          const gatePhase = (c / cols + timeMs * 0.0008 * (1 + y01 * 2)) % 1;
          const gateOpen = gatePhase < 0.25 + x01 * 0.5 ? 1 : 0.14;
          const bh = (10 + y01 * h * 0.24) * gateOpen;
          ctx.fillStyle = accent;
          ctx.globalAlpha = 0.10 + gateOpen * 0.16;
          ctx.fillRect(14 + c * barW + 1, h * 0.5 - bh * 0.5, Math.max(2, barW - 3), bh);
        }
        ctx.globalAlpha = 1;
      } else if (fx === 'echo') {
        for (let k = 1; k <= 4; k++) {
          const echoR = (14 + k * (10 + x01 * 12)) + Math.sin(phase - k * 0.7) * 3;
          ctx.beginPath();
          ctx.arc(px, py, echoR, 0, Math.PI * 2);
          ctx.strokeStyle = accent;
          ctx.globalAlpha = (0.34 - k * 0.065) * (active ? 1.15 : 0.65);
          ctx.lineWidth = 1.25;
          ctx.stroke();
        }
        ctx.globalAlpha = 1;
      } else {
        // Secondary harmonic interference ribbon
        ctx.beginPath();
        for (let x = 0; x <= w; x += 4) {
          const norm = x / w;
          const env = Math.sin(norm * Math.PI);
          const amp = (0.07 + x01 * 0.22) * h * env;
          const freq = 4.5 + y01 * 12.0;
          const rawY = Math.cos(norm * Math.PI * freq - phase * 1.35) * amp;
          const y = h * 0.5 + (fx === 'crush' ? Math.round(rawY / 8) * 8 : rawY);
          if (x === 0) ctx.moveTo(x, y);
          else ctx.lineTo(x, y);
        }
        ctx.strokeStyle = accent;
        ctx.globalAlpha = fx ? 0.28 : 0.10;
        ctx.lineWidth = 1.45;
        ctx.stroke();
      }
    }

    // Primary resonant DSP waveform (quantized staircase in CRUSH mode, smooth harmonic otherwise)
    const stepX = secondary ? 3 : 5;
    ctx.beginPath();
    for (let x = 0; x <= w; x += stepX) {
      const norm = x / w;
      const env = Math.sin(norm * Math.PI);
      const amp = (0.11 + x01 * 0.34) * h * env;
      const freq = 2.5 + y01 * 8.5;
      const rawWave = Math.sin(norm * Math.PI * freq + phase) * amp;
      const y = h * 0.5 + (fx === 'crush' ? Math.round(rawWave / 10) * 10 : rawWave);
      if (x === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.strokeStyle = accent;
    if (bloom) {
      ctx.globalAlpha = fx ? 0.24 : 0.08;
      ctx.lineWidth = 7.0;
      ctx.stroke();
    }
    ctx.globalAlpha = fx ? 0.88 : 0.30;
    ctx.lineWidth = 2.1;
    ctx.stroke();
    ctx.globalAlpha = 1;

    // Crosshair guides
    ctx.strokeStyle = accent;
    ctx.globalAlpha = active ? 0.58 : 0.24;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(px, 0);
    ctx.lineTo(px, h);
    ctx.moveTo(0, py);
    ctx.lineTo(w, py);
    ctx.stroke();
    ctx.globalAlpha = 1;

    if (bloom) {
      const rad = active ? 54 : 34;
      const grad = ctx.createRadialGradient(px, py, 2, px, py, rad);
      grad.addColorStop(0, accent);
      grad.addColorStop(0.45, accent);
      grad.addColorStop(1, 'rgba(72,229,250,0)');
      ctx.fillStyle = grad;
      ctx.globalAlpha = active ? 0.44 : 0.22;
      ctx.beginPath();
      ctx.arc(px, py, rad, 0, Math.PI * 2);
      ctx.fill();
    }

    if (active && bloom) {
      const ripplePhase = (timeMs * 0.0026) % 1;
      const rippleR = 12 + ripplePhase * 38;
      ctx.beginPath();
      ctx.arc(px, py, rippleR, 0, Math.PI * 2);
      ctx.strokeStyle = accent;
      ctx.globalAlpha = (1 - ripplePhase) * 0.55;
      ctx.lineWidth = 1.5;
      ctx.stroke();
    }

    if (active || fx) {
      ctx.beginPath();
      ctx.arc(px, py, active ? 17 : 12, 0, Math.PI * 2);
      ctx.strokeStyle = accent;
      ctx.globalAlpha = active ? 0.72 : 0.36;
      ctx.lineWidth = 1.45;
      ctx.stroke();
    }
    ctx.globalAlpha = 1;

    ctx.fillStyle = accent;
    ctx.beginPath();
    ctx.arc(px, py, active ? 7.8 : 5.8, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = skin.isDark ? '#FFFFFF' : '#0F172A';
    ctx.lineWidth = 2;
    ctx.stroke();

    ctx.font = '700 8px "JetBrains Mono", monospace';
    ctx.fillStyle = skin.isDark ? 'rgba(255,255,255,0.42)' : 'rgba(15,23,42,0.48)';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'top';
    ctx.fillText(`Y ${yQ}${fx ? ` · ${fx.toUpperCase()}` : ''}`, 8, 7);
    ctx.textAlign = 'right';
    ctx.textBaseline = 'bottom';
    ctx.fillText(`X ${xQ}%`, w - 8, h - 7);

    ctx.restore();
  }
}
