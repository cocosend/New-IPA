/**
 * ARTSS DJ CREATOR — Jog Artwork & Skin Pack Service (Step 10 of 15)
 *
 * Production iOS-safe media pipeline for custom vinyl jog covers & direct/subscriber skin packs:
 *  - Persists exclusively to Capacitor `Directory.Data` via `NativeFileStore` using relative paths
 *  - 0 IndexedDB, 0 Base64 binary reads, 0 direct `file://` image URLs (eliminates iOS tainted canvas)
 *  - Survives Xcode rebuilds & iOS container UUID rotations by resolving fresh URIs on load
 *  - Deterministic `.close()` on every temporary/source `ImageBitmap` in `finally` (0 GPU leaks)
 *  - Enforces strict WCAG 2.1 AA (`>= 4.5:1`) accent clamping for both user photos and skin packs
 *  - Graceful fallback to `CREATOR_PRINT` (`bitmap: null`) + neutral `#E4E4E8` on missing/corrupt assets
 */

import {
  asRelativeMediaPath,
  type CanvasArtworkLike,
  type DeckId,
  type ExtractedThemeAccent,
  type JogSkinPackManifest,
  type JogSkinPackSkin,
  type JogSkinPackTier,
  type RelativeMediaPath,
  type StoredArtworkRecord,
} from '../contracts';
import type { NativeFileStore } from '../storage/NativeFileStore';
import {
  MAX_SAMPLE_EDGE,
  clampAccentForDarkBase,
  createNeutralFallbackAccent,
  extractAccentFromRgbaBuffer,
  hexToRgb,
} from '../ui/theme/ColorContrast';

/** Canonical default accent for built-in monochrome `CREATOR_PRINT` jog emblem (`#E4E4E8`, 15.60:1). */
export const CREATOR_PRINT_DEFAULT_ACCENT: ExtractedThemeAccent =
  createNeutralFallbackAccent('creator_print');

/** Normalized square platter artwork dimension (512 x 512 px = 1 MiB RGBA VRAM). */
export const JOG_ARTWORK_TARGET_EDGE = 512;

/** Maximum accepted raw image upload size (25 MiB). */
export const MAX_INPUT_ARTWORK_BYTES = 25 * 1024 * 1024;

const SUPPORTED_ARTWORK_MIMES: ReadonlySet<string> = new Set([
  'image/jpeg',
  'image/png',
  'image/webp',
]);

const PACK_ID_RE = /^[a-z0-9][a-z0-9_-]{1,47}$/;
const SKIN_ID_RE = /^[a-z0-9][a-z0-9_-]{0,63}$/;
const VALID_TIERS: ReadonlySet<string> = new Set(['free', 'creator', 'subscriber']);

const DECK_ARTWORK_PREF_PREFIX = 'artss_deck_artwork_v2_';
const SKIN_PACKS_INDEX_PREF_KEY = 'artss_jog_skin_packs_v1';

export interface SampledRgbaFrame {
  readonly rgba: Uint8ClampedArray | Uint8Array;
  readonly width: number;
  readonly height: number;
}

export interface RenderedSquareArtwork {
  readonly bitmap: CanvasArtworkLike;
  readonly blob: Blob;
  readonly mimeType: 'image/jpeg' | 'image/png' | 'image/webp';
}

/**
 * Dependency-injectable image decoding/resizing adapter so `JogArtworkService` runs
 * identically in WebKit/iOS browsers and headless Node invariant tests.
 */
export interface JogImageDecoderAdapter {
  decodeBlobToBitmap(blob: Blob): Promise<CanvasArtworkLike>;
  extractSampleRgba(source: CanvasArtworkLike, maxEdge: number): Promise<SampledRgbaFrame>;
  renderSquareCover(
    source: CanvasArtworkLike,
    targetEdge: number
  ): Promise<RenderedSquareArtwork>;
}

export interface JogArtworkServiceOptions {
  readonly fileStore: NativeFileStore;
  readonly imageDecoder?: JogImageDecoderAdapter;
  readonly nowMs?: () => number;
}

export interface ImportDeckArtworkOptions {
  readonly useNeutralAccent?: boolean;
}

export interface DeckArtworkLoadResult {
  readonly record: StoredArtworkRecord | null;
  readonly bitmap: CanvasArtworkLike | null;
  readonly accent: ExtractedThemeAccent;
  readonly fallbackToCreatorPrint: boolean;
}

function safeCloseBitmap(bitmap: CanvasArtworkLike | null | undefined): void {
  if (!bitmap) return;
  try {
    bitmap.close();
  } catch {
    // ignore already-closed bitmap
  }
}

function deckArtworkPrefKey(deckId: DeckId): string {
  return `${DECK_ARTWORK_PREF_PREFIX}${deckId.toLowerCase()}`;
}

function computeShortHexHash(bytes: Uint8Array, salt: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < salt.length; i++) {
    hash ^= salt.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  const step = bytes.length > 4096 ? Math.floor(bytes.length / 4096) : 1;
  for (let i = 0; i < bytes.length; i += step) {
    hash ^= bytes[i] ?? 0;
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(16).padStart(8, '0');
}

function mimeToExtension(mimeType: 'image/jpeg' | 'image/png' | 'image/webp'): string {
  if (mimeType === 'image/webp') return 'webp';
  if (mimeType === 'image/png') return 'png';
  return 'jpg';
}

function assertValidInputBlob(blob: Blob): void {
  if (!blob || typeof blob.size !== 'number' || blob.size <= 0) {
    throw new Error('Artwork Blob is empty');
  }
  if (blob.size > MAX_INPUT_ARTWORK_BYTES) {
    throw new Error(
      `Artwork Blob exceeds ${MAX_INPUT_ARTWORK_BYTES} bytes limit (${blob.size} bytes)`
    );
  }
  if (blob.type && !SUPPORTED_ARTWORK_MIMES.has(blob.type.toLowerCase())) {
    throw new Error(`Unsupported artwork MIME type: "${blob.type}"`);
  }
}

/**
 * Validates and normalizes an untrusted `JogSkinPackManifest` JSON payload.
 * Strictly rejects path traversal (`..`), URI schemes (`file://`, `http://`), invalid slugs,
 * unsupported schema versions, empty skin lists, duplicate skin IDs, or malformed accent hexes.
 */
export function validateJogSkinPackManifest(raw: unknown): JogSkinPackManifest {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    throw new Error('Invalid JogSkinPackManifest: expected a JSON object');
  }

  const obj = raw as Record<string, unknown>;

  if (obj['schemaVersion'] !== 1) {
    throw new Error(
      `Invalid JogSkinPackManifest schemaVersion: expected 1, got ${String(obj['schemaVersion'])}`
    );
  }

  const packId = obj['packId'];
  if (typeof packId !== 'string' || !PACK_ID_RE.test(packId)) {
    throw new Error(`Invalid JogSkinPackManifest packId: "${String(packId)}"`);
  }

  const rawName = obj['name'];
  if (typeof rawName !== 'string' || rawName.trim().length === 0 || rawName.trim().length > 80) {
    throw new Error('Invalid JogSkinPackManifest name');
  }
  const name = rawName.trim();

  const rawAuthor = obj['author'];
  if (
    typeof rawAuthor !== 'string' ||
    rawAuthor.trim().length === 0 ||
    rawAuthor.trim().length > 80
  ) {
    throw new Error('Invalid JogSkinPackManifest author');
  }
  const author = rawAuthor.trim();

  const rawTier = obj['tier'];
  if (typeof rawTier !== 'string' || !VALID_TIERS.has(rawTier)) {
    throw new Error(`Invalid JogSkinPackManifest tier: "${String(rawTier)}"`);
  }
  const tier = rawTier as JogSkinPackTier;

  const rawUpdatedAt = obj['updatedAtMs'];
  let updatedAtMs: number | undefined;
  if (rawUpdatedAt !== undefined) {
    if (typeof rawUpdatedAt !== 'number' || !Number.isFinite(rawUpdatedAt) || rawUpdatedAt < 0) {
      throw new Error('Invalid JogSkinPackManifest updatedAtMs');
    }
    updatedAtMs = rawUpdatedAt;
  }

  const rawSkins = obj['skins'];
  if (!Array.isArray(rawSkins) || rawSkins.length === 0 || rawSkins.length > 64) {
    throw new Error('Invalid JogSkinPackManifest skins: expected 1..64 skin entries');
  }

  const seenIds = new Set<string>();
  const validatedSkins: JogSkinPackSkin[] = [];

  for (let i = 0; i < rawSkins.length; i++) {
    const entry = rawSkins[i];
    if (typeof entry !== 'object' || entry === null || Array.isArray(entry)) {
      throw new Error(`Invalid JogSkinPackManifest skins[${i}]: expected object`);
    }
    const skinObj = entry as Record<string, unknown>;

    const skinId = skinObj['id'];
    if (typeof skinId !== 'string' || !SKIN_ID_RE.test(skinId)) {
      throw new Error(`Invalid JogSkinPackManifest skins[${i}].id: "${String(skinId)}"`);
    }
    if (seenIds.has(skinId)) {
      throw new Error(`Duplicate JogSkinPackManifest skin id: "${skinId}"`);
    }
    seenIds.add(skinId);

    const rawLabel = skinObj['label'];
    if (
      typeof rawLabel !== 'string' ||
      rawLabel.trim().length === 0 ||
      rawLabel.trim().length > 64
    ) {
      throw new Error(`Invalid JogSkinPackManifest skins[${i}].label`);
    }

    const rawRelPath = skinObj['relativePath'];
    if (typeof rawRelPath !== 'string') {
      throw new Error(`Invalid JogSkinPackManifest skins[${i}].relativePath`);
    }
    // Strictly rejects .., leading /, file://, capacitor://, http://, data:, backslashes
    const relativePath = asRelativeMediaPath(rawRelPath);

    const rawOverride = skinObj['overrideAccentHex'];
    let overrideAccentHex: string | undefined;
    if (rawOverride !== undefined) {
      if (typeof rawOverride !== 'string' || hexToRgb(rawOverride) === null) {
        throw new Error(
          `Invalid JogSkinPackManifest skins[${i}].overrideAccentHex: "${String(rawOverride)}"`
        );
      }
      overrideAccentHex = rawOverride.trim().toUpperCase();
    }

    validatedSkins.push({
      id: skinId,
      label: rawLabel.trim(),
      relativePath,
      ...(overrideAccentHex !== undefined ? { overrideAccentHex } : {}),
    });
  }

  return {
    schemaVersion: 1,
    packId,
    name,
    author,
    tier,
    ...(updatedAtMs !== undefined ? { updatedAtMs } : {}),
    skins: validatedSkins,
  };
}

function createTempCanvas(width: number, height: number): HTMLCanvasElement {
  if (typeof document === 'undefined') {
    throw new Error('Browser Canvas 2D environment unavailable; provide a custom imageDecoder');
  }
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  return canvas;
}

function encodeCanvasToBlob(
  canvas: HTMLCanvasElement
): Promise<{ readonly blob: Blob; readonly mimeType: 'image/jpeg' | 'image/webp' }> {
  return new Promise((resolve, reject) => {
    canvas.toBlob(
      (jpegBlob) => {
        if (jpegBlob && jpegBlob.size > 0) {
          resolve({ blob: jpegBlob, mimeType: 'image/jpeg' });
        } else {
          reject(new Error('Failed to encode 512x512 jog artwork canvas to JPEG Blob'));
        }
      },
      'image/jpeg',
      0.88
    );
  });
}

/**
 * Default browser/iOS WebKit image adapter:
 * - Decodes directly from `Blob` via `createImageBitmap(blob)` (no `resizeQuality` option,
 *   no `file://` URL, zero cross-origin canvas tainting).
 * - Resizes via 2D Canvas with `imageSmoothingEnabled = true`, `imageSmoothingQuality = 'high'`.
 * - Immediately zeroes temporary canvas backing stores in `finally`.
 */
export function createBrowserJogImageDecoderAdapter(): JogImageDecoderAdapter {
  return {
    async decodeBlobToBitmap(blob: Blob): Promise<CanvasArtworkLike> {
      if (typeof createImageBitmap !== 'function') {
        throw new Error('createImageBitmap is unavailable in this runtime');
      }
      return (await createImageBitmap(blob)) as unknown as CanvasArtworkLike;
    },

    async extractSampleRgba(
      source: CanvasArtworkLike,
      maxEdge: number
    ): Promise<SampledRgbaFrame> {
      const srcW = Math.max(1, source.width);
      const srcH = Math.max(1, source.height);
      const scale = Math.min(1, maxEdge / Math.max(srcW, srcH));
      const dstW = Math.max(1, Math.round(srcW * scale));
      const dstH = Math.max(1, Math.round(srcH * scale));

      const canvas = createTempCanvas(dstW, dstH);
      try {
        const ctx = canvas.getContext('2d', { willReadFrequently: true });
        if (!ctx) {
          throw new Error('2D context unavailable for artwork color sampling');
        }
        ctx.imageSmoothingEnabled = true;
        ctx.imageSmoothingQuality = 'high';
        ctx.drawImage(source as unknown as CanvasImageSource, 0, 0, dstW, dstH);
        const imageData = ctx.getImageData(0, 0, dstW, dstH);
        return {
          rgba: imageData.data,
          width: dstW,
          height: dstH,
        };
      } finally {
        canvas.width = 0;
        canvas.height = 0;
      }
    },

    async renderSquareCover(
      source: CanvasArtworkLike,
      targetEdge: number
    ): Promise<RenderedSquareArtwork> {
      const edge = Math.max(16, Math.round(targetEdge));
      const srcW = Math.max(1, source.width);
      const srcH = Math.max(1, source.height);
      const cropSide = Math.min(srcW, srcH);
      const sx = Math.floor((srcW - cropSide) * 0.5);
      const sy = Math.floor((srcH - cropSide) * 0.5);

      const canvas = createTempCanvas(edge, edge);
      try {
        const ctx = canvas.getContext('2d', { alpha: false });
        if (!ctx) {
          throw new Error('2D context unavailable for 512x512 square cover render');
        }
        ctx.fillStyle = '#0A0A0C';
        ctx.fillRect(0, 0, edge, edge);
        ctx.imageSmoothingEnabled = true;
        ctx.imageSmoothingQuality = 'high';
        ctx.drawImage(
          source as unknown as CanvasImageSource,
          sx,
          sy,
          cropSide,
          cropSide,
          0,
          0,
          edge,
          edge
        );

        const { blob, mimeType } = await encodeCanvasToBlob(canvas);
        const bitmap = (await createImageBitmap(canvas)) as unknown as CanvasArtworkLike;
        return { bitmap, blob, mimeType };
      } finally {
        canvas.width = 0;
        canvas.height = 0;
      }
    },
  };
}

function normalizePersistedAccent(
  accent: ExtractedThemeAccent | undefined,
  sourceKind: 'creator_print' | 'user_photo' | 'skin_pack'
): ExtractedThemeAccent {
  if (!accent) {
    return createNeutralFallbackAccent(sourceKind);
  }
  if (accent.isNeutralFallback) {
    return createNeutralFallbackAccent(sourceKind);
  }
  return clampAccentForDarkBase([accent.rgb.r, accent.rgb.g, accent.rgb.b], sourceKind);
}

function resolveBlobFromLookup(
  lookup: ReadonlyMap<string, Blob> | Readonly<Record<string, Blob>>,
  key: string
): Blob | null {
  if (lookup instanceof Map) {
    return lookup.get(key) ?? null;
  }
  const record = lookup as Readonly<Record<string, Blob | undefined>>;
  return record[key] ?? null;
}

/**
 * Manages custom deck artwork uploads, crash/rebuild-safe persistence in Capacitor `Directory.Data`,
 * WCAG 2.1 AA accent derivation, and local `JogSkinPackManifest` collections.
 */
export class JogArtworkService {
  private readonly fileStore: NativeFileStore;
  private readonly imageDecoder: JogImageDecoderAdapter;
  private readonly nowMs: () => number;

  constructor(options: JogArtworkServiceOptions) {
    this.fileStore = options.fileStore;
    this.imageDecoder = options.imageDecoder ?? createBrowserJogImageDecoderAdapter();
    this.nowMs = options.nowMs ?? (() => Date.now());
  }

  /**
   * Imports a user image `Blob` onto the given deck:
   *  1. Validates MIME & size (<= 25 MiB)
   *  2. Decodes source bitmap -> extracts <= 200x200 RGBA sample -> WCAG 2.1 AA accent (`>= 4.5:1`)
   *  3. Renders centered 512x512 square cover -> writes compact file to `artwork/deck_<a|b>_<hash>.<ext>`
   *  4. Deterministically closes temporary source `ImageBitmap` in `finally`
   */
  public async importDeckArtworkFromBlob(
    deckId: DeckId,
    blob: Blob,
    options?: ImportDeckArtworkOptions
  ): Promise<DeckArtworkLoadResult> {
    assertValidInputBlob(blob);

    const rawBytes = new Uint8Array(await blob.arrayBuffer());
    const shortHash = computeShortHexHash(rawBytes, `${deckId}:${this.nowMs()}`);
    const sourceBitmap = await this.imageDecoder.decodeBlobToBitmap(blob);

    let outputBitmap: CanvasArtworkLike | null = null;
    try {
      let resolvedAccent: ExtractedThemeAccent;
      if (options?.useNeutralAccent) {
        resolvedAccent = createNeutralFallbackAccent('user_photo');
      } else {
        const sample = await this.imageDecoder.extractSampleRgba(sourceBitmap, MAX_SAMPLE_EDGE);
        resolvedAccent = extractAccentFromRgbaBuffer(
          sample.rgba,
          sample.width,
          sample.height,
          'user_photo'
        );
      }

      const square = await this.imageDecoder.renderSquareCover(
        sourceBitmap,
        JOG_ARTWORK_TARGET_EDGE
      );
      outputBitmap = square.bitmap;

      const ext = mimeToExtension(square.mimeType);
      const relativePath = asRelativeMediaPath(
        `artwork/deck_${deckId.toLowerCase()}_${shortHash}.${ext}`
      );

      await this.fileStore.writeBinaryFile(relativePath, square.blob);

      const record: StoredArtworkRecord = {
        artworkId: `deck_${deckId.toLowerCase()}_${shortHash}`,
        deckId,
        mode: 'user_photo',
        mimeType: square.mimeType,
        width: JOG_ARTWORK_TARGET_EDGE,
        height: JOG_ARTWORK_TARGET_EDGE,
        byteLength: square.blob.size,
        relativePath,
        accent: resolvedAccent,
        updatedAtMs: this.nowMs(),
      };

      await this.fileStore.saveJsonPreference(deckArtworkPrefKey(deckId), record);

      const readyBitmap = outputBitmap;
      outputBitmap = null; // Ownership handed off to caller (`DeckCanvasHost`)
      return {
        record,
        bitmap: readyBitmap,
        accent: resolvedAccent,
        fallbackToCreatorPrint: false,
      };
    } catch (err) {
      safeCloseBitmap(outputBitmap);
      throw err;
    } finally {
      safeCloseBitmap(sourceBitmap);
    }
  }

  /**
   * Restores persisted deck artwork after cold boot or Xcode container UUID rotation.
   * Uses `NativeFileStore.readAsBlob(relativePath)` (fresh `getUri -> convertFileSrc -> fetch -> Blob`),
   * guaranteeing zero Base64 reads and zero tainted-canvas errors.
   * Falls back cleanly to `CREATOR_PRINT` (`bitmap: null`) + `#E4E4E8` on missing/corrupt assets.
   */
  public async loadPersistedDeckArtwork(deckId: DeckId): Promise<DeckArtworkLoadResult> {
    const record = await this.fileStore.loadJsonPreference<StoredArtworkRecord>(
      deckArtworkPrefKey(deckId)
    );
    if (!record || typeof record.relativePath !== 'string') {
      return {
        record: null,
        bitmap: null,
        accent: CREATOR_PRINT_DEFAULT_ACCENT,
        fallbackToCreatorPrint: true,
      };
    }

    let validPath: RelativeMediaPath;
    try {
      validPath = asRelativeMediaPath(record.relativePath);
    } catch {
      return {
        record: null,
        bitmap: null,
        accent: CREATOR_PRINT_DEFAULT_ACCENT,
        fallbackToCreatorPrint: true,
      };
    }

    let decoded: CanvasArtworkLike | null = null;
    try {
      const blob = await this.fileStore.readAsBlob(validPath);
      if (!blob || blob.size === 0) {
        throw new Error(`Empty persisted artwork blob at ${validPath}`);
      }

      decoded = await this.imageDecoder.decodeBlobToBitmap(blob);
      const sourceKind = record.mode ?? 'user_photo';
      const accent = normalizePersistedAccent(record.accent, sourceKind);

      if (decoded.width === JOG_ARTWORK_TARGET_EDGE && decoded.height === JOG_ARTWORK_TARGET_EDGE) {
        const ready = decoded;
        decoded = null;
        return {
          record: { ...record, relativePath: validPath, accent },
          bitmap: ready,
          accent,
          fallbackToCreatorPrint: false,
        };
      }

      const square = await this.imageDecoder.renderSquareCover(decoded, JOG_ARTWORK_TARGET_EDGE);
      return {
        record: { ...record, relativePath: validPath, accent },
        bitmap: square.bitmap,
        accent,
        fallbackToCreatorPrint: false,
      };
    } catch {
      return {
        record: null,
        bitmap: null,
        accent: CREATOR_PRINT_DEFAULT_ACCENT,
        fallbackToCreatorPrint: true,
      };
    } finally {
      safeCloseBitmap(decoded);
    }
  }

  /**
   * Resets the specified deck back to the built-in monochrome `CREATOR_PRINT` vinyl platter.
   */
  public async resetDeckArtworkToCreatorPrint(deckId: DeckId): Promise<DeckArtworkLoadResult> {
    await this.fileStore.removePreference(deckArtworkPrefKey(deckId));
    return {
      record: null,
      bitmap: null,
      accent: CREATOR_PRINT_DEFAULT_ACCENT,
      fallbackToCreatorPrint: true,
    };
  }

  /**
   * Validates and installs a local/subscriber `JogSkinPackManifest` and all its asset blobs
   * under `skins/<packId>/...` inside `Directory.Data`.
   */
  public async registerSkinPack(
    rawManifest: unknown,
    assetBlobsByRelPath: ReadonlyMap<string, Blob> | Readonly<Record<string, Blob>>
  ): Promise<JogSkinPackManifest> {
    const manifest = validateJogSkinPackManifest(rawManifest);

    for (let i = 0; i < manifest.skins.length; i++) {
      const skin = manifest.skins[i];
      if (!skin) continue;
      const assetBlob = resolveBlobFromLookup(assetBlobsByRelPath, skin.relativePath);
      if (!assetBlob) {
        throw new Error(
          `Missing asset Blob for skin "${skin.id}" (${skin.relativePath}) in pack "${manifest.packId}"`
        );
      }
      assertValidInputBlob(assetBlob);
      const destPath = asRelativeMediaPath(`skins/${manifest.packId}/${skin.relativePath}`);
      await this.fileStore.writeBinaryFile(destPath, assetBlob);
    }

    const normalizedManifest: JogSkinPackManifest = {
      ...manifest,
      updatedAtMs: manifest.updatedAtMs ?? this.nowMs(),
    };

    const manifestPath = asRelativeMediaPath(`skins/${manifest.packId}/manifest.json`);
    const manifestBlob = new Blob([JSON.stringify(normalizedManifest)], {
      type: 'application/json;charset=utf-8',
    });
    await this.fileStore.writeBinaryFile(manifestPath, manifestBlob);

    const existing = await this.listInstalledSkinPacks();
    const updatedPacks = existing.filter((p) => p.packId !== normalizedManifest.packId);
    updatedPacks.push(normalizedManifest);
    await this.fileStore.saveJsonPreference(SKIN_PACKS_INDEX_PREF_KEY, updatedPacks);

    return normalizedManifest;
  }

  /**
   * Lists all valid installed skin packs stored in `Directory.Data`.
   */
  public async listInstalledSkinPacks(): Promise<readonly JogSkinPackManifest[]> {
    const rawList = await this.fileStore.loadJsonPreference<unknown[]>(SKIN_PACKS_INDEX_PREF_KEY);
    if (!Array.isArray(rawList)) {
      return [];
    }

    const valid: JogSkinPackManifest[] = [];
    for (let i = 0; i < rawList.length; i++) {
      try {
        valid.push(validateJogSkinPackManifest(rawList[i]));
      } catch {
        // Ignore malformed legacy entry without breaking valid installed packs
      }
    }
    return valid;
  }

  /**
   * Applies a skin from an installed `JogSkinPackManifest` to the target deck.
   * Any `overrideAccentHex` declared in the manifest is MANDATORILY passed through
   * `clampAccentForDarkBase()` so skin packs can never break WCAG 2.1 AA contrast.
   */
  public async applySkinFromPack(
    deckId: DeckId,
    packId: string,
    skinId: string,
    options?: ImportDeckArtworkOptions
  ): Promise<DeckArtworkLoadResult> {
    const packs = await this.listInstalledSkinPacks();
    const pack = packs.find((p) => p.packId === packId);
    if (!pack) {
      throw new Error(`Skin pack not found: "${packId}"`);
    }

    const skin = pack.skins.find((s) => s.id === skinId);
    if (!skin) {
      throw new Error(`Skin "${skinId}" not found in pack "${packId}"`);
    }

    const storedPath = asRelativeMediaPath(`skins/${pack.packId}/${skin.relativePath}`);
    const blob = await this.fileStore.readAsBlob(storedPath);
    assertValidInputBlob(blob);

    const sourceBitmap = await this.imageDecoder.decodeBlobToBitmap(blob);
    let outputBitmap: CanvasArtworkLike | null = null;

    try {
      let accent: ExtractedThemeAccent;
      if (options?.useNeutralAccent) {
        accent = createNeutralFallbackAccent('skin_pack');
      } else if (skin.overrideAccentHex) {
        const parsedRgb = hexToRgb(skin.overrideAccentHex);
        accent = parsedRgb
          ? clampAccentForDarkBase(parsedRgb, 'skin_pack')
          : createNeutralFallbackAccent('skin_pack');
      } else {
        const sample = await this.imageDecoder.extractSampleRgba(sourceBitmap, MAX_SAMPLE_EDGE);
        accent = extractAccentFromRgbaBuffer(
          sample.rgba,
          sample.width,
          sample.height,
          'skin_pack'
        );
      }

      const square = await this.imageDecoder.renderSquareCover(
        sourceBitmap,
        JOG_ARTWORK_TARGET_EDGE
      );
      outputBitmap = square.bitmap;

      const record: StoredArtworkRecord = {
        artworkId: `pack_${pack.packId}_${skin.id}`,
        deckId,
        mode: 'skin_pack',
        mimeType: square.mimeType,
        width: JOG_ARTWORK_TARGET_EDGE,
        height: JOG_ARTWORK_TARGET_EDGE,
        byteLength: blob.size,
        relativePath: storedPath,
        accent,
        packId: pack.packId,
        skinId: skin.id,
        updatedAtMs: this.nowMs(),
      };

      await this.fileStore.saveJsonPreference(deckArtworkPrefKey(deckId), record);

      const readyBitmap = outputBitmap;
      outputBitmap = null;
      return {
        record,
        bitmap: readyBitmap,
        accent,
        fallbackToCreatorPrint: false,
      };
    } catch (err) {
      safeCloseBitmap(outputBitmap);
      throw err;
    } finally {
      safeCloseBitmap(sourceBitmap);
    }
  }
}
