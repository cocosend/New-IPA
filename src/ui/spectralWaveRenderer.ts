import { spectralRgbTuple } from '../audio/spectralAnalyzer';
import {
  ActiveFxName,
  DjEngineState,
  SpectralWaveformData,
} from '../types';
import { HardwareSkinSpec } from './jogPlatterEngine';

function sampleSmooth(
  data: SpectralWaveformData,
  norm01: number
): [number, number, number, number] {
  const wrapped = ((norm01 % 1) + 1) % 1;
  const fIdx = wrapped * (data.bins - 1);
  const i0 = Math.floor(fIdx);
  const i1 = Math.min(data.bins - 1, i0 + 1);
  const rawFrac = fIdx - i0;
  const frac = rawFrac * rawFrac * (3 - 2 * rawFrac);
  const l = data.low[i0] + (data.low[i1] - data.low[i0]) * frac;
  const m = data.mid[i0] + (data.mid[i1] - data.mid[i0]) * frac;
  const h = data.high[i0] + (data.high[i1] - data.high[i0]) * frac;
  const p = data.peak[i0] + (data.peak[i1] - data.peak[i0]) * frac;
  return [l, m, h, p];
}

class SizedCanvas {
  protected canvas: HTMLCanvasElement;
  protected ctx: CanvasRenderingContext2D | null;
  protected w = 0;
  protected h = 0;
  protected dpr = 1;
  protected lastSig = '';
  private ro: ResizeObserver | null = null;

  constructor(canvas: HTMLCanvasElement) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d', { alpha: false });
    this.syncSize();
    if (typeof ResizeObserver !== 'undefined') {
      this.ro = new ResizeObserver(() => {
        this.syncSize();
        this.lastSig = '';
      });
      this.ro.observe(canvas);
    }
  }

  public syncSize(): void {
    const rect = this.canvas.getBoundingClientRect();
    const w = Math.round(rect.width);
    const h = Math.round(rect.height);
    if (w < 8 || h < 8) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 3);
    if (w === this.w && h === this.h && dpr === this.dpr) return;
    this.w = w;
    this.h = h;
    this.dpr = dpr;
    this.canvas.width = Math.round(w * dpr);
    this.canvas.height = Math.round(h * dpr);
    this.lastSig = '';
  }

  public invalidate(): void {
    this.lastSig = '';
  }

  public dispose(): void {
    this.ro?.disconnect();
    this.ro = null;
  }
}

/**
 * 1. MIXAUTO Blend Curve Canvas (renders only when MIXAUTO tab is open; zero synthetic demo waves)
 */
export class MixAutoPlanCanvasRenderer extends SizedCanvas {
  public draw(
    state: DjEngineState,
    specA: SpectralWaveformData | null,
    specB: SpectralWaveformData | null,
    skin: HardwareSkinSpec
  ): void {
    if (!this.ctx || this.w < 40 || this.h < 30) return;

    const ma = state.mixAuto;
    const sc = state.spectralCompare;
    const dA = state.decks.A;
    const dB = state.decks.B;
    const bothPlaying = dA.isPlaying && dB.isPlaying;
    const phaseQ = bothPlaying ? Math.round(state.syncPhaseDelta * 40) : 999;
    const energyQ = Math.round((sc.fullA + sc.fullB) * 12);
    const sig = `${skin.id}|${this.w}x${this.h}|${ma.active ? 1 : 0}|${Math.round(
      ma.progress * 200
    )}|${ma.style}|${ma.transitionBars}|${ma.sourceDeck}|${specA ? specA.bins : 0}|${
      specB ? specB.bins : 0
    }|${energyQ}|${phaseQ}`;
    if (sig === this.lastSig) return;
    this.lastSig = sig;

    const ctx = this.ctx;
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

    // Subtle phrase-bar vertical gridlines + crisp bar markers
    ctx.strokeStyle = skin.isDark ? 'rgba(255,255,255,0.05)' : 'rgba(15,23,42,0.065)';
    ctx.lineWidth = 1;
    const ticks = ma.transitionBars === 4 ? 4 : 8;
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
        ctx.fillText(`${i * barStep + 1}`, gx + 4, 4);
      }
    }

    // Luminous aurora glow inside active blend window
    const livePulse = ma.active ? 0.14 + Math.sin(ma.progress * Math.PI) * 0.14 : 0.08;
    const blendGrad = ctx.createLinearGradient(blendStart, 0, blendEnd, 0);
    blendGrad.addColorStop(0, 'rgba(167,139,250,0)');
    blendGrad.addColorStop(0.5, `rgba(167,139,250,${livePulse.toFixed(3)})`);
    blendGrad.addColorStop(1, 'rgba(167,139,250,0)');
    ctx.fillStyle = blendGrad;
    ctx.fillRect(blendStart, 0, blendW, h);

    // Subtle horizontal center-horizon axis hairline
    const horizonY = (18 + (h - 26)) * 0.5;
    ctx.strokeStyle = skin.isDark ? 'rgba(255,255,255,0.06)' : 'rgba(15,23,42,0.075)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(10, horizonY);
    ctx.lineTo(w - 10, horizonY);
    ctx.stroke();

    const topY = h * 0.34;
    const botY = h * 0.62;
    const maxH = h * 0.18;

    // Real loaded track 3-band spectral energy ribbons (only drawn when user tracks are loaded)
    if (srcSpec || tgtSpec) {
      for (let x = 12; x < w - 12; x += 2.2) {
        const norm = x / w;
        const outEnv = norm < 0.22 ? 1 : norm > 0.78 ? 0.03 : 1 - ((norm - 0.22) / 0.56) * 0.97;
        const inEnv = norm < 0.22 ? 0.03 : norm > 0.78 ? 1 : 0.03 + ((norm - 0.22) / 0.56) * 0.97;

        if (srcSpec) {
          const [lA, mA, hA, pA] = sampleSmooth(srcSpec, norm * 0.8 + 0.1);
          const ampA = Math.max(1.2, pA * maxH * outEnv);
          const [rA, gA, bA] = spectralRgbTuple(lA, mA, hA);
          ctx.fillStyle = `rgb(${rA},${gA},${bA})`;
          ctx.globalAlpha = 0.18 + outEnv * 0.62;
          ctx.fillRect(x, topY - ampA, 1.5, ampA * 2);
          ctx.fillStyle = srcColor;
          ctx.globalAlpha = 0.08 + outEnv * 0.22;
          ctx.fillRect(x, topY - ampA * 0.55, 1.5, ampA * 1.1);
        }
        if (tgtSpec) {
          const [lB, mB, hB, pB] = sampleSmooth(tgtSpec, norm * 0.8);
          const ampB = Math.max(1.2, pB * maxH * inEnv);
          const [rB, gB, bB] = spectralRgbTuple(lB, mB, hB);
          ctx.fillStyle = `rgb(${rB},${gB},${bB})`;
          ctx.globalAlpha = 0.18 + inEnv * 0.62;
          ctx.fillRect(x, botY - ampB, 1.5, ampB * 2);
          ctx.fillStyle = tgtColor;
          ctx.globalAlpha = 0.08 + inEnv * 0.22;
          ctx.fillRect(x, botY - ampB * 0.55, 1.5, ampB * 1.1);
        }
      }
      ctx.globalAlpha = 1;
    }

    // Sculpted glowing crossfade bezier curves shaped to the active MixAuto style
    const curveTop = 18;
    const curveBot = h - 26;
    const cStart = ma.style === 'CUT' ? blendStart + blendW * 0.44 : blendStart;
    const cEnd = ma.style === 'CUT' ? blendStart + blendW * 0.56 : blendEnd;
    const cSpan = cEnd - cStart;
    const cp1Frac = ma.style === 'ENERGY' ? 0.58 : 0.44;
    const cp2Frac = ma.style === 'ENERGY' ? 0.72 : 0.56;
    const drawCurve = (isOutgoing: boolean, color: string) => {
      const yStart = isOutgoing ? curveTop : curveBot;
      const yEnd = isOutgoing ? curveBot : curveTop;

      // Soft ribbon fill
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

      // Optical outer glow stroke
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
      ctx.globalAlpha = 0.24;
      ctx.lineWidth = 6.5;
      ctx.lineCap = 'round';
      ctx.stroke();

      // Razor crisp primary curve
      ctx.globalAlpha = srcSpec || tgtSpec ? 0.72 : 0.94;
      ctx.lineWidth = 2.0;
      ctx.stroke();
    };

    drawCurve(true, srcColor);
    drawCurve(false, tgtColor);

    // Subtle low-band (sub-bass) handover contour when using bass-aware blend styles
    if (ma.style === 'BASS_SWAP' || ma.style === 'SMOOTH' || ma.style === 'STEM') {
      const swapHalf = blendW * (ma.style === 'BASS_SWAP' ? 0.12 : 0.18);
      const swapLeft = w * 0.5 - swapHalf;
      const swapRight = w * 0.5 + swapHalf;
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

      if (ma.style === 'SMOOTH' || ma.style === 'BASS_SWAP') {
        const midY = (curveTop + curveBot) * 0.5;
        ctx.beginPath();
        ctx.moveTo(blendStart + blendW * 0.14, midY - 6);
        ctx.quadraticCurveTo(w * 0.5, midY + 9, blendEnd - blendW * 0.14, midY - 6);
        ctx.strokeStyle = skin.mixAutoColor;
        ctx.globalAlpha = ma.active ? 0.52 : 0.28;
        ctx.lineWidth = 1.25;
        ctx.stroke();
      }
    }
    ctx.globalAlpha = 1;

    // Dual-Deck Beat-Phase Convergence Micro-Gauge (visible when both tracks are playing)
    if (bothPlaying) {
      const midX = w * 0.5;
      const gaugeW = Math.min(84, blendW * 0.44);
      const halfG = gaugeW * 0.5;
      const gaugeY = 8.5;
      const isLocked = Math.abs(state.syncPhaseDelta) < 0.06;
      const shiftPx = state.syncPhaseDelta * gaugeW;

      ctx.strokeStyle = skin.isDark ? 'rgba(255,255,255,0.16)' : 'rgba(15,23,42,0.18)';
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.moveTo(midX - halfG, gaugeY);
      ctx.lineTo(midX + halfG, gaugeY);
      ctx.stroke();

      // Center phase lock diamond
      ctx.fillStyle = isLocked ? '#22D97F' : skin.isDark ? 'rgba(255,255,255,0.4)' : 'rgba(15,23,42,0.4)';
      ctx.beginPath();
      ctx.moveTo(midX, gaugeY - 3);
      ctx.lineTo(midX + 3, gaugeY);
      ctx.lineTo(midX, gaugeY + 3);
      ctx.lineTo(midX - 3, gaugeY);
      ctx.closePath();
      ctx.fill();

      // Opposing A / B phase pips converging on center when beat-matched
      const pipAx = Math.max(midX - halfG, Math.min(midX + halfG, midX - shiftPx * 0.5));
      const pipBx = Math.max(midX - halfG, Math.min(midX + halfG, midX + shiftPx * 0.5));
      ctx.fillStyle = skin.deckAColor;
      ctx.fillRect(pipAx - 1.5, gaugeY - 3, 3, 6);
      ctx.fillStyle = skin.deckBColor;
      ctx.fillRect(pipBx - 1.5, gaugeY - 3, 3, 6);
    }

    // Bass-swap handover diamond marker at exact center
    const midX = w * 0.5;
    const midY = (curveTop + curveBot) * 0.5;
    ctx.fillStyle = skin.mixAutoColor;
    ctx.globalAlpha = ma.active ? 0.92 : 0.45;
    ctx.beginPath();
    ctx.moveTo(midX, midY - 4.5);
    ctx.lineTo(midX + 4.5, midY);
    ctx.lineTo(midX, midY + 4.5);
    ctx.lineTo(midX - 4.5, midY);
    ctx.closePath();
    ctx.fill();
    ctx.globalAlpha = 1;

    // Luminous laser playhead during active MixAuto blend
    const cursorX = ma.active ? blendStart + blendW * ma.progress : blendStart;
    ctx.strokeStyle = skin.mixAutoColor;
    ctx.globalAlpha = ma.active ? 0.34 : 0.18;
    ctx.lineWidth = 6;
    ctx.beginPath();
    ctx.moveTo(cursorX, 8);
    ctx.lineTo(cursorX, h - 22);
    ctx.stroke();

    ctx.strokeStyle = ma.active ? '#FFFFFF' : skin.mixAutoColor;
    ctx.globalAlpha = ma.active ? 0.96 : 0.7;
    ctx.lineWidth = 1.6;
    ctx.beginPath();
    ctx.moveTo(cursorX, 8);
    ctx.lineTo(cursorX, h - 22);
    ctx.stroke();

    // Clean precision footer labels
    ctx.globalAlpha = 1;
    ctx.font = '700 9px "JetBrains Mono", monospace';
    ctx.textBaseline = 'bottom';
    ctx.fillStyle = srcColor;
    ctx.textAlign = 'left';
    ctx.fillText(`OUT ${ma.sourceDeck}`, 12, h - 6);

    ctx.fillStyle = skin.mixAutoColor;
    ctx.textAlign = 'center';
    ctx.fillText(
      ma.active
        ? `LIVE BLEND · ${Math.round(ma.progress * 100)}%`
        : `${ma.style.replace('_', ' ')} · ${ma.transitionBars} BARS`,
      w * 0.5,
      h - 6
    );

    ctx.fillStyle = tgtColor;
    ctx.textAlign = 'right';
    ctx.fillText(`IN ${ma.targetDeck}`, w - 12, h - 6);

    // Soft optical edge vignette framing
    const edgeGrad = ctx.createLinearGradient(0, 0, 0, h);
    edgeGrad.addColorStop(0, skin.isDark ? 'rgba(0,0,0,0.28)' : 'rgba(15,23,42,0.06)');
    edgeGrad.addColorStop(0.14, 'rgba(0,0,0,0)');
    edgeGrad.addColorStop(0.84, 'rgba(0,0,0,0)');
    edgeGrad.addColorStop(1, skin.isDark ? 'rgba(0,0,0,0.34)' : 'rgba(15,23,42,0.08)');
    ctx.fillStyle = edgeGrad;
    ctx.fillRect(0, 0, w, h);

    ctx.restore();
  }
}

/**
 * 2. Interactive XY Touch FX Pad (renders only when FX tab is open)
 */
export class FxXyPadRenderer extends SizedCanvas {
  public draw(
    fx: ActiveFxName,
    x01: number,
    y01: number,
    active: boolean,
    skin: HardwareSkinSpec,
    timeMs: number
  ): void {
    if (!this.ctx || this.w < 20 || this.h < 20) return;

    const animQ = active || fx ? Math.floor(timeMs / 28) : 0;
    const sig = `${skin.id}|${this.w}x${this.h}|${fx ?? 'none'}|${Math.round(x01 * 100)}|${Math.round(
      y01 * 100
    )}|${active ? 1 : 0}|${animQ}`;
    if (sig === this.lastSig) return;
    this.lastSig = sig;

    const ctx = this.ctx;
    const w = this.w;
    const h = this.h;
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
    const padBg = ctx.createRadialGradient(w * 0.5, h * 0.5, 6, w * 0.5, h * 0.5, Math.max(w, h) * 0.72);
    if (skin.isDark) {
      padBg.addColorStop(0, '#12151C');
      padBg.addColorStop(1, '#090B0E');
    } else {
      padBg.addColorStop(0, '#F5F8FC');
      padBg.addColorStop(1, '#E5EBF3');
    }
    ctx.fillStyle = padBg;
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

    // Crisp micro optical corner calibration brackets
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

    // Secondary harmonic overtone ribbon
    ctx.beginPath();
    for (let x = 0; x <= w; x += 3) {
      const norm = x / w;
      const env = Math.sin(norm * Math.PI);
      const amp = (0.06 + x01 * 0.2) * h * env;
      const freq = 4.5 + y01 * 12.0;
      const y = h * 0.5 + Math.cos(norm * Math.PI * freq - phase * 1.35) * amp;
      if (x === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.strokeStyle = accent;
    ctx.globalAlpha = fx ? 0.26 : 0.1;
    ctx.lineWidth = 1.4;
    ctx.stroke();

    // Primary resonant waveform with subtle bloom pass
    ctx.beginPath();
    for (let x = 0; x <= w; x += 2.5) {
      const norm = x / w;
      const env = Math.sin(norm * Math.PI);
      const amp = (0.1 + x01 * 0.32) * h * env;
      const freq = 2.5 + y01 * 8.5;
      const y = h * 0.5 + Math.sin(norm * Math.PI * freq + phase) * amp;
      if (x === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.strokeStyle = accent;
    ctx.globalAlpha = fx ? 0.2 : 0.07;
    ctx.lineWidth = 6.5;
    ctx.stroke();
    ctx.globalAlpha = fx ? 0.82 : 0.26;
    ctx.lineWidth = 2;
    ctx.stroke();
    ctx.globalAlpha = 1;

    // Crosshair guide lines + outer optical ring reticle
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

    if (active) {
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

    // Crisp micro coordinate axis legend
    ctx.font = '700 8px "JetBrains Mono", monospace';
    ctx.fillStyle = skin.isDark ? 'rgba(255,255,255,0.34)' : 'rgba(15,23,42,0.42)';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'top';
    ctx.fillText(`Y ${Math.round(y01 * 100)}`, 8, 7);
    ctx.textAlign = 'right';
    ctx.textBaseline = 'bottom';
    ctx.fillText(`X ${Math.round(x01 * 100)}%`, w - 8, h - 7);

    ctx.restore();
  }
}
