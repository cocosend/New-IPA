/**
 * ARTSS DJ CREATOR — Jog Skin Pure Math, Palette & Binary Artwork Parser (Step 13)
 *
 * Strictly 0 DOM / 0 Web Audio / 0 Canvas dependencies.
 * - Center-square aspect-fill crop math for arbitrary aspect ratios (incl. 12 MP 4032x3024).
 * - PerformanceGuard tier resolution mapping (ultra 512 / balanced 384 / eco 0).
 * - Restrained Obsidian Hardware Minimalism accent extraction (no loud neon).
 * - Zero-full-file binary artwork parser for ID3v2 (APIC v2.3/v2.4), MP4 (covr), and FLAC (PICTURE).
 */

import type { PerformanceTier } from '../../core/PerformanceGuard';
import type {
  EmbeddedArtworkResult,
  JogSkinAccentRgb,
  JogSkinCropRect,
  JogSkinDeckId,
  JogSkinPresetId,
  JogSkinResolution,
} from './jogSkinTypes';

/** Strictly cap header slice reads at 2 MB so 40-75 MB audio files are never loaded into RAM. */
export const MAX_ARTWORK_SCAN_BYTES = 2 * 1024 * 1024;

/** Strictly JPEG encoding (WebKit Bug 226950 WONTFIX avoids non-JPEG fallback bloat). */
export const SKIN_JPEG_MIME = 'image/jpeg';
export const SKIN_JPEG_QUALITY = 0.85;

/** Hard cap on concurrent active jog skin ImageBitmaps (max 1 per deck). */
export const MAX_ACTIVE_SKIN_BITMAPS = 2;

/** Critical AutoMix window half-width around MIX_IN / BASS_SWAP / EXITING. */
export const AUTOMIX_DEFER_WINDOW_SEC = 2.0;

/** Obsidian studio background fill under skin textures. */
export const SKIN_BG_HEX = '#0b0d10';

/** Drop-in author print image paths inside public/skins/ (copied to dist/skins/). */
export const CREATOR_PRINT_ASSET_URL_A = 'skins/creator-jog-a.jpg';
export const CREATOR_PRINT_ASSET_URL_B = 'skins/creator-jog-b.jpg';
export const CREATOR_PRINT_ASSET_URL = 'skins/creator-jog-print.jpg';

export const SKIN_PRESET_IDS: readonly JogSkinPresetId[] = [
  'CREATOR_PRINT',
  'BRUSHED_GUNMETAL',
  'OBSIDIAN_VINYL',
  'CARBON_MATTE',
];

export const SKIN_PRESET_LABELS: Record<JogSkinPresetId, string> = {
  CREATOR_PRINT: 'CREATOR',
  BRUSHED_GUNMETAL: 'GUNMETAL',
  OBSIDIAN_VINYL: 'VINYL',
  CARBON_MATTE: 'CARBON',
};

export const DEFAULT_ACCENT_RGB_A: JogSkinAccentRgb = { r: 78, g: 168, b: 184 };
export const DEFAULT_ACCENT_RGB_B: JogSkinAccentRgb = { r: 186, g: 122, b: 78 };

/** Dual Silk Author Print accents: Deck A = Crimson Silk, Deck B = Purple Silk. */
export const CREATOR_PRINT_ACCENT_RGB_A: JogSkinAccentRgb = { r: 216, g: 61, b: 84 };
export const CREATOR_PRINT_ACCENT_RGB_B: JogSkinAccentRgb = { r: 184, g: 38, b: 189 };

export const PRESET_ACCENT_RGB: Record<JogSkinPresetId, JogSkinAccentRgb> = {
  CREATOR_PRINT: CREATOR_PRINT_ACCENT_RGB_A,
  BRUSHED_GUNMETAL: { r: 132, g: 146, b: 162 },
  OBSIDIAN_VINYL: { r: 108, g: 136, b: 152 },
  CARBON_MATTE: { r: 120, g: 130, b: 144 },
};

export type JogGallerySkinCategory = 'VINYL' | 'MINIDISC';

export interface JogGallerySkinSpec {
  readonly id: string;
  readonly label: string;
  readonly category: JogGallerySkinCategory;
  readonly assetUrl: string;
  readonly accentRgb: JogSkinAccentRgb;
}

export const JOG_GALLERY_SKINS: readonly JogGallerySkinSpec[] = [
  { id: 'gallery-01', label: '01 Sunrise', category: 'VINYL', assetUrl: 'skins/gallery/skin-01.jpg', accentRgb: { r: 235, g: 128, b: 64 } },
  { id: 'gallery-02', label: '02 Golden Horizon', category: 'VINYL', assetUrl: 'skins/gallery/skin-02.jpg', accentRgb: { r: 218, g: 166, b: 78 } },
  { id: 'gallery-03', label: '03 Cosmic Cat', category: 'VINYL', assetUrl: 'skins/gallery/skin-03.jpg', accentRgb: { r: 142, g: 124, b: 224 } },
  { id: 'gallery-04', label: '04 Industrial Perc', category: 'VINYL', assetUrl: 'skins/gallery/skin-04.jpg', accentRgb: { r: 154, g: 164, b: 178 } },
  { id: 'gallery-05', label: '05 Glitch Matrix', category: 'VINYL', assetUrl: 'skins/gallery/skin-05.jpg', accentRgb: { r: 72, g: 214, b: 196 } },
  { id: 'gallery-06', label: '06 Liquid Marble', category: 'VINYL', assetUrl: 'skins/gallery/skin-06.jpg', accentRgb: { r: 168, g: 142, b: 186 } },
  { id: 'gallery-07', label: '07 Nebula Fluid', category: 'VINYL', assetUrl: 'skins/gallery/skin-07.jpg', accentRgb: { r: 104, g: 148, b: 228 } },
  { id: 'gallery-08', label: '08 Resonance Jade', category: 'VINYL', assetUrl: 'skins/gallery/skin-08.jpg', accentRgb: { r: 78, g: 184, b: 152 } },
  { id: 'gallery-09', label: '09 Sunset Beach', category: 'VINYL', assetUrl: 'skins/gallery/skin-09.jpg', accentRgb: { r: 224, g: 112, b: 92 } },
  { id: 'gallery-10', label: '10 MD Ruby Red', category: 'MINIDISC', assetUrl: 'skins/gallery/skin-10.jpg', accentRgb: { r: 218, g: 58, b: 76 } },
  { id: 'gallery-11', label: '11 MD Solar Orange', category: 'MINIDISC', assetUrl: 'skins/gallery/skin-11.jpg', accentRgb: { r: 232, g: 118, b: 48 } },
  { id: 'gallery-12', label: '12 MD Lime Matrix', category: 'MINIDISC', assetUrl: 'skins/gallery/skin-12.jpg', accentRgb: { r: 132, g: 204, b: 72 } },
  { id: 'gallery-13', label: '13 MD Gold Pro', category: 'MINIDISC', assetUrl: 'skins/gallery/skin-13.jpg', accentRgb: { r: 212, g: 172, b: 68 } },
  { id: 'gallery-14', label: '14 MD Blue Laser', category: 'MINIDISC', assetUrl: 'skins/gallery/skin-14.jpg', accentRgb: { r: 64, g: 158, b: 234 } },
  { id: 'gallery-15', label: '15 MD Violet Deck', category: 'MINIDISC', assetUrl: 'skins/gallery/skin-15.jpg', accentRgb: { r: 156, g: 98, b: 226 } },
  { id: 'gallery-16', label: '16 MD Rainbow Prism', category: 'MINIDISC', assetUrl: 'skins/gallery/skin-16.jpg', accentRgb: { r: 112, g: 196, b: 214 } },
  { id: 'gallery-17', label: '17 MD Magenta', category: 'MINIDISC', assetUrl: 'skins/gallery/skin-17.jpg', accentRgb: { r: 224, g: 76, b: 168 } },
  { id: 'gallery-18', label: '18 MD Copper Prism', category: 'MINIDISC', assetUrl: 'skins/gallery/skin-18.jpg', accentRgb: { r: 198, g: 124, b: 84 } },
  { id: 'gallery-19', label: '19 MD Ultra Violet', category: 'MINIDISC', assetUrl: 'skins/gallery/skin-19.jpg', accentRgb: { r: 134, g: 82, b: 220 } },
  { id: 'gallery-20', label: '20 MD Rose Quartz', category: 'MINIDISC', assetUrl: 'skins/gallery/skin-20.jpg', accentRgb: { r: 216, g: 118, b: 148 } },
  { id: 'gallery-21', label: '21 MD Champagne', category: 'MINIDISC', assetUrl: 'skins/gallery/skin-21.jpg', accentRgb: { r: 204, g: 178, b: 124 } },
  { id: 'gallery-22', label: '22 MD Amber Matrix', category: 'MINIDISC', assetUrl: 'skins/gallery/skin-22.jpg', accentRgb: { r: 224, g: 146, b: 56 } },
  { id: 'gallery-23', label: '23 MD Silver Chrome', category: 'MINIDISC', assetUrl: 'skins/gallery/skin-23.jpg', accentRgb: { r: 168, g: 178, b: 192 } },
  { id: 'gallery-24', label: '24 MD Emerald', category: 'MINIDISC', assetUrl: 'skins/gallery/skin-24.jpg', accentRgb: { r: 58, g: 188, b: 136 } },
  { id: 'gallery-25', label: '25 MD Indigo Wave', category: 'MINIDISC', assetUrl: 'skins/gallery/skin-25.jpg', accentRgb: { r: 88, g: 116, b: 224 } },
  { id: 'gallery-26', label: '26 MD Burgundy', category: 'MINIDISC', assetUrl: 'skins/gallery/skin-26.jpg', accentRgb: { r: 176, g: 64, b: 88 } },
  { id: 'gallery-27', label: '27 Chrome Spiral', category: 'VINYL', assetUrl: 'skins/gallery/skin-27.jpg', accentRgb: { r: 214, g: 220, b: 228 } },
  { id: 'gallery-28', label: '28 Crosshair Prism', category: 'VINYL', assetUrl: 'skins/gallery/skin-28.jpg', accentRgb: { r: 138, g: 158, b: 232 } },
];

export function getGallerySkinById(id: string): JogGallerySkinSpec | undefined {
  return JOG_GALLERY_SKINS.find((s) => s.id === id);
}

const clampNum = (v: number, min: number, max: number): number =>
  !Number.isFinite(v) ? min : v < min ? min : v > max ? max : v;

export function getDefaultAccentForDeck(deckId: JogSkinDeckId): JogSkinAccentRgb {
  return deckId === 'A' ? DEFAULT_ACCENT_RGB_A : DEFAULT_ACCENT_RGB_B;
}

export function getCreatorPrintCandidateUrls(deckId: JogSkinDeckId): readonly [string, string] {
  return deckId === 'A'
    ? [CREATOR_PRINT_ASSET_URL_A, CREATOR_PRINT_ASSET_URL]
    : [CREATOR_PRINT_ASSET_URL_B, CREATOR_PRINT_ASSET_URL];
}

export function getPresetAccentRgb(
  presetId: JogSkinPresetId,
  deckId: JogSkinDeckId
): JogSkinAccentRgb {
  if (presetId === 'CREATOR_PRINT') {
    return deckId === 'A' ? CREATOR_PRINT_ACCENT_RGB_A : CREATOR_PRINT_ACCENT_RGB_B;
  }
  return PRESET_ACCENT_RGB[presetId];
}

/**
 * Pure tier -> texture resolution mapping:
 * - ultra: 512x512 (2.00 MB dual RGBA)
 * - balanced: 384x384 (1.125 MB dual RGBA)
 * - eco: 0 (pure vector minimal ring, zero raster VRAM)
 */
export function getSkinResolutionForTier(tier: PerformanceTier): JogSkinResolution {
  if (tier === 'ultra') return 512;
  if (tier === 'balanced') return 384;
  return 0;
}

/**
 * Computes exact centered square crop for aspect-fill rendering without distortion.
 */
export function computeCenterSquareCrop(srcW: number, srcH: number): JogSkinCropRect {
  const safeW = Number.isFinite(srcW) && srcW > 0 ? Math.floor(srcW) : 0;
  const safeH = Number.isFinite(srcH) && srcH > 0 ? Math.floor(srcH) : 0;
  if (safeW === 0 || safeH === 0) {
    return { sx: 0, sy: 0, sw: 0, sh: 0 };
  }
  const side = safeW < safeH ? safeW : safeH;
  const sx = Math.floor((safeW - side) * 0.5);
  const sy = Math.floor((safeH - side) * 0.5);
  return { sx, sy, sw: side, sh: side };
}

/**
 * Estimates RGBA GPU texture memory footprint in MB for active bitmaps.
 */
export function estimateSkinVramMb(activeBitmaps: number, resolution: number): number {
  const count = Number.isFinite(activeBitmaps) && activeBitmaps > 0 ? Math.floor(activeBitmaps) : 0;
  const side = Number.isFinite(resolution) && resolution > 0 ? Math.floor(resolution) : 0;
  if (count === 0 || side === 0) return 0;
  const bytes = count * side * side * 4;
  return Number((bytes / (1024 * 1024)).toFixed(3));
}

function rgbToHsl(r255: number, g255: number, b255: number): [number, number, number] {
  const r = clampNum(r255 / 255, 0, 1);
  const g = clampNum(g255 / 255, 0, 1);
  const b = clampNum(b255 / 255, 0, 1);
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const l = (max + min) * 0.5;
  if (max === min) return [0, 0, l];
  const d = max - min;
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  let h = 0;
  if (max === r) {
    h = (g - b) / d + (g < b ? 6 : 0);
  } else if (max === g) {
    h = (b - r) / d + 2;
  } else {
    h = (r - g) / d + 4;
  }
  return [h / 6, s, l];
}

function hueToRgb(p: number, q: number, tRaw: number): number {
  let t = tRaw;
  if (t < 0) t += 1;
  if (t > 1) t -= 1;
  if (t < 1 / 6) return p + (q - p) * 6 * t;
  if (t < 1 / 2) return q;
  if (t < 2 / 3) return p + (q - p) * (2 / 3 - t) * 6;
  return p;
}

function hslToRgb(h: number, s: number, l: number): JogSkinAccentRgb {
  if (s <= 0.001) {
    const v = Math.round(clampNum(l, 0, 1) * 255);
    return { r: v, g: v, b: v };
  }
  const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
  const p = 2 * l - q;
  return {
    r: Math.round(clampNum(hueToRgb(p, q, h + 1 / 3), 0, 1) * 255),
    g: Math.round(clampNum(hueToRgb(p, q, h), 0, 1) * 255),
    b: Math.round(clampNum(hueToRgb(p, q, h - 1 / 3), 0, 1) * 255),
  };
}

/**
 * Clamps any extracted color into the Obsidian Hardware Minimalism range:
 * restrained saturation [0.16..0.52] and legible mid-luminance [0.40..0.60].
 * Prevents garish neon washes or invisible dark accents.
 */
export function clampAccentToObsidian(
  r: number,
  g: number,
  b: number,
  fallback: JogSkinAccentRgb = DEFAULT_ACCENT_RGB_A
): JogSkinAccentRgb {
  if (!Number.isFinite(r) || !Number.isFinite(g) || !Number.isFinite(b)) {
    return fallback;
  }
  const [h, s, l] = rgbToHsl(r, g, b);
  const clampedS = s < 0.06 ? 0.14 : clampNum(s, 0.16, 0.52);
  const clampedL = clampNum(l, 0.40, 0.60);
  return hslToRgb(h, clampedS, clampedL);
}

/**
 * Extracts a restrained dominant accent RGB from an RGBA pixel buffer.
 * Zero per-pixel heap allocations; handles arbitrary dimensions safely.
 */
export function extractRestrainedAccentRgb(
  rgba: Uint8ClampedArray | Uint8Array,
  width: number,
  height: number,
  fallback: JogSkinAccentRgb = DEFAULT_ACCENT_RGB_A
): JogSkinAccentRgb {
  const w = Math.floor(width);
  const h = Math.floor(height);
  if (w <= 0 || h <= 0 || rgba.length < w * h * 4) {
    return fallback;
  }

  const totalPixels = w * h;
  const stride = Math.max(1, Math.floor(totalPixels / 512));

  let sumR = 0;
  let sumG = 0;
  let sumB = 0;
  let sumW = 0;
  let fallbackR = 0;
  let fallbackG = 0;
  let fallbackB = 0;
  let fallbackW = 0;

  for (let p = 0; p < totalPixels; p += stride) {
    const idx = p * 4;
    const a = rgba[idx + 3];
    if (a < 128) continue;
    const r = rgba[idx];
    const g = rgba[idx + 1];
    const b = rgba[idx + 2];

    const max = r > g ? (r > b ? r : b) : g > b ? g : b;
    const min = r < g ? (r < b ? r : b) : g < b ? g : b;
    const lum = (max + min) * 0.5;
    const sat = max === min ? 0 : (max - min) / (lum > 127 ? 510 - max - min : max + min || 1);

    // Keep track of general midtone average in case image is monochrome
    if (lum > 28 && lum < 236) {
      fallbackR += r;
      fallbackG += g;
      fallbackB += b;
      fallbackW += 1;
    }

    // Prefer non-extreme chromatic tones for restrained accent extraction
    if (lum >= 36 && lum <= 228 && sat >= 0.14) {
      const weight = 0.5 + sat * 1.5;
      sumR += r * weight;
      sumG += g * weight;
      sumB += b * weight;
      sumW += weight;
    }
  }

  if (sumW > 0.001) {
    return clampAccentToObsidian(sumR / sumW, sumG / sumW, sumB / sumW, fallback);
  }
  if (fallbackW > 0) {
    return clampAccentToObsidian(
      fallbackR / fallbackW,
      fallbackG / fallbackW,
      fallbackB / fallbackW,
      fallback
    );
  }
  return fallback;
}

/**
 * Returns true when AutoMix is inside the critical transition window (±2.0 s of
 * MIX_IN / BASS_SWAP / EXITING), where new SkinWorker decodes must be deferred.
 */
export function isAutoMixCriticalWindow(fsmState: string, secToCriticalEvent?: number): boolean {
  if (fsmState === 'MIX_IN' || fsmState === 'BASS_SWAP' || fsmState === 'EXITING') {
    return true;
  }
  if (typeof secToCriticalEvent === 'number' && Number.isFinite(secToCriticalEvent)) {
    return Math.abs(secToCriticalEvent) <= AUTOMIX_DEFER_WINDOW_SEC;
  }
  return false;
}

// ---------------------------------------------------------------------------
// Bounded Binary Embedded Artwork Extraction (ID3v2 APIC / MP4 covr / FLAC)
// ---------------------------------------------------------------------------

function readU32BE(buf: Uint8Array, off: number): number {
  if (off < 0 || off + 4 > buf.byteLength) return 0;
  return (
    ((buf[off] << 24) >>> 0) +
    (buf[off + 1] << 16) +
    (buf[off + 2] << 8) +
    buf[off + 3]
  ) >>> 0;
}

function readU24BE(buf: Uint8Array, off: number): number {
  if (off < 0 || off + 3 > buf.byteLength) return 0;
  return (buf[off] << 16) | (buf[off + 1] << 8) | buf[off + 2];
}

function readSynchsafe32(buf: Uint8Array, off: number): number {
  if (off < 0 || off + 4 > buf.byteLength) return 0;
  return (
    ((buf[off] & 0x7f) << 21) |
    ((buf[off + 1] & 0x7f) << 14) |
    ((buf[off + 2] & 0x7f) << 7) |
    (buf[off + 3] & 0x7f)
  ) >>> 0;
}

function readAscii(buf: Uint8Array, start: number, end: number): string {
  const safeStart = Math.max(0, start);
  const safeEnd = Math.min(buf.byteLength, end);
  let out = '';
  for (let i = safeStart; i < safeEnd; i++) {
    out += String.fromCharCode(buf[i]);
  }
  return out;
}

function findNullTerminator(buf: Uint8Array, start: number, end: number, isWide: boolean): number {
  if (isWide) {
    for (let i = start; i + 1 < end; i += 2) {
      if (buf[i] === 0 && buf[i + 1] === 0) return i + 2;
    }
    return -1;
  }
  for (let i = start; i < end; i++) {
    if (buf[i] === 0) return i + 1;
  }
  return -1;
}

export function detectImageMime(bytes: Uint8Array, declaredMime = ''): string {
  if (bytes.byteLength >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return SKIN_JPEG_MIME;
  }
  if (
    bytes.byteLength >= 8 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47 &&
    bytes[4] === 0x0d &&
    bytes[5] === 0x0a &&
    bytes[6] === 0x1a &&
    bytes[7] === 0x0a
  ) {
    return 'image/png';
  }
  if (bytes.byteLength >= 3 && bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46) {
    return 'image/gif';
  }
  const clean = declaredMime.trim().toLowerCase();
  if (clean === 'image/png' || clean === 'image/jpeg' || clean === 'image/gif') {
    return clean;
  }
  if (clean === 'image/jpg') {
    return SKIN_JPEG_MIME;
  }
  return SKIN_JPEG_MIME;
}

function parseId3v2Apic(data: Uint8Array): EmbeddedArtworkResult | null {
  if (data.byteLength < 10) return null;
  // "ID3" magic
  if (data[0] !== 0x49 || data[1] !== 0x44 || data[2] !== 0x33) return null;
  const versionMajor = data[3];
  if (versionMajor !== 3 && versionMajor !== 4) return null;

  const flags = data[5];
  const tagBodySize = readSynchsafe32(data, 6);
  const tagEnd = Math.min(data.byteLength, 10 + tagBodySize);
  let pos = 10;

  // Skip optional extended header
  if ((flags & 0x40) !== 0) {
    if (pos + 4 > tagEnd) return null;
    const extSize =
      versionMajor === 4 ? readSynchsafe32(data, pos) : readU32BE(data, pos) + 4;
    pos += extSize;
  }

  let fallbackResult: EmbeddedArtworkResult | null = null;

  while (pos + 10 <= tagEnd) {
    const id0 = data[pos];
    if (id0 === 0) break; // padding
    const frameId = readAscii(data, pos, pos + 4);
    const frameSize =
      versionMajor === 4 ? readSynchsafe32(data, pos + 4) : readU32BE(data, pos + 4);
    const frameFlagsLow = data[pos + 9];
    const frameStart = pos + 10;
    const frameEnd = Math.min(tagEnd, frameStart + frameSize);
    if (frameSize === 0 || frameStart >= tagEnd) break;

    if (frameId === 'APIC' && frameEnd > frameStart + 4) {
      let apicPos = frameStart;
      // v2.4 Data Length Indicator flag
      if (versionMajor === 4 && (frameFlagsLow & 0x01) !== 0) {
        apicPos += 4;
      }
      if (apicPos < frameEnd) {
        const encoding = data[apicPos++];
        const mimeEndAfterNull = findNullTerminator(data, apicPos, frameEnd, false);
        if (mimeEndAfterNull > apicPos && mimeEndAfterNull <= frameEnd) {
          const declaredMime = readAscii(data, apicPos, mimeEndAfterNull - 1);
          apicPos = mimeEndAfterNull;
          if (apicPos < frameEnd) {
            const picType = data[apicPos++];
            const isWideDesc = encoding === 1 || encoding === 2;
            const descEnd = findNullTerminator(data, apicPos, frameEnd, isWideDesc);
            if (descEnd > 0 && descEnd <= frameEnd) {
              const imgBytes = data.slice(descEnd, frameEnd);
              if (imgBytes.byteLength >= 16) {
                const candidate: EmbeddedArtworkResult = {
                  bytes: imgBytes,
                  mime: detectImageMime(imgBytes, declaredMime),
                  format: 'id3v2',
                };
                // Prefer Front Cover (type 3)
                if (picType === 3) return candidate;
                if (!fallbackResult) fallbackResult = candidate;
              }
            }
          }
        }
      }
    }

    if (frameStart + frameSize > tagEnd) break;
    pos = frameStart + frameSize;
  }

  return fallbackResult;
}

function parseMp4BoxesForCovr(
  data: Uint8Array,
  start: number,
  end: number,
  depth: number
): EmbeddedArtworkResult | null {
  if (depth > 8) return null;
  let pos = start;
  while (pos + 8 <= end) {
    let boxSize = readU32BE(data, pos);
    const boxType = readAscii(data, pos + 4, pos + 8);
    let headerLen = 8;

    if (boxSize === 1) {
      if (pos + 16 > end) break;
      const hi = readU32BE(data, pos + 8);
      const lo = readU32BE(data, pos + 12);
      boxSize = hi * 0x100000000 + lo;
      headerLen = 16;
    } else if (boxSize === 0) {
      boxSize = end - pos;
    }

    if (boxSize < headerLen) break;
    const boxEnd = Math.min(end, pos + boxSize);
    const payloadStart = pos + headerLen;

    if (boxType === 'moov' || boxType === 'udta' || boxType === 'ilst') {
      const hit = parseMp4BoxesForCovr(data, payloadStart, boxEnd, depth + 1);
      if (hit) return hit;
    } else if (boxType === 'meta') {
      // FullBox header: 1 byte version + 3 bytes flags
      if (payloadStart + 4 <= boxEnd) {
        const hit = parseMp4BoxesForCovr(data, payloadStart + 4, boxEnd, depth + 1);
        if (hit) return hit;
      }
    } else if (boxType === 'covr') {
      let innerPos = payloadStart;
      while (innerPos + 16 <= boxEnd) {
        const innerSize = readU32BE(data, innerPos);
        const innerType = readAscii(data, innerPos + 4, innerPos + 8);
        if (innerSize < 16) break;
        const innerEnd = Math.min(boxEnd, innerPos + innerSize);
        if (innerType === 'data' && innerPos + 16 < innerEnd) {
          const typeIndicator = readU32BE(data, innerPos + 8);
          const rawBytes = data.slice(innerPos + 16, innerEnd);
          if (rawBytes.byteLength >= 16) {
            const declared =
              typeIndicator === 14 ? 'image/png' : typeIndicator === 13 ? SKIN_JPEG_MIME : '';
            return {
              bytes: rawBytes,
              mime: detectImageMime(rawBytes, declared),
              format: 'mp4',
            };
          }
        }
        innerPos += innerSize;
      }
    }

    if (pos + boxSize > end) break;
    pos += boxSize;
  }
  return null;
}

function parseMp4Covr(data: Uint8Array): EmbeddedArtworkResult | null {
  if (data.byteLength < 16) return null;
  const ftyp = readAscii(data, 4, 8);
  const hasMp4Top = ftyp === 'ftyp' || ftyp === 'moov' || ftyp === 'free' || ftyp === 'wide';
  if (!hasMp4Top) return null;
  return parseMp4BoxesForCovr(data, 0, data.byteLength, 0);
}

function parseFlacPicture(data: Uint8Array): EmbeddedArtworkResult | null {
  if (data.byteLength < 12) return null;
  // "fLaC" magic
  if (data[0] !== 0x66 || data[1] !== 0x4c || data[2] !== 0x61 || data[3] !== 0x43) {
    return null;
  }

  let pos = 4;
  let fallbackResult: EmbeddedArtworkResult | null = null;

  while (pos + 4 <= data.byteLength) {
    const header = data[pos];
    const isLast = (header & 0x80) !== 0;
    const blockType = header & 0x7f;
    const blockLength = readU24BE(data, pos + 1);
    const blockStart = pos + 4;
    const blockEnd = Math.min(data.byteLength, blockStart + blockLength);

    if (blockType === 6 && blockStart + 32 <= blockEnd) {
      let p = blockStart;
      const picType = readU32BE(data, p);
      p += 4;
      const mimeLen = readU32BE(data, p);
      p += 4;
      if (p + mimeLen + 4 <= blockEnd) {
        const declaredMime = readAscii(data, p, p + mimeLen);
        p += mimeLen;
        const descLen = readU32BE(data, p);
        p += 4;
        // Skip description + width/height/depth/indexedColors (16 bytes)
        p += descLen + 16;
        if (p + 4 <= blockEnd) {
          const dataLen = readU32BE(data, p);
          p += 4;
          const imgEnd = Math.min(blockEnd, p + dataLen);
          if (dataLen >= 16 && imgEnd <= blockEnd && imgEnd - p >= 16) {
            const imgBytes = data.slice(p, imgEnd);
            const candidate: EmbeddedArtworkResult = {
              bytes: imgBytes,
              mime: detectImageMime(imgBytes, declaredMime),
              format: 'flac',
            };
            if (picType === 3) return candidate;
            if (!fallbackResult) fallbackResult = candidate;
          }
        }
      }
    }

    if (isLast || blockStart + blockLength > data.byteLength) break;
    pos = blockStart + blockLength;
  }

  return fallbackResult;
}

/**
 * Extracts embedded cover artwork bytes from a bounded file header slice (<= 2 MB).
 * Supports ID3v2 (MP3/AIFF/WAV), MP4/M4A (`covr`), and FLAC (`METADATA_BLOCK_PICTURE`).
 * Never throws on truncated or corrupt input.
 */
export function extractEmbeddedArtworkBytes(headerBytes: Uint8Array): EmbeddedArtworkResult | null {
  if (!headerBytes || headerBytes.byteLength < 12) return null;
  const bounded =
    headerBytes.byteLength > MAX_ARTWORK_SCAN_BYTES
      ? headerBytes.subarray(0, MAX_ARTWORK_SCAN_BYTES)
      : headerBytes;

  return parseId3v2Apic(bounded) ?? parseFlacPicture(bounded) ?? parseMp4Covr(bounded);
}
