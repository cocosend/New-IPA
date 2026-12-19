/**
 * ARTSS DJ CREATOR — Jog Skin Pure Type Contracts (Step 13)
 *
 * Strictly 0 DOM / 0 Web Audio / 0 Canvas dependencies.
 * Shared across SkinWorker, JogSkinManager, VisualPhysics handoff, and Pro-drawer UI.
 */

export type JogSkinSourceType = 'preset' | 'track_artwork' | 'custom_image' | 'minimal_ring';

export type JogSkinPresetId =
  | 'CREATOR_PRINT'
  | 'BRUSHED_GUNMETAL'
  | 'OBSIDIAN_VINYL'
  | 'CARBON_MATTE';

export type JogSkinTarget = 'A' | 'B' | 'BOTH';

export type JogSkinDeckId = 'A' | 'B';

export type JogSkinResolution = 0 | 384 | 512;

export type JogSkinStorageBackend = 'indexeddb' | 'native' | 'memory';

export interface JogSkinAccentRgb {
  readonly r: number;
  readonly g: number;
  readonly b: number;
}

export interface JogSkinCropRect {
  readonly sx: number;
  readonly sy: number;
  readonly sw: number;
  readonly sh: number;
}

export interface JogSkinCacheMeta {
  readonly id: string;
  readonly sourceType: Exclude<JogSkinSourceType, 'minimal_ring'>;
  readonly presetId: JogSkinPresetId | null;
  readonly byteLength: number;
  readonly resolution: JogSkinResolution;
  readonly accentRgb: JogSkinAccentRgb;
  readonly updatedAt: number;
}

/**
 * Persisted skin cache record.
 * iOS Safari invariant: `jpegBuffer` MUST ALWAYS be a raw `ArrayBuffer` (0 `Blob` writes).
 */
export interface JogSkinCacheRecord extends JogSkinCacheMeta {
  readonly jpegBuffer: ArrayBuffer;
}

/**
 * Step 17 extension point (Capacitor Documents/Skins/).
 * Mirrors `LiveSetRecorder.registerNativeSinkFactory()` from Step 12.
 */
export interface NativeSkinStoreAdapter {
  readonly backendName?: string;
  saveSkin(id: string, jpegBytes: ArrayBuffer, meta: JogSkinCacheMeta): Promise<void>;
  loadSkin(id: string): Promise<JogSkinCacheRecord | null>;
  deleteSkin(id: string): Promise<void>;
  listSkinIds(): Promise<string[]>;
}

export interface JogSkinDiagnostics {
  readonly activeBitmaps: number;
  readonly estimatedVramMb: number;
  readonly targetResolution: JogSkinResolution;
  readonly deckASource: JogSkinSourceType;
  readonly deckBSource: JogSkinSourceType;
  readonly deferredDecodes: number;
  readonly cacheEntries: number;
  readonly cacheBytes: number;
  readonly storageBackend: JogSkinStorageBackend;
}

/**
 * Reusable zero-allocation read slot exposed to RenderScheduler / Step 14 renderer.
 */
export interface DeckJogSkinState {
  deckId: JogSkinDeckId;
  sourceType: JogSkinSourceType;
  presetId: JogSkinPresetId;
  bitmap: ImageBitmap | null;
  resolution: JogSkinResolution;
  accentRgb: { r: number; g: number; b: number };
  ready: boolean;
}

export type SkinWorkerJobKind = 'preset' | 'decode_blob' | 'decode_buffer';

export interface SkinWorkerRequest {
  readonly requestId: number;
  readonly deckId: JogSkinDeckId;
  readonly cacheId: string;
  readonly kind: SkinWorkerJobKind;
  readonly sourceType: Exclude<JogSkinSourceType, 'minimal_ring'>;
  readonly presetId: JogSkinPresetId;
  readonly targetSize: Exclude<JogSkinResolution, 0>;
  readonly mimeType: string;
  readonly blob?: Blob;
  readonly buffer?: ArrayBuffer;
}

export interface SkinWorkerSuccessResponse {
  readonly ok: true;
  readonly requestId: number;
  readonly deckId: JogSkinDeckId;
  readonly cacheId: string;
  readonly sourceType: Exclude<JogSkinSourceType, 'minimal_ring'>;
  readonly presetId: JogSkinPresetId;
  readonly bitmap: ImageBitmap;
  readonly jpegBuffer: ArrayBuffer;
  readonly byteLength: number;
  readonly resolution: Exclude<JogSkinResolution, 0>;
  readonly accentRgb: JogSkinAccentRgb;
}

export interface SkinWorkerErrorResponse {
  readonly ok: false;
  readonly requestId: number;
  readonly deckId: JogSkinDeckId;
  readonly cacheId: string;
  readonly message: string;
}

export type SkinWorkerResponse = SkinWorkerSuccessResponse | SkinWorkerErrorResponse;

export interface EmbeddedArtworkResult {
  readonly bytes: Uint8Array;
  readonly mime: string;
  readonly format: 'id3v2' | 'mp4' | 'flac';
}
