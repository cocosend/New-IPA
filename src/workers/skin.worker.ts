/**
 * ARTSS DJ CREATOR — Dedicated Jog Skin Decode & Preset Worker (Step 13)
 *
 * Full iOS WebKit / Safari protection:
 * 1. NEVER passes `resizeWidth` / `resizeHeight` / `resizeQuality` to `createImageBitmap`.
 * 2. Decodes EXIF/HEIC safely via `{ imageOrientation: 'from-image' }` inside `try/catch`,
 *    falling back to plain `createImageBitmap(blob)`.
 * 3. Draws centered square crop over `#0b0d10`, then IMMEDIATELY calls `rawBitmap.close()` in `finally`
 *    (releases up to 46.51 MB from a 12 MP iPhone photo right after draw).
 * 4. Guards Safari `transferToImageBitmap() === null` by falling back to `createImageBitmap(canvas)`.
 * 5. Encodes cache copy STRICTLY as `image/jpeg` (quality 0.85) and checks `blob.type === 'image/jpeg'`.
 * 6. Resets `canvas.width = 0; canvas.height = 0` inside `finally` to flush WebKit backing store.
 * 7. Transfers finished `ImageBitmap` + JPEG `ArrayBuffer` as zero-copy `Transferable`.
 */

import {
  SKIN_BG_HEX,
  SKIN_JPEG_MIME,
  SKIN_JPEG_QUALITY,
  computeCenterSquareCrop,
  extractRestrainedAccentRgb,
  getDefaultAccentForDeck,
  getPresetAccentRgb,
} from '../ui/skins/jogSkinFormat';
import type {
  JogSkinAccentRgb,
  JogSkinDeckId,
  JogSkinPresetId,
  SkinWorkerRequest,
  SkinWorkerResponse,
  SkinWorkerSuccessResponse,
} from '../ui/skins/jogSkinTypes';

export interface SkinImageBitmapLike {
  readonly width: number;
  readonly height: number;
  close(): void;
}

export interface SkinCanvasGradientLike {
  addColorStop(offset: number, color: string): void;
}

export interface SkinCanvas2DContextLike {
  fillStyle: string | SkinCanvasGradientLike;
  strokeStyle: string | SkinCanvasGradientLike;
  lineWidth: number;
  globalAlpha: number;
  fillRect(x: number, y: number, w: number, h: number): void;
  drawImage(
    image: unknown,
    sx: number,
    sy: number,
    sw: number,
    sh: number,
    dx: number,
    dy: number,
    dw: number,
    dh: number
  ): void;
  beginPath(): void;
  arc(x: number, y: number, radius: number, startAngle: number, endAngle: number): void;
  stroke(): void;
  fill(): void;
  moveTo(x: number, y: number): void;
  lineTo(x: number, y: number): void;
  createRadialGradient(
    x0: number,
    y0: number,
    r0: number,
    x1: number,
    y1: number,
    r1: number
  ): SkinCanvasGradientLike;
  createLinearGradient(x0: number, y0: number, x1: number, y1: number): SkinCanvasGradientLike;
  getImageData(sx: number, sy: number, sw: number, sh: number): {
    readonly data: Uint8ClampedArray;
    readonly width: number;
    readonly height: number;
  };
}

export interface SkinCanvasSurfaceLike {
  width: number;
  height: number;
  getContext(type: '2d'): SkinCanvas2DContextLike | null;
  transferToImageBitmap?: () => SkinImageBitmapLike | null;
  convertToBlob?: (options: { type: string; quality: number }) => Promise<Blob>;
  toBlob?: (cb: (blob: Blob | null) => void, type?: string, quality?: number) => void;
}

export interface SkinBitmapCreateOptions {
  readonly imageOrientation?: 'from-image';
}

export interface SkinCanvasRuntime {
  acquireCanvas(size: number): SkinCanvasSurfaceLike;
  createImageBitmapFromBlob(
    blob: Blob,
    options?: SkinBitmapCreateOptions
  ): Promise<SkinImageBitmapLike>;
  createImageBitmapFromCanvas(canvas: SkinCanvasSurfaceLike): Promise<SkinImageBitmapLike>;
}

/**
 * Generates high-craft procedural hardware platter textures directly on OffscreenCanvas
 * (0 KB of embedded raster bytes in JS bundle).
 */
export function renderProceduralPresetToCanvas(
  ctx: SkinCanvas2DContextLike,
  size: number,
  presetId: JogSkinPresetId,
  deckId: JogSkinDeckId = 'A'
): void {
  const cx = size * 0.5;
  const cy = size * 0.5;
  const maxR = size * 0.5;

  // Base obsidian studio fill
  ctx.globalAlpha = 1;
  ctx.fillStyle = SKIN_BG_HEX;
  ctx.fillRect(0, 0, size, size);

  if (presetId === 'CREATOR_PRINT') {
    // Dual built-in silk author print:
    // Deck A = Crimson Silk (#2b050d -> #8e1429 -> #d83d54)
    // Deck B = Purple Silk  (#1b0426 -> #68107a -> #b826bd)
    const isA = deckId === 'A';
    const baseDeep = isA ? '#2b050d' : '#1b0426';
    const baseMid = isA ? '#5c0b1b' : '#400852';
    const silkMain = isA ? '#8e1429' : '#68107a';
    const silkBright = isA ? '#d83d54' : '#b826bd';
    const sheenColor = isA ? 'rgba(255, 164, 180, 0.28)' : 'rgba(236, 168, 255, 0.28)';
    const rimCrest = isA ? 'rgba(255, 198, 210, 0.44)' : 'rgba(244, 200, 255, 0.42)';
    const shadowFold = isA ? 'rgba(20, 2, 7, 0.52)' : 'rgba(13, 2, 22, 0.54)';

    // Smooth diagonal silk base gradient
    const baseGrad = ctx.createLinearGradient(0, size * 0.1, size, size * 0.9);
    baseGrad.addColorStop(0, baseDeep);
    baseGrad.addColorStop(0.38, baseMid);
    baseGrad.addColorStop(0.72, silkMain);
    baseGrad.addColorStop(1, baseDeep);
    ctx.fillStyle = baseGrad;
    ctx.fillRect(0, 0, size, size);

    // Subtle luminous diagonal core glow
    const coreGlow = ctx.createRadialGradient(
      cx * (isA ? 0.86 : 1.14),
      cy * 0.82,
      maxR * 0.05,
      cx,
      cy,
      maxR * 1.05
    );
    coreGlow.addColorStop(0, silkBright);
    coreGlow.addColorStop(0.42, silkMain);
    coreGlow.addColorStop(0.82, baseMid);
    coreGlow.addColorStop(1, baseDeep);
    ctx.globalAlpha = 0.62;
    ctx.fillStyle = coreGlow;
    ctx.fillRect(0, 0, size, size);
    ctx.globalAlpha = 1;

    // Multi-layered flowing silk wave ribbons across platter
    const waveCount = 7;
    const sampleSteps = 36;
    const phaseSign = isA ? 1 : -1;
    for (let w = 0; w < waveCount; w++) {
      const t = w / (waveCount - 1);
      const baseY = size * (0.06 + t * 0.88);
      const amp1 = size * (0.075 + 0.028 * Math.sin(w * 1.3 + 0.4));
      const amp2 = size * 0.032;
      const freq1 = (Math.PI * (1.35 + (w % 3) * 0.22)) / size;
      const freq2 = (Math.PI * 2.6) / size;
      const ph1 = (w * 0.95 + (isA ? 0.3 : 1.7)) * phaseSign;
      const ph2 = w * 1.65;
      const tilt = (isA ? -0.14 : 0.14) * size;
      const ribbonHeight = size * (0.16 + 0.04 * (w % 2));

      // Silk ribbon body (gradient from deep fold shadow to illuminated silk crest)
      const foldGrad = ctx.createLinearGradient(0, baseY - amp1, 0, baseY + ribbonHeight);
      foldGrad.addColorStop(0, shadowFold);
      foldGrad.addColorStop(0.28, silkMain);
      foldGrad.addColorStop(0.56, silkBright);
      foldGrad.addColorStop(0.84, baseMid);
      foldGrad.addColorStop(1, 'rgba(11, 13, 16, 0)');

      ctx.beginPath();
      for (let s = 0; s <= sampleSteps; s++) {
        const u = s / sampleSteps;
        const x = u * size;
        const y =
          baseY +
          (u - 0.5) * tilt +
          Math.sin(x * freq1 + ph1) * amp1 +
          Math.cos(x * freq2 + ph2) * amp2;
        if (s === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      ctx.lineTo(size, baseY + ribbonHeight + amp1);
      ctx.lineTo(0, baseY + ribbonHeight + amp1);
      ctx.globalAlpha = 0.44 + (w % 2) * 0.12;
      ctx.fillStyle = foldGrad;
      ctx.fill();

      // Delicate specular silk ridge highlight tracing the wave fold crest
      ctx.beginPath();
      for (let s = 0; s <= sampleSteps; s++) {
        const u = s / sampleSteps;
        const x = u * size;
        const y =
          baseY +
          (u - 0.5) * tilt +
          Math.sin(x * freq1 + ph1) * amp1 +
          Math.cos(x * freq2 + ph2) * amp2;
        if (s === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      ctx.globalAlpha = 1;
      ctx.strokeStyle = w % 2 === 0 ? rimCrest : sheenColor;
      ctx.lineWidth = Math.max(1.0, size / (w % 2 === 0 ? 220 : 310));
      ctx.stroke();
    }

    // Ultra-fine vinyl tracking micro-grooves over silk so platter spin reads crisply
    const grooveStep = Math.max(3.6, size / 78);
    for (let r = maxR * 0.42; r < maxR * 0.94; r += grooveStep) {
      ctx.beginPath();
      ctx.arc(cx, cy, r, 0, Math.PI * 2);
      ctx.strokeStyle = 'rgba(255,255,255,0.032)';
      ctx.lineWidth = 0.65;
      ctx.stroke();
    }

    // Obsidian studio perimeter vignette for seamless integration with matte dark deck bezel
    const vig = ctx.createRadialGradient(cx, cy, maxR * 0.32, cx, cy, maxR * 1.02);
    vig.addColorStop(0, 'rgba(11,13,16,0.06)');
    vig.addColorStop(0.68, 'rgba(11,13,16,0.22)');
    vig.addColorStop(0.92, 'rgba(11,13,16,0.62)');
    vig.addColorStop(1, 'rgba(7,8,10,0.88)');
    ctx.fillStyle = vig;
    ctx.fillRect(0, 0, size, size);
  } else if (presetId === 'BRUSHED_GUNMETAL') {
    const baseGrad = ctx.createRadialGradient(
      cx * 0.72,
      cy * 0.64,
      size * 0.04,
      cx,
      cy,
      maxR * 1.04
    );
    baseGrad.addColorStop(0, '#2a3038');
    baseGrad.addColorStop(0.55, '#191d23');
    baseGrad.addColorStop(1, '#0b0d10');
    ctx.fillStyle = baseGrad;
    ctx.fillRect(0, 0, size, size);

    // Fine concentric CNC-lathed brushed aluminum rings
    const step = Math.max(1.5, size / 192);
    for (let r = size * 0.14; r < maxR * 0.99; r += step) {
      const band = Math.sin(r * 0.37) * 0.5 + 0.5;
      const alpha = 0.025 + band * 0.055;
      ctx.beginPath();
      ctx.arc(cx, cy, r, 0, Math.PI * 2);
      ctx.strokeStyle = band > 0.55 ? `rgba(214,224,236,${alpha.toFixed(3)})` : `rgba(8,10,14,${(alpha * 1.4).toFixed(3)})`;
      ctx.lineWidth = Math.max(0.6, step * 0.62);
      ctx.stroke();
    }

    // Subtle brushed diagonal sheen
    const sheen = ctx.createLinearGradient(0, 0, size, size);
    sheen.addColorStop(0, 'rgba(255,255,255,0.08)');
    sheen.addColorStop(0.32, 'rgba(255,255,255,0.01)');
    sheen.addColorStop(0.68, 'rgba(255,255,255,0.0)');
    sheen.addColorStop(1, 'rgba(255,255,255,0.055)');
    ctx.fillStyle = sheen;
    ctx.fillRect(0, 0, size, size);
  } else if (presetId === 'CARBON_MATTE') {
    ctx.fillStyle = '#0e1116';
    ctx.fillRect(0, 0, size, size);

    // Crisp 2x2 diagonal carbon twill micro-weave
    const cell = Math.max(4, Math.round(size / 64));
    for (let y = 0; y < size; y += cell) {
      const rowShift = Math.floor(y / cell) % 4;
      for (let x = 0; x < size; x += cell) {
        const colPhase = (Math.floor(x / cell) + rowShift) % 4;
        if (colPhase === 0) {
          ctx.fillStyle = '#1b2028';
        } else if (colPhase === 1) {
          ctx.fillStyle = '#151920';
        } else if (colPhase === 2) {
          ctx.fillStyle = '#101319';
        } else {
          ctx.fillStyle = '#0b0d10';
        }
        ctx.fillRect(x, y, cell - 0.5, cell - 0.5);
      }
    }

    // Matte concentric vignette so rim reads cleanly
    const vig = ctx.createRadialGradient(cx, cy, maxR * 0.22, cx, cy, maxR * 1.02);
    vig.addColorStop(0, 'rgba(255,255,255,0.045)');
    vig.addColorStop(0.65, 'rgba(11,13,16,0.22)');
    vig.addColorStop(1, 'rgba(6,7,9,0.78)');
    ctx.fillStyle = vig;
    ctx.fillRect(0, 0, size, size);
  } else {
    // OBSIDIAN_VINYL: ultra-deep pressed matte obsidian micro-grooves
    const vinylGrad = ctx.createRadialGradient(cx, cy, maxR * 0.16, cx, cy, maxR);
    vinylGrad.addColorStop(0, '#161a21');
    vinylGrad.addColorStop(0.32, '#0c0e12');
    vinylGrad.addColorStop(0.68, '#14181f');
    vinylGrad.addColorStop(0.95, '#090b0e');
    vinylGrad.addColorStop(1, '#060709');
    ctx.fillStyle = vinylGrad;
    ctx.fillRect(0, 0, size, size);

    const step = Math.max(1.8, size / 160);
    for (let r = maxR * 0.34; r < maxR * 0.96; r += step) {
      const norm = r / maxR;
      const isTrackGap =
        Math.abs(norm - 0.54) < 0.012 ||
        Math.abs(norm - 0.72) < 0.012 ||
        Math.abs(norm - 0.87) < 0.01;
      ctx.beginPath();
      ctx.arc(cx, cy, r, 0, Math.PI * 2);
      ctx.strokeStyle = isTrackGap
        ? 'rgba(255,255,255,0.14)'
        : (Math.round(r / step) & 1) === 0
          ? 'rgba(255,255,255,0.045)'
          : 'rgba(0,0,0,0.28)';
      ctx.lineWidth = isTrackGap ? 1.15 : 0.7;
      ctx.stroke();
    }
  }

  // Subtle recessed center collar ring for cohesive CDJ hardware depth
  ctx.beginPath();
  ctx.arc(cx, cy, maxR * 0.38, 0, Math.PI * 2);
  ctx.strokeStyle = 'rgba(255,255,255,0.09)';
  ctx.lineWidth = Math.max(1, size / 256);
  ctx.stroke();
}

function drawObsidianArtworkVignette(ctx: SkinCanvas2DContextLike, size: number): void {
  const cx = size * 0.5;
  const cy = size * 0.5;
  const maxR = size * 0.5;
  const vig = ctx.createRadialGradient(cx, cy, maxR * 0.34, cx, cy, maxR * 1.02);
  vig.addColorStop(0, 'rgba(11,13,16,0.04)');
  vig.addColorStop(0.68, 'rgba(11,13,16,0.22)');
  vig.addColorStop(1, 'rgba(11,13,16,0.68)');
  ctx.fillStyle = vig;
  ctx.fillRect(0, 0, size, size);
}

async function safeDecodeBlob(
  blob: Blob,
  runtime: SkinCanvasRuntime
): Promise<SkinImageBitmapLike> {
  // Strictly NO resizeWidth / resizeHeight / resizeQuality options (Safari WebKit incompatibility).
  try {
    return await runtime.createImageBitmapFromBlob(blob, { imageOrientation: 'from-image' });
  } catch {
    return await runtime.createImageBitmapFromBlob(blob);
  }
}

async function encodeCanvasToStrictJpegBuffer(canvas: SkinCanvasSurfaceLike): Promise<ArrayBuffer> {
  let blob: Blob | null = null;
  if (typeof canvas.convertToBlob === 'function') {
    blob = await canvas.convertToBlob({
      type: SKIN_JPEG_MIME,
      quality: SKIN_JPEG_QUALITY,
    });
  } else if (typeof canvas.toBlob === 'function') {
    blob = await new Promise<Blob | null>((resolve) => {
      canvas.toBlob?.(resolve, SKIN_JPEG_MIME, SKIN_JPEG_QUALITY);
    });
  }
  if (!blob) {
    throw new Error('Skin JPEG encoding produced null Blob.');
  }
  if (blob.type !== SKIN_JPEG_MIME) {
    throw new Error(`Expected ${SKIN_JPEG_MIME} output, received "${blob.type}".`);
  }
  return await blob.arrayBuffer();
}

function sampleAccentFromCanvas(
  ctx: SkinCanvas2DContextLike,
  size: number,
  fallback: JogSkinAccentRgb
): JogSkinAccentRgb {
  try {
    const img = ctx.getImageData(0, 0, size, size);
    return extractRestrainedAccentRgb(img.data, img.width, img.height, fallback);
  } catch {
    return fallback;
  }
}

/**
 * Executes a single skin generation / image decode job with all WebKit memory guards.
 * Shared between Dedicated `SkinWorker` and the main-thread fallback canvas path.
 */
export async function processSkinDecodeJob(
  job: SkinWorkerRequest,
  runtime: SkinCanvasRuntime
): Promise<SkinWorkerSuccessResponse> {
  const size = job.targetSize;
  const canvas = runtime.acquireCanvas(size);
  let rawBitmap: SkinImageBitmapLike | null = null;
  let finalBitmap: SkinImageBitmapLike | null = null;

  try {
    canvas.width = size;
    canvas.height = size;
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      throw new Error('Skin 2D canvas context unavailable.');
    }

    let accentRgb: JogSkinAccentRgb = getDefaultAccentForDeck(job.deckId);

    if (job.kind === 'preset') {
      renderProceduralPresetToCanvas(ctx, size, job.presetId, job.deckId);
      accentRgb = getPresetAccentRgb(job.presetId, job.deckId);
    } else {
      const sourceBlob =
        job.kind === 'decode_blob' && job.blob
          ? job.blob
          : job.buffer
            ? new Blob([job.buffer], { type: job.mimeType || SKIN_JPEG_MIME })
            : null;
      if (!sourceBlob) {
        throw new Error('Skin decode job missing image source data.');
      }

      rawBitmap = await safeDecodeBlob(sourceBlob, runtime);
      try {
        ctx.fillStyle = SKIN_BG_HEX;
        ctx.fillRect(0, 0, size, size);
        const crop = computeCenterSquareCrop(rawBitmap.width, rawBitmap.height);
        if (crop.sw <= 0 || crop.sh <= 0) {
          throw new Error('Decoded image has empty dimensions.');
        }
        ctx.drawImage(rawBitmap, crop.sx, crop.sy, crop.sw, crop.sh, 0, 0, size, size);
        if (job.sourceType === 'track_artwork') {
          drawObsidianArtworkVignette(ctx, size);
        }
      } finally {
        // Release raw 12 MP RGBA allocation (~46.51 MB) immediately after drawing into square target
        rawBitmap.close();
        rawBitmap = null;
      }

      accentRgb = sampleAccentFromCanvas(ctx, size, getDefaultAccentForDeck(job.deckId));
    }

    // Encode compressed cache copy strictly as image/jpeg BEFORE transferToImageBitmap() clears canvas
    const jpegBuffer = await encodeCanvasToStrictJpegBuffer(canvas);

    // Safari WebKit guard: transferToImageBitmap() may return null on certain iOS builds
    if (typeof canvas.transferToImageBitmap === 'function') {
      finalBitmap = canvas.transferToImageBitmap();
    }
    if (!finalBitmap) {
      finalBitmap = await runtime.createImageBitmapFromCanvas(canvas);
    }

    return {
      ok: true,
      requestId: job.requestId,
      deckId: job.deckId,
      cacheId: job.cacheId,
      sourceType: job.sourceType,
      presetId: job.presetId,
      bitmap: finalBitmap as unknown as ImageBitmap,
      jpegBuffer,
      byteLength: jpegBuffer.byteLength,
      resolution: size,
      accentRgb,
    };
  } catch (err) {
    if (rawBitmap) {
      try {
        rawBitmap.close();
      } catch {
        // ignore close error during recovery
      }
    }
    if (finalBitmap) {
      try {
        finalBitmap.close();
      } catch {
        // ignore close error during recovery
      }
    }
    throw err;
  } finally {
    // Always flush WebKit backing store before returning
    canvas.width = 0;
    canvas.height = 0;
  }
}

function createWorkerOffscreenRuntime(): SkinCanvasRuntime {
  return {
    acquireCanvas(size: number): SkinCanvasSurfaceLike {
      return new OffscreenCanvas(size, size) as unknown as SkinCanvasSurfaceLike;
    },
    async createImageBitmapFromBlob(
      blob: Blob,
      options?: SkinBitmapCreateOptions
    ): Promise<SkinImageBitmapLike> {
      if (options && options.imageOrientation) {
        return (await createImageBitmap(blob, {
          imageOrientation: options.imageOrientation,
        })) as unknown as SkinImageBitmapLike;
      }
      return (await createImageBitmap(blob)) as unknown as SkinImageBitmapLike;
    },
    async createImageBitmapFromCanvas(
      canvas: SkinCanvasSurfaceLike
    ): Promise<SkinImageBitmapLike> {
      return (await createImageBitmap(
        canvas as unknown as ImageBitmapSource
      )) as unknown as SkinImageBitmapLike;
    },
  };
}

interface SkinWorkerScopeLike {
  onmessage: ((ev: MessageEvent<SkinWorkerRequest>) => void) | null;
  postMessage(message: SkinWorkerResponse, transfer?: Transferable[]): void;
}

const isDedicatedWorkerEnv =
  typeof self !== 'undefined' &&
  typeof (self as { postMessage?: unknown }).postMessage === 'function' &&
  typeof (globalThis as { window?: unknown }).window === 'undefined' &&
  typeof (globalThis as { process?: unknown }).process === 'undefined';

if (isDedicatedWorkerEnv) {
  const scope = self as unknown as SkinWorkerScopeLike;
  const runtime = createWorkerOffscreenRuntime();

  scope.onmessage = (event: MessageEvent<SkinWorkerRequest>) => {
    const job = event.data;
    if (!job || typeof job.requestId !== 'number') return;

    void processSkinDecodeJob(job, runtime)
      .then((result) => {
        const transferList: Transferable[] = [
          result.bitmap as unknown as Transferable,
          result.jpegBuffer,
        ];
        scope.postMessage(result, transferList);
      })
      .catch((err: unknown) => {
        const message = err instanceof Error ? err.message : 'SkinWorker decode failed.';
        scope.postMessage({
          ok: false,
          requestId: job.requestId,
          deckId: job.deckId,
          cacheId: job.cacheId,
          message,
        });
      });
  };
}
