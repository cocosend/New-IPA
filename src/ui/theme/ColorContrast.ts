/**
 * ARTSS DJ CREATOR — WCAG 2.1 AA Color Contrast & 4-Bit Quantization Engine (Step 10 of 15)
 *
 * 100% pure zero-DOM mathematical engine for obsidian monochrome theme accents:
 *  - Exact W3C WCAG 2.1 relative luminance & contrast ratio math against `#0A0A0C`
 *  - Binary-search lightness clamping to guarantee strict `>= 4.5:1` contrast after 8-bit RGB rounding
 *  - Noble hardware saturation clamping `[0.45, 0.85]` (zero acid/neon dev themes)
 *  - Zero-allocation 4-bit RGBA histogram quantization (4096 Int32 buckets, max 40,000 pixels)
 *  - Automatic neutral fallback `#E4E4E8` (`15.60:1`) for achromatic/empty/transparent artwork
 */

import {
  ARCHITECTURE_LIMITS,
  type ArtworkSourceKind,
  type DeckId,
  type ExtractedThemeAccent,
} from '../../contracts';

/** Canonical matte obsidian dark background `#0A0A0C`. */
export const BASE_BG_RGB: readonly [number, number, number] = [10, 10, 12];

/** Canonical monochrome neutral fallback `#E4E4E8` (WCAG contrast 15.60:1 on `#0A0A0C`). */
export const FALLBACK_NEUTRAL_RGB: readonly [number, number, number] = [228, 228, 232];

/** Pure white reference for `onAccentHex` legibility selection. */
const WHITE_RGB: readonly [number, number, number] = [255, 255, 255];

/** Strict WCAG 2.1 AA minimum contrast threshold (`4.5:1`). */
export const MIN_CONTRAST_AA = ARCHITECTURE_LIMITS.WCAG_MIN_CONTRAST;

/** Binary-search target contrast (`4.6:1`) giving 0.1 headroom for 8-bit RGB rounding. */
export const TARGET_CLAMP_CONTRAST = 4.6;

/** Maximum long-edge dimension (px) for artwork accent sampling (`200 x 200 = 40,000` pixels). */
export const MAX_SAMPLE_EDGE = 200;

const MAX_SAMPLE_PIXELS = MAX_SAMPLE_EDGE * MAX_SAMPLE_EDGE;
const ACHROMATIC_SAT_THRESHOLD = 0.12;
const HARDWARE_SAT_MIN = 0.45;
const HARDWARE_SAT_MAX = 0.85;
const MIN_DARK_UI_LIGHTNESS = 0.52;
const MAX_DARK_UI_LIGHTNESS = 0.96;
const BINARY_SEARCH_STEPS = 24;
const QUANT_BUCKETS = 4096;

// Precomputed 8-bit sRGB -> linear luminance LUT (exact W3C WCAG 2.1 threshold 0.03928)
const SRGB_LINEAR_LUT = new Float64Array(256);
for (let i = 0; i < 256; i++) {
  const c = i / 255;
  SRGB_LINEAR_LUT[i] = c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
}

// Module-level reusable 4-bit quantization buckets (zero per-call heap allocations in hot loop)
const BUCKET_COUNT = new Int32Array(QUANT_BUCKETS);
const BUCKET_SUM_R = new Int32Array(QUANT_BUCKETS);
const BUCKET_SUM_G = new Int32Array(QUANT_BUCKETS);
const BUCKET_SUM_B = new Int32Array(QUANT_BUCKETS);

export interface StylePropertyTarget {
  readonly style: {
    setProperty(name: string, value: string): void;
  };
}

function clampChannel(v: number): number {
  if (!Number.isFinite(v)) return 0;
  if (v <= 0) return 0;
  if (v >= 255) return 255;
  return Math.round(v);
}

function clampUnit(v: number, min: number, max: number): number {
  if (!Number.isFinite(v)) return min;
  if (v < min) return min;
  if (v > max) return max;
  return v;
}

/**
 * Exact W3C WCAG 2.1 relative luminance for 8-bit sRGB `(r, g, b)`.
 */
export function relativeLuminance(r: number, g: number, b: number): number {
  const cr = clampChannel(r);
  const cg = clampChannel(g);
  const cb = clampChannel(b);
  const lr = SRGB_LINEAR_LUT[cr] ?? 0;
  const lg = SRGB_LINEAR_LUT[cg] ?? 0;
  const lb = SRGB_LINEAR_LUT[cb] ?? 0;
  return 0.2126 * lr + 0.7152 * lg + 0.0722 * lb;
}

/**
 * Exact W3C WCAG 2.1 contrast ratio between two sRGB triples (`1.0` to `21.0`).
 */
export function contrastRatio(
  rgb1: readonly [number, number, number],
  rgb2: readonly [number, number, number]
): number {
  const l1 = relativeLuminance(rgb1[0], rgb1[1], rgb1[2]);
  const l2 = relativeLuminance(rgb2[0], rgb2[1], rgb2[2]);
  const lighter = Math.max(l1, l2);
  const darker = Math.min(l1, l2);
  return (lighter + 0.05) / (darker + 0.05);
}

/**
 * Converts 8-bit RGB `[0..255]` to HSL `[h in 0..360, s in 0..1, l in 0..1]`.
 */
export function rgbToHsl(
  r: number,
  g: number,
  b: number
): readonly [number, number, number] {
  const rn = clampChannel(r) / 255;
  const gn = clampChannel(g) / 255;
  const bn = clampChannel(b) / 255;

  const max = Math.max(rn, gn, bn);
  const min = Math.min(rn, gn, bn);
  const l = (max + min) * 0.5;
  const delta = max - min;

  if (delta <= 1e-12) {
    return [0, 0, l];
  }

  const s = l > 0.5 ? delta / (2 - max - min) : delta / (max + min);
  let h = 0;
  if (max === rn) {
    h = ((gn - bn) / delta + (gn < bn ? 6 : 0)) * 60;
  } else if (max === gn) {
    h = ((bn - rn) / delta + 2) * 60;
  } else {
    h = ((rn - gn) / delta + 4) * 60;
  }

  if (h >= 360) h -= 360;
  if (h < 0) h += 360;
  return [h, clampUnit(s, 0, 1), clampUnit(l, 0, 1)];
}

/**
 * Converts HSL `[h in 0..360, s in 0..1, l in 0..1]` to rounded 8-bit RGB `[0..255]`.
 */
export function hslToRgb(
  h: number,
  s: number,
  l: number
): readonly [number, number, number] {
  const hue = Number.isFinite(h) ? ((h % 360) + 360) % 360 : 0;
  const sat = clampUnit(s, 0, 1);
  const lig = clampUnit(l, 0, 1);

  if (sat <= 1e-12) {
    const v = clampChannel(lig * 255);
    return [v, v, v];
  }

  const c = (1 - Math.abs(2 * lig - 1)) * sat;
  const x = c * (1 - Math.abs(((hue / 60) % 2) - 1));
  const m = lig - c * 0.5;

  let r1 = 0;
  let g1 = 0;
  let b1 = 0;

  if (hue < 60) {
    r1 = c;
    g1 = x;
  } else if (hue < 120) {
    r1 = x;
    g1 = c;
  } else if (hue < 180) {
    g1 = c;
    b1 = x;
  } else if (hue < 240) {
    g1 = x;
    b1 = c;
  } else if (hue < 300) {
    r1 = x;
    b1 = c;
  } else {
    r1 = c;
    b1 = x;
  }

  return [
    clampChannel((r1 + m) * 255),
    clampChannel((g1 + m) * 255),
    clampChannel((b1 + m) * 255),
  ];
}

/**
 * Formats 8-bit RGB as uppercase `#RRGGBB`.
 */
export function rgbToHex(r: number, g: number, b: number): string {
  const toPair = (v: number): string => clampChannel(v).toString(16).padStart(2, '0').toUpperCase();
  return `#${toPair(r)}${toPair(g)}${toPair(b)}`;
}

/**
 * Parses a `#RGB` or `#RRGGBB` hex string into an 8-bit RGB tuple, or `null` if invalid.
 */
export function hexToRgb(hex: string): readonly [number, number, number] | null {
  if (typeof hex !== 'string') return null;
  const trimmed = hex.trim();
  if (/^#[0-9a-fA-F]{6}$/.test(trimmed)) {
    const r = Number.parseInt(trimmed.slice(1, 3), 16);
    const g = Number.parseInt(trimmed.slice(3, 5), 16);
    const b = Number.parseInt(trimmed.slice(5, 7), 16);
    return [r, g, b];
  }
  if (/^#[0-9a-fA-F]{3}$/.test(trimmed)) {
    const c1 = trimmed.charAt(1);
    const c2 = trimmed.charAt(2);
    const c3 = trimmed.charAt(3);
    const r = Number.parseInt(`${c1}${c1}`, 16);
    const g = Number.parseInt(`${c2}${c2}`, 16);
    const b = Number.parseInt(`${c3}${c3}`, 16);
    return [r, g, b];
  }
  return null;
}

function buildAccentRecord(
  rgb: readonly [number, number, number],
  options: {
    readonly clampedForWCAG: boolean;
    readonly isNeutralFallback: boolean;
    readonly sourceKind?: ArtworkSourceKind;
  }
): ExtractedThemeAccent {
  const r = clampChannel(rgb[0]);
  const g = clampChannel(rgb[1]);
  const b = clampChannel(rgb[2]);
  const ratioOnBase = contrastRatio([r, g, b], BASE_BG_RGB);
  const ratioOnWhite = contrastRatio([r, g, b], WHITE_RGB);
  const onAccentHex: '#0A0A0C' | '#FFFFFF' = ratioOnBase >= ratioOnWhite ? '#0A0A0C' : '#FFFFFF';

  return {
    hex: rgbToHex(r, g, b),
    rgb: { r, g, b },
    contrastRatio: ratioOnBase,
    clampedForWCAG: options.clampedForWCAG,
    isNeutralFallback: options.isNeutralFallback,
    onAccentHex,
    dimRgba: `rgba(${r}, ${g}, ${b}, 0.22)`,
    glowRgba: `rgba(${r}, ${g}, ${b}, 0.35)`,
    ...(options.sourceKind !== undefined ? { sourceKind: options.sourceKind } : {}),
  };
}

/**
 * Returns the canonical neutral monochrome accent `#E4E4E8` (`15.60:1` on `#0A0A0C`).
 */
export function createNeutralFallbackAccent(
  sourceKind: ArtworkSourceKind = 'creator_print'
): ExtractedThemeAccent {
  return buildAccentRecord(FALLBACK_NEUTRAL_RGB, {
    clampedForWCAG: false,
    isNeutralFallback: true,
    sourceKind,
  });
}

/**
 * Clamps any candidate RGB color to guarantee strict WCAG 2.1 AA legibility (`>= 4.5:1`)
 * on `#0A0A0C` while preserving its hue and restraining saturation to hardware-grade `[0.45, 0.85]`.
 *
 * Achromatic/monochrome inputs (`saturation < 0.12`) cleanly fall back to `#E4E4E8`.
 */
export function clampAccentForDarkBase(
  rgb: readonly [number, number, number],
  sourceKind?: ArtworkSourceKind
): ExtractedThemeAccent {
  const r = clampChannel(rgb[0]);
  const g = clampChannel(rgb[1]);
  const b = clampChannel(rgb[2]);

  const [h, sRaw, lRaw] = rgbToHsl(r, g, b);
  if (sRaw < ACHROMATIC_SAT_THRESHOLD) {
    return createNeutralFallbackAccent(sourceKind ?? 'creator_print');
  }

  const s = clampUnit(sRaw, HARDWARE_SAT_MIN, HARDWARE_SAT_MAX);
  const rawContrast = contrastRatio([r, g, b], BASE_BG_RGB);
  const initialCandidate = hslToRgb(h, s, lRaw);
  const initialCandidateContrast = contrastRatio(initialCandidate, BASE_BG_RGB);

  const needsLightnessClamp =
    rawContrast < MIN_CONTRAST_AA ||
    initialCandidateContrast < MIN_CONTRAST_AA ||
    lRaw < MIN_DARK_UI_LIGHTNESS;

  let finalRgb: readonly [number, number, number];
  let clampedForWCAG = false;

  if (needsLightnessClamp) {
    clampedForWCAG = true;
    const lowStart = Math.max(MIN_DARK_UI_LIGHTNESS, Math.min(lRaw, MAX_DARK_UI_LIGHTNESS));
    const atLow = hslToRgb(h, s, lowStart);
    if (contrastRatio(atLow, BASE_BG_RGB) >= TARGET_CLAMP_CONTRAST) {
      finalRgb = atLow;
    } else {
      let lo = lowStart;
      let hi = MAX_DARK_UI_LIGHTNESS;
      for (let i = 0; i < BINARY_SEARCH_STEPS; i++) {
        const mid = (lo + hi) * 0.5;
        const candidate = hslToRgb(h, s, mid);
        if (contrastRatio(candidate, BASE_BG_RGB) >= TARGET_CLAMP_CONTRAST) {
          hi = mid;
        } else {
          lo = mid;
        }
      }
      finalRgb = hslToRgb(h, s, hi);

      // Post-rounding guarantee: strictly >= 4.5:1 even under worst-case 8-bit truncation
      let guardL = hi;
      while (contrastRatio(finalRgb, BASE_BG_RGB) < MIN_CONTRAST_AA && guardL < 0.99) {
        guardL = Math.min(0.99, guardL + 0.005);
        finalRgb = hslToRgb(h, s, guardL);
      }
    }
  } else {
    finalRgb = initialCandidate;
  }

  return buildAccentRecord(finalRgb, {
    clampedForWCAG,
    isNeutralFallback: false,
    sourceKind,
  });
}

/**
 * Extracts a WCAG-safe dominant theme accent from a raw RGBA pixel buffer.
 *
 * - Enforces <= 40,000 sampled pixels via deterministic stride
 * - Skips transparent pixels (`alpha < 128`), near-black (`luma < 0.04`), and near-white (`luma > 0.94`)
 * - Uses 4-bit per-channel histogram quantization (`4096` Int32 buckets, 0 object allocations in hot loop)
 * - Ranks clusters by `count * (0.35 + 0.65 * sat^1.5)` to favor genuine artwork accents over gray background noise
 * - Falls back to `#E4E4E8` (`15.60:1`) on empty/transparent/monochrome buffers
 */
export function extractAccentFromRgbaBuffer(
  rgba: Uint8ClampedArray | Uint8Array,
  width: number,
  height: number,
  sourceKind: ArtworkSourceKind = 'user_photo'
): ExtractedThemeAccent {
  if (!rgba || rgba.length < 4 || !Number.isFinite(width) || !Number.isFinite(height)) {
    return createNeutralFallbackAccent(sourceKind);
  }
  const safeW = Math.floor(width);
  const safeH = Math.floor(height);
  if (safeW <= 0 || safeH <= 0) {
    return createNeutralFallbackAccent(sourceKind);
  }

  const totalPixels = Math.min(Math.floor(rgba.length / 4), safeW * safeH);
  if (totalPixels <= 0) {
    return createNeutralFallbackAccent(sourceKind);
  }

  const stride = totalPixels > MAX_SAMPLE_PIXELS ? Math.ceil(totalPixels / MAX_SAMPLE_PIXELS) : 1;

  BUCKET_COUNT.fill(0);
  BUCKET_SUM_R.fill(0);
  BUCKET_SUM_G.fill(0);
  BUCKET_SUM_B.fill(0);

  let validPixels = 0;

  for (let p = 0; p < totalPixels; p += stride) {
    const off = p * 4;
    const a = rgba[off + 3] ?? 0;
    if (a < 128) continue;

    const r = rgba[off] ?? 0;
    const g = rgba[off + 1] ?? 0;
    const b = rgba[off + 2] ?? 0;

    // Perceptual sRGB luma [0..1] preserves rich dark hues (e.g. Dark Indigo / Crimson)
    // while cleanly discarding true near-black (< 0.04) and near-white (> 0.94).
    const luma = (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;
    if (luma < 0.04 || luma > 0.94) continue;

    const key = ((r >> 4) << 8) | ((g >> 4) << 4) | (b >> 4);
    BUCKET_COUNT[key] = (BUCKET_COUNT[key] ?? 0) + 1;
    BUCKET_SUM_R[key] = (BUCKET_SUM_R[key] ?? 0) + r;
    BUCKET_SUM_G[key] = (BUCKET_SUM_G[key] ?? 0) + g;
    BUCKET_SUM_B[key] = (BUCKET_SUM_B[key] ?? 0) + b;
    validPixels += 1;
  }

  if (validPixels === 0) {
    return createNeutralFallbackAccent(sourceKind);
  }

  let bestScore = -1;
  let bestR = FALLBACK_NEUTRAL_RGB[0];
  let bestG = FALLBACK_NEUTRAL_RGB[1];
  let bestB = FALLBACK_NEUTRAL_RGB[2];

  for (let k = 0; k < QUANT_BUCKETS; k++) {
    const cnt = BUCKET_COUNT[k] ?? 0;
    if (cnt === 0) continue;

    const avgR = Math.round((BUCKET_SUM_R[k] ?? 0) / cnt);
    const avgG = Math.round((BUCKET_SUM_G[k] ?? 0) / cnt);
    const avgB = Math.round((BUCKET_SUM_B[k] ?? 0) / cnt);

    const [, sat] = rgbToHsl(avgR, avgG, avgB);
    const score = cnt * (0.35 + 0.65 * Math.pow(sat, 1.5));

    if (score > bestScore) {
      bestScore = score;
      bestR = avgR;
      bestG = avgG;
      bestB = avgB;
    }
  }

  if (bestScore <= 0) {
    return createNeutralFallbackAccent(sourceKind);
  }

  return clampAccentForDarkBase([bestR, bestG, bestB], sourceKind);
}

/**
 * Generates CSS custom properties for the requested deck (`A` or `B`).
 */
export function getDeckAccentCssVars(
  deckId: DeckId,
  accent: ExtractedThemeAccent
): Record<string, string> {
  const prefix = deckId === 'A' ? '--deck-a' : '--deck-b';
  return {
    [`${prefix}-accent`]: accent.hex,
    [`${prefix}-accent-dim`]: accent.dimRgba,
    [`${prefix}-accent-glow`]: accent.glowRgba,
    [`${prefix}-on-accent`]: accent.onAccentHex,
  };
}

/**
 * Applies a deck's WCAG-validated accent CSS variables onto a target DOM/style element.
 */
export function applyDeckAccentToElement(
  el: StylePropertyTarget,
  deckId: DeckId,
  accent: ExtractedThemeAccent
): void {
  const vars = getDeckAccentCssVars(deckId, accent);
  const keys = Object.keys(vars);
  for (let i = 0; i < keys.length; i++) {
    const key = keys[i];
    if (!key) continue;
    const value = vars[key];
    if (value !== undefined) {
      el.style.setProperty(key, value);
    }
  }
}
