/**
 * ARTSS DJ CREATOR — Three-Layer CDJ-3000X GPU Jog Renderer (Step 14)
 *
 * Architecture:
 * - `SharedJogOverlayCache`: renders EXACTLY 2 shared offscreen static surfaces reused for BOTH Deck A & B:
 *     * Layer 1 Static Bezel: matte obsidian housing, 1px metallic bevel, 60 perimeter micro-ticks, inner shadow.
 *     * Layer 3 Static Glass Specular Overlay: fixed diagonal glass sheen, edge vignette, spindle mask.
 *   Budget: <= 0.76 MB mobile ultra (180px@1.75), <= 0.56 MB balanced (180px@1.5), <= 0.25 MB eco (180px@1.0).
 *   Forces `canvas.width = 0; canvas.height = 0` on EVERY rebuild and `dispose()` to flush WebKit backing store.
 * - `renderDeckJog()`: strictly ZERO-ALLOCATION hot path (0 createLinearGradient, 0 createRadialGradient,
 *   0 object/array allocations per frame). Uses cached geometry + fast `ctx.drawImage(ImageBitmap)`.
 */

import type { PerformanceTier } from '../../core/PerformanceGuard';
import type { JogZone } from './jogKinematics';

const TWO_PI = Math.PI * 2;
const HALF_PI = Math.PI * 0.5;
const CUE_COLORS: readonly string[] = ['#48E5FA', '#22D97F', '#FFB424', '#D966FF'];

export interface OverlayCanvasLike {
  width: number;
  height: number;
  getContext(type: '2d'): Overlay2DContextLike | null;
}

export interface OverlayGradientLike {
  addColorStop(offset: number, color: string): void;
}

export interface Overlay2DContextLike {
  fillStyle: string | OverlayGradientLike | CanvasPattern;
  strokeStyle: string | OverlayGradientLike | CanvasPattern;
  lineWidth: number;
  lineCap: CanvasLineCap;
  globalAlpha: number;
  save(): void;
  restore(): void;
  setTransform(a: number, b: number, c: number, d: number, e: number, f: number): void;
  clearRect(x: number, y: number, w: number, h: number): void;
  fillRect(x: number, y: number, w: number, h: number): void;
  beginPath(): void;
  closePath(): void;
  arc(x: number, y: number, radius: number, startAngle: number, endAngle: number): void;
  moveTo(x: number, y: number): void;
  lineTo(x: number, y: number): void;
  stroke(): void;
  fill(): void;
  clip(): void;
  translate(x: number, y: number): void;
  rotate(angle: number): void;
  drawImage(
    image: unknown,
    dx: number,
    dy: number,
    dw: number,
    dh: number
  ): void;
  createRadialGradient(
    x0: number,
    y0: number,
    r0: number,
    x1: number,
    y1: number,
    r1: number
  ): OverlayGradientLike;
  createLinearGradient(x0: number, y0: number, x1: number, y1: number): OverlayGradientLike;
}

export interface OverlaySurfaceFactory {
  create(pixelSize: number): OverlayCanvasLike;
}

function defaultOverlaySurfaceFactory(pixelSize: number): OverlayCanvasLike {
  if (typeof OffscreenCanvas !== 'undefined') {
    return new OffscreenCanvas(pixelSize, pixelSize) as unknown as OverlayCanvasLike;
  }
  const c = document.createElement('canvas');
  c.width = pixelSize;
  c.height = pixelSize;
  return c as unknown as OverlayCanvasLike;
}

/**
 * Computes capped pixel resolution for the shared 2-surface static overlay cache.
 * Mobile reference (180 px):
 * - ultra @ 1.75 => 315 px (0.757 MB dual RGBA <= 0.76 MB)
 * - balanced @ 1.5 => 270 px (0.556 MB dual RGBA <= 0.56 MB)
 * - eco @ 1.0 => 180 px (0.247 MB dual RGBA <= 0.25 MB)
 */
export function computeOverlayCachePixelSize(
  cssSize: number,
  tier: PerformanceTier,
  isMobile: boolean
): number {
  const safeCss = Number.isFinite(cssSize) && cssSize > 0 ? Math.round(cssSize) : 180;
  const clampedCss = isMobile ? Math.min(safeCss, 180) : Math.min(safeCss, 224);
  const dprCap =
    tier === 'eco' ? 1.0 : tier === 'balanced' ? 1.5 : isMobile ? 1.75 : 1.75;
  return Math.max(80, Math.round(clampedCss * dprCap));
}

export function estimateOverlayCacheVramMb(pixelSize: number): number {
  if (!Number.isFinite(pixelSize) || pixelSize <= 0) return 0;
  const bytes = 2 * pixelSize * pixelSize * 4;
  return Number((bytes / (1024 * 1024)).toFixed(3));
}

/**
 * Shared 2-surface static offscreen cache reused across BOTH Deck A and Deck B.
 */
export class SharedJogOverlayCache {
  private readonly factory: OverlaySurfaceFactory;
  private bezelSurface: OverlayCanvasLike | null = null;
  private glassSurface: OverlayCanvasLike | null = null;
  private pixelSize = 0;
  private bakedTier: PerformanceTier | '' = '';
  private bakedMobile = false;
  private rebuildCountVal = 0;
  private flushedCountVal = 0;

  constructor(factory?: OverlaySurfaceFactory) {
    this.factory = factory ?? { create: defaultOverlaySurfaceFactory };
  }

  public get bezelOverlay(): OverlayCanvasLike | null {
    return this.bezelSurface;
  }

  public get glassOverlay(): OverlayCanvasLike | null {
    return this.glassSurface;
  }

  public get cachedPixelSize(): number {
    return this.pixelSize;
  }

  public get vramMb(): number {
    return this.bezelSurface && this.glassSurface
      ? estimateOverlayCacheVramMb(this.pixelSize)
      : 0;
  }

  public get rebuildCount(): number {
    return this.rebuildCountVal;
  }

  public get flushedCount(): number {
    return this.flushedCountVal;
  }

  public ensureBuilt(cssSize: number, tier: PerformanceTier, isMobile: boolean): void {
    const targetPx = computeOverlayCachePixelSize(cssSize, tier, isMobile);
    if (
      this.bezelSurface &&
      this.glassSurface &&
      this.pixelSize === targetPx &&
      this.bakedTier === tier &&
      this.bakedMobile === isMobile
    ) {
      return;
    }

    this.flushSurfaces();
    this.pixelSize = targetPx;
    this.bakedTier = tier;
    this.bakedMobile = isMobile;
    this.rebuildCountVal++;

    const bezel = this.factory.create(targetPx);
    const glass = this.factory.create(targetPx);
    bezel.width = targetPx;
    bezel.height = targetPx;
    glass.width = targetPx;
    glass.height = targetPx;

    const bCtx = bezel.getContext('2d');
    const gCtx = glass.getContext('2d');
    if (bCtx) this.paintStaticBezel(bCtx, targetPx, tier);
    if (gCtx) this.paintStaticGlass(gCtx, targetPx, tier);

    this.bezelSurface = bezel;
    this.glassSurface = glass;
  }

  /**
   * Layer 1 Static Bezel: matte obsidian housing, 1px metallic chamfer bevel,
   * 60 perimeter micro-ticks, and deep inner platter seat shadow.
   */
  private paintStaticBezel(
    ctx: Overlay2DContextLike,
    size: number,
    tier: PerformanceTier
  ): void {
    const cx = size * 0.5;
    const cy = size * 0.5;
    const outerR = size * 0.495;
    const innerR = size * 0.422;

    ctx.clearRect(0, 0, size, size);

    // Matte obsidian outer chassis ring
    const housingGrad = ctx.createRadialGradient(
      cx * 0.72,
      cy * 0.62,
      outerR * 0.55,
      cx,
      cy,
      outerR
    );
    housingGrad.addColorStop(0, '#232830');
    housingGrad.addColorStop(0.72, '#13161b');
    housingGrad.addColorStop(1, '#08090c');

    ctx.beginPath();
    ctx.arc(cx, cy, outerR, 0, TWO_PI);
    ctx.fillStyle = housingGrad;
    ctx.fill();

    // Thin 1px metallic bevel rim
    ctx.beginPath();
    ctx.arc(cx, cy, outerR - 1, 0, TWO_PI);
    ctx.strokeStyle = 'rgba(255,255,255,0.16)';
    ctx.lineWidth = Math.max(1, size / 280);
    ctx.stroke();

    // 60 crisp perimeter micro-ticks (skip heavy passes in eco)
    if (tier !== 'eco') {
      ctx.lineCap = 'round';
      for (let i = 0; i < 60; i++) {
        const a = -HALF_PI + (i / 60) * TWO_PI;
        const cos = Math.cos(a);
        const sin = Math.sin(a);
        const isMajor = i % 5 === 0;
        const r1 = outerR * (isMajor ? 0.905 : 0.922);
        const r2 = outerR * 0.955;
        ctx.beginPath();
        ctx.moveTo(cx + cos * r1, cy + sin * r1);
        ctx.lineTo(cx + cos * r2, cy + sin * r2);
        ctx.strokeStyle = isMajor ? 'rgba(255,255,255,0.28)' : 'rgba(255,255,255,0.11)';
        ctx.lineWidth = isMajor ? Math.max(1.1, size / 210) : Math.max(0.7, size / 320);
        ctx.stroke();
      }
    }

    // Deep recessed shadow seat for rotating disc
    const seatGrad = ctx.createRadialGradient(cx, cy, innerR * 0.88, cx, cy, innerR * 1.07);
    seatGrad.addColorStop(0, 'rgba(0,0,0,0.86)');
    seatGrad.addColorStop(0.68, 'rgba(0,0,0,0.52)');
    seatGrad.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.beginPath();
    ctx.arc(cx, cy, innerR * 1.07, 0, TWO_PI);
    ctx.fillStyle = seatGrad;
    ctx.fill();
  }

  /**
   * Layer 3 Static Glass Specular Overlay: fixed diagonal glass reflection,
   * edge vignette, and subtle center spindle recess (remains fixed while Layer 2 spins).
   */
  private paintStaticGlass(
    ctx: Overlay2DContextLike,
    size: number,
    tier: PerformanceTier
  ): void {
    const cx = size * 0.5;
    const cy = size * 0.5;
    const discR = size * 0.422;
    const spindleR = discR * 0.36;

    ctx.clearRect(0, 0, size, size);

    ctx.save();
    ctx.beginPath();
    ctx.arc(cx, cy, discR, 0, TWO_PI);
    ctx.clip();

    // Subtle edge vignette around spinning disc
    const vig = ctx.createRadialGradient(cx, cy, discR * 0.58, cx, cy, discR);
    vig.addColorStop(0, 'rgba(0,0,0,0)');
    vig.addColorStop(0.82, 'rgba(0,0,0,0.18)');
    vig.addColorStop(1, 'rgba(0,0,0,0.56)');
    ctx.fillStyle = vig;
    ctx.fillRect(cx - discR, cy - discR, discR * 2, discR * 2);

    // Fixed diagonal studio glass specular sheen
    if (tier !== 'eco') {
      const sheen = ctx.createLinearGradient(
        cx - discR * 0.85,
        cy - discR * 0.85,
        cx + discR * 0.75,
        cy + discR * 0.75
      );
      sheen.addColorStop(0, 'rgba(255,255,255,0.18)');
      sheen.addColorStop(0.24, 'rgba(255,255,255,0.035)');
      sheen.addColorStop(0.56, 'rgba(255,255,255,0)');
      sheen.addColorStop(0.88, 'rgba(255,255,255,0.015)');
      sheen.addColorStop(1, 'rgba(255,255,255,0.10)');
      ctx.fillStyle = sheen;
      ctx.fillRect(cx - discR, cy - discR, discR * 2, discR * 2);
    }

    ctx.restore();

    // Recessed center sapphire spindle lens ring mask (keeps center readout crisp)
    const hubGrad = ctx.createRadialGradient(cx, cy, spindleR * 0.65, cx, cy, spindleR * 1.12);
    hubGrad.addColorStop(0, 'rgba(11,13,16,0.72)');
    hubGrad.addColorStop(0.78, 'rgba(11,13,16,0.42)');
    hubGrad.addColorStop(1, 'rgba(11,13,16,0)');
    ctx.beginPath();
    ctx.arc(cx, cy, spindleR * 1.12, 0, TWO_PI);
    ctx.fillStyle = hubGrad;
    ctx.fill();

    ctx.beginPath();
    ctx.arc(cx, cy, spindleR * 1.02, 0, TWO_PI);
    ctx.strokeStyle = 'rgba(255,255,255,0.14)';
    ctx.lineWidth = Math.max(0.8, size / 300);
    ctx.stroke();
  }

  private flushSurfaces(): void {
    if (this.bezelSurface) {
      this.bezelSurface.width = 0;
      this.bezelSurface.height = 0;
      this.bezelSurface = null;
      this.flushedCountVal++;
    }
    if (this.glassSurface) {
      this.glassSurface.width = 0;
      this.glassSurface.height = 0;
      this.glassSurface = null;
      this.flushedCountVal++;
    }
  }

  public dispose(): void {
    this.flushSurfaces();
    this.pixelSize = 0;
    this.bakedTier = '';
  }
}

export interface JogRenderParams {
  cssSize: number;
  dpr: number;
  tier: PerformanceTier;
  isMobile: boolean;
  angleRad: number;
  progress01: number;
  remainingSec: number;
  hasTrack: boolean;
  isPlaying: boolean;
  subEnergy01: number;
  bassSwapImpulse01: number;
  accentR: number;
  accentG: number;
  accentB: number;
  skinBitmap: unknown | null;
  activeZone: JogZone;
  isVinylTouched: boolean;
  isRimTouched: boolean;
  rimBendRatio: number;
  hotCueProgress0: number;
  hotCueProgress1: number;
  hotCueProgress2: number;
  hotCueProgress3: number;
}

/**
 * Reusable zero-allocation scratch params object for callers (avoids per-frame literals).
 */
export function createJogRenderParams(): JogRenderParams {
  return {
    cssSize: 0,
    dpr: 1,
    tier: 'ultra',
    isMobile: false,
    angleRad: 0,
    progress01: 0,
    remainingSec: 0,
    hasTrack: false,
    isPlaying: false,
    subEnergy01: 0,
    bassSwapImpulse01: 0,
    accentR: 78,
    accentG: 168,
    accentB: 184,
    skinBitmap: null,
    activeZone: 'OUTSIDE',
    isVinylTouched: false,
    isRimTouched: false,
    rimBendRatio: 0,
    hotCueProgress0: -1,
    hotCueProgress1: -1,
    hotCueProgress2: -1,
    hotCueProgress3: -1,
  };
}

/**
 * Zero-allocation 3-layer CDJ-3000X jog renderer.
 * Reuses cached `SharedJogOverlayCache` (Layer 1 & Layer 3) and pre-formatted color strings.
 * Strictly ZERO `createLinearGradient` / `createRadialGradient` / array or object allocations per frame.
 */
export class JogWheelRenderer {
  private readonly sharedOverlays: SharedJogOverlayCache;
  private cachedAccentKey = -1;
  private cachedAccentStroke = 'rgb(78,168,184)';
  private cachedAccentGlow = 'rgba(78,168,184,0.32)';
  private cachedSize = 0;
  private cx = 0;
  private cy = 0;
  private discR = 0;
  private ledR = 0;
  private progressR = 0;
  private spindleR = 0;

  constructor(sharedOverlays: SharedJogOverlayCache) {
    this.sharedOverlays = sharedOverlays;
  }

  private syncGeometry(size: number): void {
    if (size === this.cachedSize) return;
    this.cachedSize = size;
    this.cx = size * 0.5;
    this.cy = size * 0.5;
    this.discR = size * 0.422;
    this.ledR = size * 0.448;
    this.progressR = size * 0.474;
    this.spindleR = this.discR * 0.36;
  }

  private syncAccentStrings(r: number, g: number, b: number): void {
    const cr = r < 0 ? 0 : r > 255 ? 255 : r | 0;
    const cg = g < 0 ? 0 : g > 255 ? 255 : g | 0;
    const cb = b < 0 ? 0 : b > 255 ? 255 : b | 0;
    const key = (cr << 16) | (cg << 8) | cb;
    if (key === this.cachedAccentKey) return;
    this.cachedAccentKey = key;
    this.cachedAccentStroke = `rgb(${cr},${cg},${cb})`;
    this.cachedAccentGlow = `rgba(${cr},${cg},${cb},0.34)`;
  }

  public renderDeckJog(ctx: Overlay2DContextLike, p: Readonly<JogRenderParams>): void {
    const size = p.cssSize;
    if (size < 32) return;

    this.syncGeometry(size);
    this.syncAccentStrings(p.accentR, p.accentG, p.accentB);
    this.sharedOverlays.ensureBuilt(size, p.tier, p.isMobile);

    const cx = this.cx;
    const cy = this.cy;
    const discR = this.discR;
    const ledR = this.ledR;
    const progressR = this.progressR;
    const spindleR = this.spindleR;
    const isEco = p.tier === 'eco';

    ctx.setTransform(p.dpr, 0, 0, p.dpr, 0, 0);
    ctx.clearRect(0, 0, size, size);

    // ------------------------------------------------------------------
    // PASS 1 — Layer 1 Static Bezel + Audio-Reactive Outer LED Ring
    // ------------------------------------------------------------------
    const bezel = this.sharedOverlays.bezelOverlay;
    if (bezel) {
      ctx.drawImage(bezel, 0, 0, size, size);
    }

    if (isEco) {
      // Minimal static contour in eco mode
      ctx.beginPath();
      ctx.arc(cx, cy, ledR, 0, TWO_PI);
      ctx.strokeStyle = this.cachedAccentStroke;
      ctx.globalAlpha = p.hasTrack ? 0.42 : 0.16;
      ctx.lineWidth = 1.5;
      ctx.stroke();
      ctx.globalAlpha = 1;
    } else {
      // Base subtle track ring
      ctx.beginPath();
      ctx.arc(cx, cy, ledR, 0, TWO_PI);
      ctx.strokeStyle = 'rgba(255,255,255,0.08)';
      ctx.lineWidth = 2.0;
      ctx.stroke();

      // Audio-reactive sub-bass + restrained BASS_SWAP chromatic pulse
      const ledAlpha = p.hasTrack
        ? Math.min(1, 0.28 + p.subEnergy01 * 0.46 + p.bassSwapImpulse01 * 0.36)
        : 0.14;
      ctx.beginPath();
      ctx.arc(cx, cy, ledR, 0, TWO_PI);
      ctx.strokeStyle = p.bassSwapImpulse01 > 0.22 ? '#FFD6A0' : this.cachedAccentStroke;
      ctx.globalAlpha = ledAlpha;
      ctx.lineWidth = 1.8 + p.subEnergy01 * 1.4 + p.bassSwapImpulse01 * 1.1;
      ctx.stroke();
      ctx.globalAlpha = 1;
    }

    // ------------------------------------------------------------------
    // PASS 2 — Layer 2 (ONLY Rotating Layer: ImageBitmap or Minimal Vector)
    // ------------------------------------------------------------------
    ctx.save();
    ctx.beginPath();
    ctx.arc(cx, cy, discR, 0, TWO_PI);
    ctx.clip();
    ctx.translate(cx, cy);
    ctx.rotate(p.angleRad);

    if (p.skinBitmap && !isEco) {
      const d = discR * 2;
      ctx.drawImage(p.skinBitmap, -discR, -discR, d, d);
    } else {
      // Pure vector minimal_ring / eco fallback (0 raster allocations)
      ctx.fillStyle = '#0b0d10';
      ctx.fillRect(-discR, -discR, discR * 2, discR * 2);
      ctx.beginPath();
      ctx.arc(0, 0, discR * 0.72, 0, TWO_PI);
      ctx.strokeStyle = 'rgba(255,255,255,0.09)';
      ctx.lineWidth = 1.0;
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(0, 0, discR * 0.54, 0, TWO_PI);
      ctx.strokeStyle = this.cachedAccentGlow;
      ctx.lineWidth = 1.2;
      ctx.stroke();
    }

    // Rotating crisp optical playhead cue needle (tracks vinyl angle directly)
    ctx.beginPath();
    ctx.moveTo(0, -discR + 2);
    ctx.lineTo(0, -spindleR - 4);
    ctx.strokeStyle = p.isVinylTouched ? '#FFFFFF' : this.cachedAccentStroke;
    ctx.lineWidth = p.isVinylTouched ? 3.0 : 2.2;
    ctx.lineCap = 'round';
    ctx.stroke();

    ctx.beginPath();
    ctx.moveTo(0, -discR + 2);
    ctx.lineTo(0, -discR + Math.max(12, discR * 0.24));
    ctx.strokeStyle = '#FFFFFF';
    ctx.lineWidth = 1.4;
    ctx.stroke();

    ctx.restore();

    // ------------------------------------------------------------------
    // PASS 3 — Layer 3 Static Glass Overlay + Fixed CDJ-3000X Telemetry
    // ------------------------------------------------------------------
    const glass = this.sharedOverlays.glassOverlay;
    if (glass) {
      ctx.drawImage(glass, 0, 0, size, size);
    }

    // Fixed track progress / remaining arc around outer bezel
    if (p.hasTrack && p.progress01 > 0) {
      const clampedProg = p.progress01 > 1 ? 1 : p.progress01;
      const urgent = p.isPlaying && p.remainingSec > 0 && p.remainingSec < 12;
      ctx.beginPath();
      ctx.arc(cx, cy, progressR, -HALF_PI, -HALF_PI + clampedProg * TWO_PI);
      ctx.strokeStyle = urgent ? '#FF3C4B' : this.cachedAccentStroke;
      ctx.globalAlpha = 0.88;
      ctx.lineWidth = 2.1;
      ctx.lineCap = 'round';
      ctx.stroke();
      ctx.globalAlpha = 1;
    }

    // Compact Hot Cue perimeter markers (0 allocations)
    if (p.hasTrack) {
      this.drawHotCueTick(ctx, cx, cy, progressR, p.hotCueProgress0, CUE_COLORS[0]);
      this.drawHotCueTick(ctx, cx, cy, progressR, p.hotCueProgress1, CUE_COLORS[1]);
      this.drawHotCueTick(ctx, cx, cy, progressR, p.hotCueProgress2, CUE_COLORS[2]);
      this.drawHotCueTick(ctx, cx, cy, progressR, p.hotCueProgress3, CUE_COLORS[3]);
    }

    // Touch mode feedback: Vinyl Center hold ring vs Pitch-Bend Rim arc
    if (p.isVinylTouched) {
      ctx.beginPath();
      ctx.arc(cx, cy, discR * 0.70, 0, TWO_PI);
      ctx.strokeStyle = '#FFFFFF';
      ctx.globalAlpha = 0.42;
      ctx.lineWidth = 1.6;
      ctx.stroke();
      ctx.globalAlpha = 1;
    } else if (p.isRimTouched && p.rimBendRatio !== 0) {
      const bendSpan = Math.min(0.85, Math.abs(p.rimBendRatio) * 11.0);
      ctx.beginPath();
      ctx.arc(
        cx,
        cy,
        progressR + 1.5,
        -HALF_PI + (p.rimBendRatio >= 0 ? 0 : -bendSpan),
        -HALF_PI + (p.rimBendRatio >= 0 ? bendSpan : 0)
      );
      ctx.strokeStyle = '#FFFFFF';
      ctx.globalAlpha = 0.82;
      ctx.lineWidth = 2.4;
      ctx.lineCap = 'round';
      ctx.stroke();
      ctx.globalAlpha = 1;
    }

    // Fixed 12-o'clock top-dead-center optical index prism
    ctx.beginPath();
    ctx.moveTo(cx, 1.5);
    ctx.lineTo(cx - 4.0, 8.2);
    ctx.lineTo(cx + 4.0, 8.2);
    ctx.closePath();
    ctx.fillStyle = p.isVinylTouched || p.isRimTouched ? '#FFFFFF' : this.cachedAccentStroke;
    ctx.fill();
  }

  private drawHotCueTick(
    ctx: Overlay2DContextLike,
    cx: number,
    cy: number,
    radius: number,
    prog01: number,
    color: string
  ): void {
    if (prog01 < 0 || prog01 > 1) return;
    const a = -HALF_PI + prog01 * TWO_PI;
    const cos = Math.cos(a);
    const sin = Math.sin(a);
    ctx.beginPath();
    ctx.moveTo(cx + cos * (radius - 2.6), cy + sin * (radius - 2.6));
    ctx.lineTo(cx + cos * (radius + 2.6), cy + sin * (radius + 2.6));
    ctx.strokeStyle = color;
    ctx.lineWidth = 2.2;
    ctx.lineCap = 'round';
    ctx.stroke();
  }
}
