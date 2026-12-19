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
    if (
      this.staticSurface &&
      this.bakedSpecA === specA &&
      this.bakedSpecB === specB &&
      this.bakedSkinId === skin.id &&
      this.bakedStyle === ma.style &&
      this.bakedBars === ma.transitionBars &&
      this.bakedSwapBar === ma.bassSwapBar &&
      this.bakedSourceDeck === ma.sourceDeck &&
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
      bgGrad.addColorStop(0, '#0B0D13');
      bgGrad.addColorStop(0.5, '#080A0F');
      bgGrad.addColorStop(1, '#06070B');
    } else {
      bgGrad.addColorStop(0, '#F1F5FA');
      bgGrad.addColorStop(1, '#E4EAF3');
    }
    ctx.fillStyle = bgGrad;
    ctx.fillRect(0, 0, w, h);

    const blendStart = w * 0.22;
    const blendEnd = w * 0.78;
    const blendW = blendEnd - blendStart;

    // Phrase-bar vertical gridlines + bar labels
    ctx.strokeStyle = skin.isDark ? 'rgba(255,255,255,0.05)' : 'rgba(15,23,42,0.065)';
    ctx.lineWidth = 1;
    const ticks = 8;
    const barStep = Math.max(1, Math.round(ma.transitionBars / ticks));
    ctx.font = '600 7.5px "JetBrains Mono", monospace';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';
    for (let i = 0; i <= ticks; i++) {
      const gx = blendStart + (blendW * i) / ticks;
      ctx.beginPath();
      ctx.moveTo(gx, 14);
      ctx.lineTo(gx, h - 22);
      ctx.stroke();
      if (i < ticks) {
        ctx.fillStyle = skin.isDark ? 'rgba(255,255,255,0.22)' : 'rgba(15,23,42,0.32)';
        ctx.fillText(String(i * barStep + 1), gx + 4, 4);
      }
    }

    // Center horizon hairline
    const horizonY = (18 + (h - 26)) * 0.5;
    ctx.strokeStyle = skin.isDark ? 'rgba(255,255,255,0.06)' : 'rgba(15,23,42,0.075)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(10, horizonY);
    ctx.lineTo(w - 10, horizonY);
    ctx.stroke();

    // Pre-rendered 3-Band RGB Spectral Energy Ribbons (baked once into OffscreenCanvas!)
    const topY = h * 0.34;
    const botY = h * 0.62;
    const maxH = h * 0.18;

    if (srcSpec || tgtSpec) {
      const stepX = 2;
      for (let x = 12; x < w - 12; x += stepX) {
        const norm = x / w;
        const outEnv = norm < 0.22 ? 1 : norm > 0.78 ? 0.03 : 1 - ((norm - 0.22) / 0.56) * 0.97;
        const inEnv = norm < 0.22 ? 0.03 : norm > 0.78 ? 1 : 0.03 + ((norm - 0.22) / 0.56) * 0.97;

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
          ctx.globalAlpha = 0.2 + outEnv * 0.68;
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
          ctx.globalAlpha = 0.2 + inEnv * 0.68;
          ctx.fillRect(x, botY - ampB, 1.5, ampB * 2);
          ctx.fillStyle = tgtColor;
          ctx.globalAlpha = 0.06 + inEnv * 0.18;
          ctx.fillRect(x, botY - ampB * 0.52, 1.5, ampB * 1.04);
        }
      }
      ctx.globalAlpha = 1;
    }

    // Sculpted crossfade bezier curves shaped to the active MixAuto profile
    const curveTop = 18;
    const curveBot = h - 26;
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
        ctx.globalAlpha = 0.22;
        ctx.lineWidth = 6.2;
        ctx.stroke();
      }
      ctx.globalAlpha = srcSpec || tgtSpec ? 0.72 : 0.94;
      ctx.lineWidth = 2.0;
      ctx.stroke();
    };

    drawCurve(true, srcColor);
    drawCurve(false, tgtColor);

    // Bass-swap dashed contour (aligned to computed Bar-9 / Bar-17 / Bar-25 swap point)
    if (ma.style === 'CLUB_SWAP' || ma.style === 'HARMONIC_FLOW') {
      const swapFrac = Math.max(0.25, Math.min(0.8, ma.bassSwapBar / Math.max(8, ma.transitionBars)));
      const swapCenter = blendStart + blendW * swapFrac;
      const swapHalf = blendW * (ma.style === 'CLUB_SWAP' ? 0.11 : 0.15);
      const swapLeft = Math.max(blendStart, swapCenter - swapHalf);
      const swapRight = Math.min(blendEnd, swapCenter + swapHalf);
      ctx.setLineDash([3, 3]);
      ctx.lineWidth = 1.25;
      ctx.globalAlpha = 0.55;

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
    edgeGrad.addColorStop(0, skin.isDark ? 'rgba(0,0,0,0.28)' : 'rgba(15,23,42,0.06)');
    edgeGrad.addColorStop(0.14, 'rgba(0,0,0,0)');
    edgeGrad.addColorStop(0.84, 'rgba(0,0,0,0)');
    edgeGrad.addColorStop(1, skin.isDark ? 'rgba(0,0,0,0.34)' : 'rgba(15,23,42,0.08)');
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
    const blendStart = w * 0.22;
    const blendEnd = w * 0.78;
    const blendW = blendEnd - blendStart;
    const curveTop = 18;
    const curveBot = h - 26;

    ctx.save();
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);

    // 1. Single GPU-accelerated blit of the cached OffscreenCanvas waveform + grid + curves
    if (this.staticSurface) {
      ctx.drawImage(this.staticSurface, 0, 0, w, h);
    }

    // 2. Dynamic active blend aurora highlight
    if (ma.active && performanceGuard.enableBloom) {
      const livePulse = 0.1 + Math.sin(ma.progress * Math.PI) * 0.14;
      ctx.fillStyle = skin.mixAutoColor;
      ctx.globalAlpha = livePulse;
      ctx.fillRect(blendStart, 14, blendW, h - 36);
      ctx.globalAlpha = 1;
    }

    // 3. Dual-deck beat-phase convergence micro-gauge (60/120fps audio-clock interpolated)
    if (bothPlaying) {
      const midX = w * 0.5;
      const gaugeW = Math.min(84, blendW * 0.44);
      const halfG = gaugeW * 0.5;
      const gaugeY = 8.5;
      const isLocked = Math.abs(phaseDelta) < 0.06;
      const shiftPx = phaseDelta * gaugeW;

      ctx.strokeStyle = skin.isDark ? 'rgba(255,255,255,0.16)' : 'rgba(15,23,42,0.18)';
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.moveTo(midX - halfG, gaugeY);
      ctx.lineTo(midX + halfG, gaugeY);
      ctx.stroke();

      ctx.fillStyle = isLocked ? '#22D97F' : skin.isDark ? 'rgba(255,255,255,0.4)' : 'rgba(15,23,42,0.4)';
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

    // 4. Bass-Swap / Release diamond marker + restrained chromatic swap impulse
    const swapFrac = Math.max(0.25, Math.min(0.8, ma.bassSwapBar / Math.max(8, ma.transitionBars)));
    const midX = blendStart + blendW * swapFrac;
    const midY = (curveTop + curveBot) * 0.5;
    if (bassSwapImpulse > 0.02 && performanceGuard.enableBloom) {
      const pulseRadius = 7 + (1 - bassSwapImpulse) * 14;
      ctx.strokeStyle = '#FFD166';
      ctx.globalAlpha = bassSwapImpulse * 0.72;
      ctx.lineWidth = 1.8;
      ctx.beginPath();
      ctx.arc(midX, midY, pulseRadius, 0, Math.PI * 2);
      ctx.stroke();

      // Subtle vertical chromatic hairline flash at the exact Bar-1 swap boundary
      ctx.strokeStyle = '#FFFFFF';
      ctx.globalAlpha = bassSwapImpulse * 0.32;
      ctx.lineWidth = 1.25;
      ctx.beginPath();
      ctx.moveTo(midX, 12);
      ctx.lineTo(midX, h - 22);
      ctx.stroke();
    }

    ctx.fillStyle = bassSwapImpulse > 0.25 ? '#FFE599' : skin.mixAutoColor;
    ctx.globalAlpha = ma.active ? 0.94 : 0.45;
    const dSize = 4.5 + bassSwapImpulse * 1.8;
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
      ctx.globalAlpha = ma.active ? 0.34 : 0.16;
      ctx.lineWidth = 6;
      ctx.beginPath();
      ctx.moveTo(cursorX, 8);
      ctx.lineTo(cursorX, h - 22);
      ctx.stroke();
    }

    ctx.strokeStyle = ma.active ? '#FFFFFF' : skin.mixAutoColor;
    ctx.globalAlpha = ma.active ? 0.96 : 0.7;
    ctx.lineWidth = 1.6;
    ctx.beginPath();
    ctx.moveTo(cursorX, 8);
    ctx.lineTo(cursorX, h - 22);
    ctx.stroke();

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
  }
}

/**
 * 2. Interactive XY Touch FX Pad (renders only when FX tab is open; adapts to PerformanceGuard)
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

    const animStepMs = 24;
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
          ? '#34D399'
          : fx === 'crush' || fx === 'flanger'
            ? '#FF6B1A'
            : skin.deckAColor;

    ctx.save();
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);

    if (bloom) {
      const padBg = ctx.createRadialGradient(w * 0.5, h * 0.5, 6, w * 0.5, h * 0.5, Math.max(w, h) * 0.72);
      if (skin.isDark) {
        padBg.addColorStop(0, '#12151C');
        padBg.addColorStop(1, '#090B0E');
      } else {
        padBg.addColorStop(0, '#F5F8FC');
        padBg.addColorStop(1, '#E5EBF3');
      }
      ctx.fillStyle = padBg;
    } else {
      ctx.fillStyle = skin.isDark ? '#0B0D12' : '#ECEFF5';
    }
    ctx.fillRect(0, 0, w, h);

    for (let i = 1; i < 6; i++) {
      const gx = (w / 6) * i;
      const isCenter = i === 3;
      ctx.strokeStyle = skin.isDark
        ? isCenter
          ? 'rgba(255,255,255,0.09)'
          : 'rgba(255,255,255,0.036)'
        : isCenter
          ? 'rgba(15,23,42,0.12)'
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
          ? 'rgba(255,255,255,0.09)'
          : 'rgba(255,255,255,0.036)'
        : isCenter
          ? 'rgba(15,23,42,0.12)'
          : 'rgba(15,23,42,0.055)';
      ctx.lineWidth = isCenter ? 1.1 : 0.9;
      ctx.beginPath();
      ctx.moveTo(0, gy);
      ctx.lineTo(w, gy);
      ctx.stroke();
    }

    // Corner calibration brackets
    const bLen = 8;
    const bPad = 5;
    ctx.strokeStyle = skin.isDark ? 'rgba(255,255,255,0.14)' : 'rgba(15,23,42,0.16)';
    ctx.lineWidth = 1;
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
    const phase = (timeMs * 0.0045) % (Math.PI * 2);

    // Secondary harmonic ribbon (Ultra tier only)
    if (secondary) {
      ctx.beginPath();
      for (let x = 0; x <= w; x += 4) {
        const norm = x / w;
        const env = Math.sin(norm * Math.PI);
        const amp = (0.06 + x01 * 0.2) * h * env;
        const freq = 4.5 + y01 * 12.0;
        const y = h * 0.5 + Math.cos(norm * Math.PI * freq - phase * 1.35) * amp;
        if (x === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      ctx.strokeStyle = accent;
      ctx.globalAlpha = fx ? 0.24 : 0.09;
      ctx.lineWidth = 1.4;
      ctx.stroke();
    }

    // Primary resonant waveform
    const stepX = secondary ? 3 : 5;
    ctx.beginPath();
    for (let x = 0; x <= w; x += stepX) {
      const norm = x / w;
      const env = Math.sin(norm * Math.PI);
      const amp = (0.1 + x01 * 0.32) * h * env;
      const freq = 2.5 + y01 * 8.5;
      const y = h * 0.5 + Math.sin(norm * Math.PI * freq + phase) * amp;
      if (x === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.strokeStyle = accent;
    if (bloom) {
      ctx.globalAlpha = fx ? 0.2 : 0.07;
      ctx.lineWidth = 6.5;
      ctx.stroke();
    }
    ctx.globalAlpha = fx ? 0.82 : 0.26;
    ctx.lineWidth = 2;
    ctx.stroke();
    ctx.globalAlpha = 1;

    // Crosshair guides
    ctx.strokeStyle = accent;
    ctx.globalAlpha = active ? 0.54 : 0.22;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(px, 0);
    ctx.lineTo(px, h);
    ctx.moveTo(0, py);
    ctx.lineTo(w, py);
    ctx.stroke();
    ctx.globalAlpha = 1;

    if (bloom) {
      const rad = active ? 48 : 30;
      const grad = ctx.createRadialGradient(px, py, 2, px, py, rad);
      grad.addColorStop(0, accent);
      grad.addColorStop(0.45, accent);
      grad.addColorStop(1, 'rgba(72,229,250,0)');
      ctx.fillStyle = grad;
      ctx.globalAlpha = active ? 0.42 : 0.22;
      ctx.beginPath();
      ctx.arc(px, py, rad, 0, Math.PI * 2);
      ctx.fill();
    }

    if (active && bloom) {
      const ripplePhase = (timeMs * 0.0026) % 1;
      const rippleR = 12 + ripplePhase * 34;
      ctx.beginPath();
      ctx.arc(px, py, rippleR, 0, Math.PI * 2);
      ctx.strokeStyle = accent;
      ctx.globalAlpha = (1 - ripplePhase) * 0.52;
      ctx.lineWidth = 1.4;
      ctx.stroke();
    }

    if (active || fx) {
      ctx.beginPath();
      ctx.arc(px, py, active ? 16 : 11, 0, Math.PI * 2);
      ctx.strokeStyle = accent;
      ctx.globalAlpha = active ? 0.68 : 0.32;
      ctx.lineWidth = 1.35;
      ctx.stroke();
    }
    ctx.globalAlpha = 1;

    ctx.fillStyle = accent;
    ctx.beginPath();
    ctx.arc(px, py, active ? 7.5 : 5.5, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = skin.isDark ? '#FFFFFF' : '#0F172A';
    ctx.lineWidth = 2;
    ctx.stroke();

    ctx.font = '700 8px "JetBrains Mono", monospace';
    ctx.fillStyle = skin.isDark ? 'rgba(255,255,255,0.34)' : 'rgba(15,23,42,0.42)';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'top';
    ctx.fillText(`Y ${yQ}`, 8, 7);
    ctx.textAlign = 'right';
    ctx.textBaseline = 'bottom';
    ctx.fillText(`X ${xQ}%`, w - 8, h - 7);

    ctx.restore();
  }
}
