/**
 * ARTSS DJ CREATOR — Jog Skin Pipeline & VRAM Manager (Step 13)
 *
 * Responsibilities:
 * - Owns the single background `SkinWorker` (with single reusable hidden HTMLCanvasElement fallback).
 * - Persists compressed `image/jpeg` skins strictly as `ArrayBuffer` in IndexedDB (0 `Blob` writes),
 *   with automatic LRU eviction on `QuotaExceededError`.
 * - Exposes `registerNativeSkinStore(adapter)` extension point for Step 17 Capacitor Documents/Skins/.
 * - Enforces hard VRAM cap: strictly <= 2 active `ImageBitmap` (max 1 per deck), calling
 *   `oldBitmap.close()` immediately on every replacement, unload, `eco` switch, error, or `dispose()`.
 * - Adapts texture resolution dynamically to `PerformanceGuard` tier (`ultra` 512 / `balanced` 384 / `eco` 0)
 *   with hysteresis to prevent thrashing.
 * - Defers new decode jobs within ±2.0 s of AutoMix `MIX_IN` / `BASS_SWAP` / `EXITING` using a
 *   per-deck coalescing queue (newest job per deck wins), flushing immediately after the window.
 * - Exposes zero-alloc reusable `getDeckSkinState(deck)` slot for `RenderScheduler` / Step 14 renderer.
 */

import { fetchLocalAssetResponse } from '../../audio/dsp/StreamingWavDecoder';
import type { PerformanceTier } from '../../core/PerformanceGuard';
import {
  processSkinDecodeJob,
  type SkinBitmapCreateOptions,
  type SkinCanvasRuntime,
  type SkinCanvasSurfaceLike,
  type SkinImageBitmapLike,
} from '../../workers/skin.worker';
import {
  MAX_ACTIVE_SKIN_BITMAPS,
  MAX_ARTWORK_SCAN_BYTES,
  SKIN_JPEG_MIME,
  detectImageMime,
  estimateSkinVramMb,
  extractEmbeddedArtworkBytes,
  getCreatorPrintCandidateUrls,
  getDefaultAccentForDeck,
  getPresetAccentRgb,
  getSkinResolutionForTier,
  isAutoMixCriticalWindow,
} from './jogSkinFormat';
import type {
  DeckJogSkinState,
  JogSkinAccentRgb,
  JogSkinCacheMeta,
  JogSkinCacheRecord,
  JogSkinDeckId,
  JogSkinDiagnostics,
  JogSkinPresetId,
  JogSkinResolution,
  JogSkinSourceType,
  JogSkinStorageBackend,
  JogSkinTarget,
  NativeSkinStoreAdapter,
  SkinWorkerJobKind,
  SkinWorkerRequest,
  SkinWorkerResponse,
  SkinWorkerSuccessResponse,
} from './jogSkinTypes';

const SKIN_IDB_NAME = 'artss_jog_skins_v1';
const SKIN_IDB_STORE = 'skins';
const SKIN_IDB_VERSION = 1;
const SKIN_PREFS_KEY = 'artss_jog_skin_prefs_v1';
const TIER_REBUILD_HYSTERESIS_MS = 1200;

let registeredNativeSkinStore: NativeSkinStoreAdapter | null = null;

/**
 * Step 17 Native Bridge hook (Capacitor `Documents/Skins/`).
 * Mirrors `LiveSetRecorder.registerNativeSinkFactory()` from Step 12.
 */
export function registerNativeSkinStore(adapter: NativeSkinStoreAdapter | null): void {
  registeredNativeSkinStore = adapter;
}

export function getRegisteredNativeSkinStore(): NativeSkinStoreAdapter | null {
  return registeredNativeSkinStore;
}

export interface JogSkinStoreBackend {
  readonly kind: JogSkinStorageBackend;
  put(record: JogSkinCacheRecord): Promise<void>;
  get(id: string): Promise<JogSkinCacheRecord | null>;
  delete(id: string): Promise<void>;
  listMeta(): Promise<JogSkinCacheMeta[]>;
}

function isQuotaExceededError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const e = err as { name?: string; code?: number };
  return (
    e.name === 'QuotaExceededError' ||
    e.name === 'NS_ERROR_DOM_QUOTA_REACHED' ||
    e.code === 22 ||
    e.code === 1014
  );
}

/**
 * Guarantees strictly `ArrayBuffer` persistence (never `Blob`) to avoid Safari 8.8x slowdown.
 */
function assertArrayBufferPayload(buffer: ArrayBuffer): void {
  if (!(buffer instanceof ArrayBuffer)) {
    throw new TypeError('JogSkin store strictly requires ArrayBuffer (Blob writes are forbidden).');
  }
}

class MemorySkinStore implements JogSkinStoreBackend {
  public readonly kind: JogSkinStorageBackend = 'memory';
  private readonly records = new Map<string, JogSkinCacheRecord>();

  public async put(record: JogSkinCacheRecord): Promise<void> {
    assertArrayBufferPayload(record.jpegBuffer);
    this.records.set(record.id, {
      ...record,
      jpegBuffer: record.jpegBuffer.slice(0),
    });
  }

  public async get(id: string): Promise<JogSkinCacheRecord | null> {
    const rec = this.records.get(id);
    if (!rec) return null;
    return { ...rec, jpegBuffer: rec.jpegBuffer.slice(0) };
  }

  public async delete(id: string): Promise<void> {
    this.records.delete(id);
  }

  public async listMeta(): Promise<JogSkinCacheMeta[]> {
    const list: JogSkinCacheMeta[] = [];
    for (const rec of this.records.values()) {
      list.push({
        id: rec.id,
        sourceType: rec.sourceType,
        presetId: rec.presetId,
        byteLength: rec.byteLength,
        resolution: rec.resolution,
        accentRgb: rec.accentRgb,
        updatedAt: rec.updatedAt,
      });
    }
    return list;
  }
}

class IdbSkinStore implements JogSkinStoreBackend {
  public readonly kind: JogSkinStorageBackend = 'indexeddb';
  private dbPromise: Promise<IDBDatabase> | null = null;

  private open(): Promise<IDBDatabase> {
    if (this.dbPromise) return this.dbPromise;
    this.dbPromise = new Promise<IDBDatabase>((resolve, reject) => {
      if (typeof indexedDB === 'undefined') {
        reject(new Error('IndexedDB unavailable'));
        return;
      }
      const req = indexedDB.open(SKIN_IDB_NAME, SKIN_IDB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(SKIN_IDB_STORE)) {
          db.createObjectStore(SKIN_IDB_STORE, { keyPath: 'id' });
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error ?? new Error('Failed to open skin IndexedDB'));
    });
    return this.dbPromise;
  }

  public async put(record: JogSkinCacheRecord): Promise<void> {
    assertArrayBufferPayload(record.jpegBuffer);
    const db = await this.open();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(SKIN_IDB_STORE, 'readwrite');
      const store = tx.objectStore(SKIN_IDB_STORE);
      const payload: JogSkinCacheRecord = {
        id: record.id,
        sourceType: record.sourceType,
        presetId: record.presetId,
        byteLength: record.jpegBuffer.byteLength,
        resolution: record.resolution,
        accentRgb: record.accentRgb,
        updatedAt: record.updatedAt,
        jpegBuffer: record.jpegBuffer,
      };
      store.put(payload);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error ?? new Error('IndexedDB put failed'));
      tx.onabort = () => reject(tx.error ?? new Error('IndexedDB put aborted'));
    });
  }

  public async get(id: string): Promise<JogSkinCacheRecord | null> {
    const db = await this.open();
    return await new Promise<JogSkinCacheRecord | null>((resolve, reject) => {
      const tx = db.transaction(SKIN_IDB_STORE, 'readonly');
      const req = tx.objectStore(SKIN_IDB_STORE).get(id);
      req.onsuccess = () => {
        const raw = req.result as JogSkinCacheRecord | undefined;
        if (!raw || !(raw.jpegBuffer instanceof ArrayBuffer)) {
          resolve(null);
          return;
        }
        resolve(raw);
      };
      req.onerror = () => reject(req.error ?? new Error('IndexedDB get failed'));
    });
  }

  public async delete(id: string): Promise<void> {
    const db = await this.open();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(SKIN_IDB_STORE, 'readwrite');
      tx.objectStore(SKIN_IDB_STORE).delete(id);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error ?? new Error('IndexedDB delete failed'));
    });
  }

  public async listMeta(): Promise<JogSkinCacheMeta[]> {
    const db = await this.open();
    return await new Promise<JogSkinCacheMeta[]>((resolve, reject) => {
      const tx = db.transaction(SKIN_IDB_STORE, 'readonly');
      const req = tx.objectStore(SKIN_IDB_STORE).getAll();
      req.onsuccess = () => {
        const rows = (req.result as JogSkinCacheRecord[] | undefined) ?? [];
        const list: JogSkinCacheMeta[] = [];
        for (let i = 0; i < rows.length; i++) {
          const r = rows[i];
          if (!r || typeof r.id !== 'string') continue;
          list.push({
            id: r.id,
            sourceType: r.sourceType,
            presetId: r.presetId,
            byteLength: r.byteLength,
            resolution: r.resolution,
            accentRgb: r.accentRgb,
            updatedAt: r.updatedAt,
          });
        }
        resolve(list);
      };
      req.onerror = () => reject(req.error ?? new Error('IndexedDB list failed'));
    });
  }

  public close(): void {
    if (!this.dbPromise) return;
    void this.dbPromise
      .then((db) => {
        db.close();
      })
      .catch(() => {
        // ignore close errors
      });
    this.dbPromise = null;
  }
}

class NativeSkinStoreWrapper implements JogSkinStoreBackend {
  public readonly kind: JogSkinStorageBackend = 'native';
  private readonly adapter: NativeSkinStoreAdapter;
  private readonly metaCache = new Map<string, JogSkinCacheMeta>();

  constructor(adapter: NativeSkinStoreAdapter) {
    this.adapter = adapter;
  }

  public async put(record: JogSkinCacheRecord): Promise<void> {
    assertArrayBufferPayload(record.jpegBuffer);
    const meta: JogSkinCacheMeta = {
      id: record.id,
      sourceType: record.sourceType,
      presetId: record.presetId,
      byteLength: record.jpegBuffer.byteLength,
      resolution: record.resolution,
      accentRgb: record.accentRgb,
      updatedAt: record.updatedAt,
    };
    await this.adapter.saveSkin(record.id, record.jpegBuffer, meta);
    this.metaCache.set(record.id, meta);
  }

  public async get(id: string): Promise<JogSkinCacheRecord | null> {
    const rec = await this.adapter.loadSkin(id);
    if (rec && rec.jpegBuffer instanceof ArrayBuffer) {
      this.metaCache.set(id, {
        id: rec.id,
        sourceType: rec.sourceType,
        presetId: rec.presetId,
        byteLength: rec.byteLength,
        resolution: rec.resolution,
        accentRgb: rec.accentRgb,
        updatedAt: rec.updatedAt,
      });
      return rec;
    }
    return null;
  }

  public async delete(id: string): Promise<void> {
    await this.adapter.deleteSkin(id);
    this.metaCache.delete(id);
  }

  public async listMeta(): Promise<JogSkinCacheMeta[]> {
    const ids = await this.adapter.listSkinIds();
    const out: JogSkinCacheMeta[] = [];
    for (let i = 0; i < ids.length; i++) {
      const m = this.metaCache.get(ids[i]);
      if (m) out.push(m);
    }
    return out;
  }
}

interface PendingJob {
  readonly deckId: JogSkinDeckId;
  readonly cacheId: string;
  readonly kind: SkinWorkerJobKind;
  readonly sourceType: Exclude<JogSkinSourceType, 'minimal_ring'>;
  readonly presetId: JogSkinPresetId;
  readonly mimeType: string;
  readonly blob?: Blob;
  readonly buffer?: ArrayBuffer;
  readonly persistToCache: boolean;
}

interface DeckSkinPrefs {
  sourceType: JogSkinSourceType;
  presetId: JogSkinPresetId;
  customCacheId: string | null;
}

interface PersistedSkinPrefsFile {
  A: DeckSkinPrefs;
  B: DeckSkinPrefs;
}

interface WorkerInflightEntry {
  readonly deckId: JogSkinDeckId;
  readonly cacheId: string;
  readonly persistToCache: boolean;
  readonly resolve: (res: SkinWorkerSuccessResponse) => void;
  readonly reject: (err: Error) => void;
}

export interface JogSkinManagerOptions {
  readonly initialTier?: PerformanceTier;
  readonly storeBackend?: JogSkinStoreBackend;
  readonly fallbackRuntime?: SkinCanvasRuntime;
  readonly disableWorker?: boolean;
  readonly onSkinUpdated?: (deckId: JogSkinDeckId, state: Readonly<DeckJogSkinState>) => void;
  readonly tierHysteresisMs?: number;
  readonly fetchCreatorPrint?: (url: string) => Promise<Response>;
}

function defaultPrefs(): PersistedSkinPrefsFile {
  return {
    A: { sourceType: 'preset', presetId: 'CREATOR_PRINT', customCacheId: null },
    B: { sourceType: 'preset', presetId: 'CREATOR_PRINT', customCacheId: null },
  };
}

function isValidPresetId(val: unknown): val is JogSkinPresetId {
  return (
    val === 'CREATOR_PRINT' ||
    val === 'BRUSHED_GUNMETAL' ||
    val === 'OBSIDIAN_VINYL' ||
    val === 'CARBON_MATTE'
  );
}

function isValidSourceType(val: unknown): val is JogSkinSourceType {
  return (
    val === 'preset' ||
    val === 'track_artwork' ||
    val === 'custom_image' ||
    val === 'minimal_ring'
  );
}

function loadPrefsFromStorage(): PersistedSkinPrefsFile {
  const fallback = defaultPrefs();
  if (typeof localStorage === 'undefined') return fallback;
  try {
    const raw = localStorage.getItem(SKIN_PREFS_KEY);
    if (!raw) return fallback;
    const parsed = JSON.parse(raw) as Partial<PersistedSkinPrefsFile>;
    for (const d of ['A', 'B'] as const) {
      const p = parsed[d];
      if (!p) continue;
      if (isValidSourceType(p.sourceType)) fallback[d].sourceType = p.sourceType;
      if (isValidPresetId(p.presetId)) fallback[d].presetId = p.presetId;
      if (typeof p.customCacheId === 'string' || p.customCacheId === null) {
        fallback[d].customCacheId = p.customCacheId;
      }
    }
  } catch {
    // ignore corrupt prefs
  }
  return fallback;
}

function savePrefsToStorage(prefs: PersistedSkinPrefsFile): void {
  if (typeof localStorage === 'undefined') return;
  try {
    localStorage.setItem(SKIN_PREFS_KEY, JSON.stringify(prefs));
  } catch {
    // ignore quota errors
  }
}

function makePresetCacheId(
  presetId: JogSkinPresetId,
  res: JogSkinResolution,
  deckId: JogSkinDeckId
): string {
  if (presetId === 'CREATOR_PRINT') {
    return `preset:${presetId}:${deckId}:${res}`;
  }
  return `preset:${presetId}:${res}`;
}

function makeCustomCacheId(deckId: JogSkinDeckId): string {
  return `custom:${deckId}`;
}

function targetDecks(target: JogSkinTarget): readonly JogSkinDeckId[] {
  return target === 'BOTH' ? ['A', 'B'] : [target];
}

export class JogSkinManager {
  private readonly store: JogSkinStoreBackend;
  private readonly idbStoreRef: IdbSkinStore | null = null;
  private readonly onSkinUpdated: ((deckId: JogSkinDeckId, state: Readonly<DeckJogSkinState>) => void) | null;
  private readonly tierHysteresisMs: number;
  private readonly disableWorker: boolean;
  private readonly injectedRuntime: SkinCanvasRuntime | null;
  private readonly fetchCreatorPrintFn: ((url: string) => Promise<Response>) | null;
  private readonly creatorPrintProbeByDeck: Record<
    JogSkinDeckId,
    Promise<{ buffer: ArrayBuffer; mime: string; url: string } | null> | null
  > = { A: null, B: null };
  private readonly creatorPrintUsedImageByDeck: Record<JogSkinDeckId, boolean> = {
    A: false,
    B: false,
  };
  private readonly creatorPrintResolvedUrlByDeck: Record<JogSkinDeckId, string | null> = {
    A: null,
    B: null,
  };

  private worker: Worker | null = null;
  private workerAvailable = false;
  private requestSeq = 0;
  private readonly inflight = new Map<number, WorkerInflightEntry>();
  private readonly latestDeckReq = new Map<JogSkinDeckId, number>();

  // Single reusable hidden HTMLCanvasElement fallback when Worker/OffscreenCanvas is unavailable
  private fallbackCanvas: HTMLCanvasElement | null = null;

  private currentTier: PerformanceTier;
  private targetResolution: JogSkinResolution;
  private pendingTier: PerformanceTier | null = null;
  private tierTimer: ReturnType<typeof setTimeout> | null = null;

  private criticalWindowActive = false;
  private readonly deferredByDeck: Record<JogSkinDeckId, PendingJob | null> = { A: null, B: null };

  private readonly prefs: PersistedSkinPrefsFile;
  private readonly artworkFiles: Record<JogSkinDeckId, File | null> = { A: null, B: null };
  private readonly activeBitmaps: Record<JogSkinDeckId, SkinImageBitmapLike | null> = { A: null, B: null };

  // Zero-alloc reusable read slots exposed via getDeckSkinState()
  private readonly deckSlots: Record<JogSkinDeckId, DeckJogSkinState>;

  // Telemetry & VRAM accounting
  private closeCountVal = 0;
  private replacedCountVal = 0;
  private cacheEntriesVal = 0;
  private cacheBytesVal = 0;
  private disposed = false;

  constructor(options: JogSkinManagerOptions = {}) {
    this.currentTier = options.initialTier ?? 'ultra';
    this.targetResolution = getSkinResolutionForTier(this.currentTier);
    this.onSkinUpdated = options.onSkinUpdated ?? null;
    this.tierHysteresisMs = options.tierHysteresisMs ?? TIER_REBUILD_HYSTERESIS_MS;
    this.disableWorker = options.disableWorker ?? false;
    this.injectedRuntime = options.fallbackRuntime ?? null;
    this.fetchCreatorPrintFn = options.fetchCreatorPrint ?? null;

    if (options.storeBackend) {
      this.store = options.storeBackend;
    } else if (registeredNativeSkinStore) {
      this.store = new NativeSkinStoreWrapper(registeredNativeSkinStore);
    } else if (typeof indexedDB !== 'undefined') {
      const idb = new IdbSkinStore();
      this.idbStoreRef = idb;
      this.store = idb;
    } else {
      this.store = new MemorySkinStore();
    }

    this.prefs = loadPrefsFromStorage();
    const initialAccentA =
      this.prefs.A.sourceType === 'preset'
        ? getPresetAccentRgb(this.prefs.A.presetId, 'A')
        : getDefaultAccentForDeck('A');
    const initialAccentB =
      this.prefs.B.sourceType === 'preset'
        ? getPresetAccentRgb(this.prefs.B.presetId, 'B')
        : getDefaultAccentForDeck('B');
    this.deckSlots = {
      A: {
        deckId: 'A',
        sourceType: this.prefs.A.sourceType,
        presetId: this.prefs.A.presetId,
        bitmap: null,
        resolution: this.targetResolution,
        accentRgb: { ...initialAccentA },
        ready: this.prefs.A.sourceType === 'minimal_ring' || this.targetResolution === 0,
      },
      B: {
        deckId: 'B',
        sourceType: this.prefs.B.sourceType,
        presetId: this.prefs.B.presetId,
        bitmap: null,
        resolution: this.targetResolution,
        accentRgb: { ...initialAccentB },
        ready: this.prefs.B.sourceType === 'minimal_ring' || this.targetResolution === 0,
      },
    };

    this.initWorkerIfSupported();
    void this.refreshCacheStats();
  }

  // ---- Inspection / Zero-Alloc Read API ----

  public get bitmapCloseCount(): number {
    return this.closeCountVal;
  }

  public get bitmapReplacedCount(): number {
    return this.replacedCountVal;
  }

  public getActiveBitmapCount(): number {
    let count = 0;
    if (this.activeBitmaps.A) count++;
    if (this.activeBitmaps.B) count++;
    return count;
  }

  /**
   * Zero-allocation read-only slot for RenderScheduler / Step 14 3-layer jog renderer.
   */
  public getDeckSkinState(deckId: JogSkinDeckId): Readonly<DeckJogSkinState> {
    return this.deckSlots[deckId];
  }

  public getDiagnostics(): JogSkinDiagnostics {
    const activeBitmaps = this.getActiveBitmapCount();
    const deferredDecodes = (this.deferredByDeck.A ? 1 : 0) + (this.deferredByDeck.B ? 1 : 0);
    return {
      activeBitmaps,
      estimatedVramMb: estimateSkinVramMb(activeBitmaps, this.targetResolution),
      targetResolution: this.targetResolution,
      deckASource: this.deckSlots.A.sourceType,
      deckBSource: this.deckSlots.B.sourceType,
      deferredDecodes,
      cacheEntries: this.cacheEntriesVal,
      cacheBytes: this.cacheBytesVal,
      storageBackend: this.store.kind,
    };
  }

  /**
   * Hydrates persisted deck skins (presets or cached custom images) on startup.
   */
  public async hydrate(): Promise<void> {
    if (this.disposed) return;
    await this.refreshCacheStats();
    await this.rebuildDeckFromPrefs('A');
    await this.rebuildDeckFromPrefs('B');
  }

  // ---- User Controls (Pro-Drawer `JOG SKIN` Block) ----

  public async setPreset(target: JogSkinTarget, presetId: JogSkinPresetId): Promise<void> {
    if (this.disposed) return;
    const decks = targetDecks(target);
    for (let i = 0; i < decks.length; i++) {
      const d = decks[i];
      this.prefs[d].sourceType = 'preset';
      this.prefs[d].presetId = presetId;
      this.deckSlots[d].sourceType = 'preset';
      this.deckSlots[d].presetId = presetId;
      const accent = getPresetAccentRgb(presetId, d);
      this.deckSlots[d].accentRgb.r = accent.r;
      this.deckSlots[d].accentRgb.g = accent.g;
      this.deckSlots[d].accentRgb.b = accent.b;
      await this.rebuildDeckFromPrefs(d);
    }
    savePrefsToStorage(this.prefs);
  }

  public setMinimalRing(target: JogSkinTarget): void {
    if (this.disposed) return;
    const decks = targetDecks(target);
    for (let i = 0; i < decks.length; i++) {
      const d = decks[i];
      this.prefs[d].sourceType = 'minimal_ring';
      this.deferredByDeck[d] = null;
      this.releaseDeckBitmap(d, false);
      const slot = this.deckSlots[d];
      slot.sourceType = 'minimal_ring';
      slot.resolution = 0;
      slot.ready = true;
      const def = getDefaultAccentForDeck(d);
      slot.accentRgb.r = def.r;
      slot.accentRgb.g = def.g;
      slot.accentRgb.b = def.b;
      this.emitUpdate(d);
    }
    savePrefsToStorage(this.prefs);
  }

  public async applyCustomImage(target: JogSkinTarget, fileOrBlob: Blob): Promise<void> {
    if (this.disposed) return;
    const decks = targetDecks(target);
    const mimeType = fileOrBlob.type || SKIN_JPEG_MIME;

    for (let i = 0; i < decks.length; i++) {
      const d = decks[i];
      const cacheId = makeCustomCacheId(d);
      this.prefs[d].sourceType = 'custom_image';
      this.prefs[d].customCacheId = cacheId;
      this.deckSlots[d].sourceType = 'custom_image';

      if (this.targetResolution === 0) {
        this.releaseDeckBitmap(d, false);
        this.deckSlots[d].resolution = 0;
        this.deckSlots[d].ready = true;
        this.emitUpdate(d);
        continue;
      }

      this.enqueueOrDispatchJob({
        deckId: d,
        cacheId,
        kind: 'decode_blob',
        sourceType: 'custom_image',
        presetId: this.prefs[d].presetId,
        mimeType,
        blob: fileOrBlob,
        persistToCache: true,
      });
    }
    savePrefsToStorage(this.prefs);
  }

  public async applyGallerySkin(target: JogSkinTarget, assetUrl: string): Promise<boolean> {
    if (this.disposed) return false;
    try {
      const resp = await fetchLocalAssetResponse(assetUrl);
      if (!resp || !resp.ok) return false;
      const buf = await resp.arrayBuffer();
      if (!buf || buf.byteLength < 16) return false;
      const blob = new Blob([buf], { type: SKIN_JPEG_MIME });
      await this.applyCustomImage(target, blob);
      return true;
    } catch {
      return false;
    }
  }

  public async setArtworkMode(target: JogSkinTarget): Promise<void> {
    if (this.disposed) return;
    const decks = targetDecks(target);
    for (let i = 0; i < decks.length; i++) {
      const d = decks[i];
      this.prefs[d].sourceType = 'track_artwork';
      this.deckSlots[d].sourceType = 'track_artwork';
      const file = this.artworkFiles[d];
      if (file) {
        await this.extractAndApplyTrackArtwork(d, file);
      } else {
        // Fallback to procedural preset visually while waiting for track artwork
        await this.enqueuePresetJob(d, this.prefs[d].presetId);
      }
    }
    savePrefsToStorage(this.prefs);
  }

  public async resetSkin(target: JogSkinTarget): Promise<void> {
    if (this.disposed) return;
    const decks = targetDecks(target);
    for (let i = 0; i < decks.length; i++) {
      const d = decks[i];
      const prevCustom = this.prefs[d].customCacheId;
      if (prevCustom) {
        try {
          await this.store.delete(prevCustom);
        } catch {
          // ignore delete errors
        }
      }
      this.prefs[d] = {
        sourceType: 'preset',
        presetId: 'CREATOR_PRINT',
        customCacheId: null,
      };
      this.deckSlots[d].sourceType = 'preset';
      this.deckSlots[d].presetId = 'CREATOR_PRINT';
      const accent = getPresetAccentRgb('CREATOR_PRINT', d);
      this.deckSlots[d].accentRgb.r = accent.r;
      this.deckSlots[d].accentRgb.g = accent.g;
      this.deckSlots[d].accentRgb.b = accent.b;
      await this.rebuildDeckFromPrefs(d);
    }
    savePrefsToStorage(this.prefs);
    await this.refreshCacheStats();
  }

  /**
   * Called when a track loads onto a deck.
   * Reads STRICTLY `file.slice(0, MAX_ARTWORK_SCAN_BYTES)` (<= 2 MB), NEVER whole 40-75 MB WAV/FLAC!
   */
  public async handleTrackLoaded(deckId: JogSkinDeckId, file: File): Promise<void> {
    if (this.disposed) return;
    this.artworkFiles[deckId] = file;
    if (this.prefs[deckId].sourceType === 'track_artwork') {
      await this.extractAndApplyTrackArtwork(deckId, file);
    }
  }

  /**
   * Releases track artwork bitmap cleanly on deck unload.
   */
  public handleTrackUnloaded(deckId: JogSkinDeckId): void {
    if (this.disposed) return;
    this.artworkFiles[deckId] = null;
    if (this.prefs[deckId].sourceType === 'track_artwork') {
      this.deferredByDeck[deckId] = null;
      this.releaseDeckBitmap(deckId, false);
      const slot = this.deckSlots[deckId];
      const def = getDefaultAccentForDeck(deckId);
      slot.accentRgb.r = def.r;
      slot.accentRgb.g = def.g;
      slot.accentRgb.b = def.b;
      slot.ready = true;
      this.emitUpdate(deckId);
    }
  }

  // ---- PerformanceGuard Tier Adaptation (with Hysteresis) ----

  public syncPerformanceTier(tier: PerformanceTier, immediate = false): void {
    if (this.disposed) return;
    if (tier === this.currentTier && this.pendingTier === null) return;

    if (immediate || this.tierHysteresisMs <= 0) {
      if (this.tierTimer !== null) {
        clearTimeout(this.tierTimer);
        this.tierTimer = null;
      }
      this.pendingTier = null;
      this.applyTierChange(tier);
      return;
    }

    if (tier === this.currentTier) {
      if (this.tierTimer !== null) {
        clearTimeout(this.tierTimer);
        this.tierTimer = null;
      }
      this.pendingTier = null;
      return;
    }

    if (this.pendingTier === tier) return;
    this.pendingTier = tier;
    if (this.tierTimer !== null) clearTimeout(this.tierTimer);
    this.tierTimer = setTimeout(() => {
      this.tierTimer = null;
      const next = this.pendingTier;
      this.pendingTier = null;
      if (next && !this.disposed) {
        this.applyTierChange(next);
      }
    }, this.tierHysteresisMs);
  }

  private applyTierChange(nextTier: PerformanceTier): void {
    const nextRes = getSkinResolutionForTier(nextTier);
    const changed = nextRes !== this.targetResolution || nextTier !== this.currentTier;
    this.currentTier = nextTier;
    this.targetResolution = nextRes;
    if (!changed) return;

    if (nextRes === 0) {
      // Eco tier: release ALL active raster bitmaps immediately -> 0.00 MB VRAM
      this.deferredByDeck.A = null;
      this.deferredByDeck.B = null;
      this.releaseDeckBitmap('A', false);
      this.releaseDeckBitmap('B', false);
      this.deckSlots.A.resolution = 0;
      this.deckSlots.B.resolution = 0;
      this.deckSlots.A.ready = true;
      this.deckSlots.B.ready = true;
      this.emitUpdate('A');
      this.emitUpdate('B');
      return;
    }

    void this.rebuildDeckFromPrefs('A');
    void this.rebuildDeckFromPrefs('B');
  }

  // ---- AutoMix Critical-Window Deferral (±2.0 s) ----

  public updateAutoMixWindow(fsmState: string, secToCriticalEvent?: number): void {
    if (this.disposed) return;
    const isCritical = isAutoMixCriticalWindow(fsmState, secToCriticalEvent);
    if (isCritical === this.criticalWindowActive) return;
    this.criticalWindowActive = isCritical;
    if (!isCritical) {
      this.flushDeferredJobs();
    }
  }

  private flushDeferredJobs(): void {
    for (const d of ['A', 'B'] as const) {
      const pending = this.deferredByDeck[d];
      if (!pending) continue;
      this.deferredByDeck[d] = null;
      this.dispatchJob(pending);
    }
  }

  // ---- Internal Extraction, Cache & Worker Pipeline ----

  private async extractAndApplyTrackArtwork(deckId: JogSkinDeckId, file: File): Promise<void> {
    if (this.targetResolution === 0) {
      this.releaseDeckBitmap(deckId, false);
      this.deckSlots[deckId].resolution = 0;
      this.deckSlots[deckId].ready = true;
      this.emitUpdate(deckId);
      return;
    }

    try {
      const sliceLen = Math.min(file.size, MAX_ARTWORK_SCAN_BYTES);
      if (sliceLen < 16) {
        await this.enqueuePresetJob(deckId, this.prefs[deckId].presetId);
        return;
      }
      // Strictly slice <= 2 MB header; NEVER calls file.arrayBuffer() on 40-75 MB WAV/FLAC!
      const headerBuf = await file.slice(0, sliceLen).arrayBuffer();
      const extracted = extractEmbeddedArtworkBytes(new Uint8Array(headerBuf));
      if (!extracted) {
        await this.enqueuePresetJob(deckId, this.prefs[deckId].presetId);
        return;
      }
      const copyBuf = extracted.bytes.slice().buffer;
      this.enqueueOrDispatchJob({
        deckId,
        cacheId: `artwork:${deckId}`,
        kind: 'decode_buffer',
        sourceType: 'track_artwork',
        presetId: this.prefs[deckId].presetId,
        mimeType: extracted.mime,
        buffer: copyBuf,
        persistToCache: false,
      });
    } catch {
      await this.enqueuePresetJob(deckId, this.prefs[deckId].presetId);
    }
  }

  private async rebuildDeckFromPrefs(deckId: JogSkinDeckId): Promise<void> {
    const p = this.prefs[deckId];
    if (this.targetResolution === 0 || p.sourceType === 'minimal_ring') {
      this.releaseDeckBitmap(deckId, false);
      this.deckSlots[deckId].sourceType = p.sourceType;
      this.deckSlots[deckId].resolution = 0;
      this.deckSlots[deckId].ready = true;
      this.emitUpdate(deckId);
      return;
    }

    if (p.sourceType === 'custom_image' && p.customCacheId) {
      const cached = await this.safeStoreGet(p.customCacheId);
      if (cached && cached.jpegBuffer instanceof ArrayBuffer) {
        const slot = this.deckSlots[deckId];
        slot.accentRgb.r = cached.accentRgb.r;
        slot.accentRgb.g = cached.accentRgb.g;
        slot.accentRgb.b = cached.accentRgb.b;
        this.enqueueOrDispatchJob({
          deckId,
          cacheId: p.customCacheId,
          kind: 'decode_buffer',
          sourceType: 'custom_image',
          presetId: p.presetId,
          mimeType: SKIN_JPEG_MIME,
          buffer: cached.jpegBuffer,
          persistToCache: cached.resolution !== this.targetResolution,
        });
        return;
      }
    }

    if (p.sourceType === 'track_artwork' && this.artworkFiles[deckId]) {
      await this.extractAndApplyTrackArtwork(deckId, this.artworkFiles[deckId] as File);
      return;
    }

    await this.enqueuePresetJob(deckId, p.presetId);
  }

  public get creatorPrintUsedDropInImage(): boolean {
    return this.creatorPrintUsedImageByDeck.A || this.creatorPrintUsedImageByDeck.B;
  }

  public getCreatorPrintResolvedUrl(deckId: JogSkinDeckId): string | null {
    return this.creatorPrintResolvedUrlByDeck[deckId];
  }

  private isValidImageMagic(bytes: Uint8Array): boolean {
    if (bytes.byteLength < 16) return false;
    // JPEG: FF D8 FF
    if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return true;
    // PNG: 89 50 4E 47 0D 0A 1A 0A
    if (
      bytes[0] === 0x89 &&
      bytes[1] === 0x50 &&
      bytes[2] === 0x4e &&
      bytes[3] === 0x47 &&
      bytes[4] === 0x0d &&
      bytes[5] === 0x0a &&
      bytes[6] === 0x1a &&
      bytes[7] === 0x0a
    ) {
      return true;
    }
    // GIF: 47 49 46
    if (bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46) return true;
    return false;
  }

  private async tryFetchSingleCreatorPrintUrl(
    url: string
  ): Promise<{ buffer: ArrayBuffer; mime: string; url: string } | null> {
    try {
      const res = this.fetchCreatorPrintFn
        ? await this.fetchCreatorPrintFn(url)
        : typeof fetch === 'function' && typeof window !== 'undefined'
          ? await fetchLocalAssetResponse(url)
          : null;
      if (!res) return null;
      // Support Capacitor WKWebView local file status === 0 as well as HTTP 2xx
      if (!res.ok && res.status !== 0) return null;
      const ctype = (res.headers?.get('content-type') ?? '').toLowerCase();
      if (ctype.includes('text/html')) return null;
      const buf = await res.arrayBuffer();
      const bytes = new Uint8Array(buf);
      if (!this.isValidImageMagic(bytes)) return null;
      return {
        buffer: buf,
        mime: detectImageMime(bytes, ctype),
        url,
      };
    } catch {
      return null;
    }
  }

  private tryLoadCreatorPrintAsset(
    deckId: JogSkinDeckId
  ): Promise<{ buffer: ArrayBuffer; mime: string; url: string } | null> {
    const existing = this.creatorPrintProbeByDeck[deckId];
    if (existing) return existing;
    const probe = (async () => {
      const candidates = getCreatorPrintCandidateUrls(deckId);
      for (let i = 0; i < candidates.length; i++) {
        const hit = await this.tryFetchSingleCreatorPrintUrl(candidates[i]);
        if (hit) return hit;
      }
      return null;
    })();
    this.creatorPrintProbeByDeck[deckId] = probe;
    return probe;
  }

  private async enqueuePresetJob(deckId: JogSkinDeckId, presetId: JogSkinPresetId): Promise<void> {
    if (this.targetResolution === 0) {
      this.releaseDeckBitmap(deckId, false);
      this.deckSlots[deckId].resolution = 0;
      this.deckSlots[deckId].ready = true;
      this.emitUpdate(deckId);
      return;
    }

    if (presetId === 'CREATOR_PRINT') {
      const dropIn = await this.tryLoadCreatorPrintAsset(deckId);
      if (dropIn && dropIn.buffer.byteLength >= 16) {
        this.creatorPrintUsedImageByDeck[deckId] = true;
        this.creatorPrintResolvedUrlByDeck[deckId] = dropIn.url;
        this.enqueueOrDispatchJob({
          deckId,
          cacheId: `creator-dropin:${deckId}:${this.targetResolution}`,
          kind: 'decode_buffer',
          sourceType: 'preset',
          presetId: 'CREATOR_PRINT',
          mimeType: dropIn.mime,
          buffer: dropIn.buffer.slice(0),
          persistToCache: true,
        });
        return;
      }
      this.creatorPrintUsedImageByDeck[deckId] = false;
      this.creatorPrintResolvedUrlByDeck[deckId] = null;
    }

    const cacheId = makePresetCacheId(presetId, this.targetResolution, deckId);
    const cached = await this.safeStoreGet(cacheId);
    if (cached && cached.jpegBuffer instanceof ArrayBuffer && cached.resolution === this.targetResolution) {
      this.enqueueOrDispatchJob({
        deckId,
        cacheId,
        kind: 'decode_buffer',
        sourceType: 'preset',
        presetId,
        mimeType: SKIN_JPEG_MIME,
        buffer: cached.jpegBuffer,
        persistToCache: false,
      });
      return;
    }

    this.enqueueOrDispatchJob({
      deckId,
      cacheId,
      kind: 'preset',
      sourceType: 'preset',
      presetId,
      mimeType: SKIN_JPEG_MIME,
      persistToCache: true,
    });
  }

  private enqueueOrDispatchJob(job: PendingJob): void {
    if (this.disposed || this.targetResolution === 0) return;
    if (this.criticalWindowActive) {
      // Coalesce per deck: latest job wins inside ±2.0 s AutoMix critical window
      this.deferredByDeck[job.deckId] = job;
      return;
    }
    this.dispatchJob(job);
  }

  private dispatchJob(job: PendingJob): void {
    if (this.disposed || this.targetResolution === 0) return;
    const reqId = ++this.requestSeq;
    this.latestDeckReq.set(job.deckId, reqId);
    this.deckSlots[job.deckId].ready = false;

    const req: SkinWorkerRequest = {
      requestId: reqId,
      deckId: job.deckId,
      cacheId: job.cacheId,
      kind: job.kind,
      sourceType: job.sourceType,
      presetId: job.presetId,
      targetSize: this.targetResolution as Exclude<JogSkinResolution, 0>,
      mimeType: job.mimeType,
      blob: job.blob,
      buffer: job.buffer,
    };

    const usedWorker = Boolean(this.workerAvailable && this.worker);
    const runPromise = usedWorker
      ? this.sendToWorker(req, job.persistToCache).catch((err) => {
          if (!req.buffer || req.buffer.byteLength > 0) {
            return this.runFallbackDecode(req);
          }
          throw err;
        })
      : this.runFallbackDecode(req);

    void runPromise
      .then((res) => {
        this.handleJobSuccess(res, job.persistToCache);
      })
      .catch(() => {
        this.handleJobFailure(req.deckId, reqId);
      });
  }

  private sendToWorker(
    req: SkinWorkerRequest,
    persistToCache: boolean
  ): Promise<SkinWorkerSuccessResponse> {
    return new Promise<SkinWorkerSuccessResponse>((resolve, reject) => {
      if (!this.worker) {
        reject(new Error('SkinWorker unavailable'));
        return;
      }
      this.inflight.set(req.requestId, {
        deckId: req.deckId,
        cacheId: req.cacheId,
        persistToCache,
        resolve,
        reject,
      });
      const transfer: Transferable[] = [];
      if (req.buffer) transfer.push(req.buffer);
      try {
        this.worker.postMessage(req, transfer);
      } catch (err) {
        this.inflight.delete(req.requestId);
        reject(err instanceof Error ? err : new Error('SkinWorker postMessage failed'));
      }
    });
  }

  private async runFallbackDecode(req: SkinWorkerRequest): Promise<SkinWorkerSuccessResponse> {
    const runtime = this.injectedRuntime ?? this.createMainThreadFallbackRuntime();
    return await processSkinDecodeJob(req, runtime);
  }

  private handleJobSuccess(res: SkinWorkerSuccessResponse, persistToCache: boolean): void {
    const incomingBitmap = res.bitmap as unknown as SkinImageBitmapLike;

    // Discard stale responses or disposed manager immediately to protect VRAM
    if (
      this.disposed ||
      this.targetResolution === 0 ||
      this.latestDeckReq.get(res.deckId) !== res.requestId
    ) {
      this.closeBitmapSafely(incomingBitmap);
      return;
    }

    this.installDeckBitmap(res.deckId, incomingBitmap, res);

    if (persistToCache && res.jpegBuffer instanceof ArrayBuffer) {
      const record: JogSkinCacheRecord = {
        id: res.cacheId,
        sourceType: res.sourceType,
        presetId: res.presetId,
        byteLength: res.byteLength,
        resolution: res.resolution,
        accentRgb: res.accentRgb,
        updatedAt: Date.now(),
        jpegBuffer: res.jpegBuffer,
      };
      void this.saveToStoreWithLruEviction(record);
    }
  }

  private handleJobFailure(deckId: JogSkinDeckId, requestId: number): void {
    if (this.disposed) return;
    if (this.latestDeckReq.get(deckId) !== requestId) return;
    // Evict active bitmap on allocation/decode error and fall back safely to minimal_ring
    this.releaseDeckBitmap(deckId, false);
    const slot = this.deckSlots[deckId];
    slot.sourceType = 'minimal_ring';
    slot.resolution = 0;
    slot.ready = true;
    const def = getDefaultAccentForDeck(deckId);
    slot.accentRgb.r = def.r;
    slot.accentRgb.g = def.g;
    slot.accentRgb.b = def.b;
    this.emitUpdate(deckId);
  }

  private installDeckBitmap(
    deckId: JogSkinDeckId,
    nextBitmap: SkinImageBitmapLike,
    res: SkinWorkerSuccessResponse
  ): void {
    const prev = this.activeBitmaps[deckId];
    if (prev) {
      this.replacedCountVal++;
      this.closeBitmapSafely(prev);
      this.activeBitmaps[deckId] = null;
    }

    // Hard safety guard: never exceed MAX_ACTIVE_SKIN_BITMAPS (2)
    if (this.getActiveBitmapCount() >= MAX_ACTIVE_SKIN_BITMAPS) {
      const other: JogSkinDeckId = deckId === 'A' ? 'B' : 'A';
      if (this.activeBitmaps[other]) {
        this.replacedCountVal++;
        this.releaseDeckBitmap(other, false);
      }
    }

    this.activeBitmaps[deckId] = nextBitmap;
    const slot = this.deckSlots[deckId];
    slot.sourceType = res.sourceType;
    slot.presetId = res.presetId;
    slot.bitmap = nextBitmap as unknown as ImageBitmap;
    slot.resolution = res.resolution;
    slot.accentRgb.r = res.accentRgb.r;
    slot.accentRgb.g = res.accentRgb.g;
    slot.accentRgb.b = res.accentRgb.b;
    slot.ready = true;
    this.emitUpdate(deckId);
  }

  private releaseDeckBitmap(deckId: JogSkinDeckId, countAsReplace: boolean): void {
    const existing = this.activeBitmaps[deckId];
    if (existing) {
      if (countAsReplace) this.replacedCountVal++;
      this.closeBitmapSafely(existing);
      this.activeBitmaps[deckId] = null;
    }
    this.deckSlots[deckId].bitmap = null;
  }

  private closeBitmapSafely(bitmap: SkinImageBitmapLike): void {
    try {
      bitmap.close();
      this.closeCountVal++;
    } catch {
      // ignore already-closed bitmap
    }
  }

  private async safeStoreGet(id: string): Promise<JogSkinCacheRecord | null> {
    try {
      return await this.store.get(id);
    } catch {
      return null;
    }
  }

  private async saveToStoreWithLruEviction(record: JogSkinCacheRecord): Promise<void> {
    try {
      assertArrayBufferPayload(record.jpegBuffer);
      await this.store.put(record);
      await this.refreshCacheStats();
      return;
    } catch (err) {
      if (!isQuotaExceededError(err)) return;
    }

    // QuotaExceededError recovery: evict oldest custom entries (LRU) and retry cleanly
    try {
      const entries = await this.store.listMeta();
      const evictCandidates = entries
        .filter((e) => e.id !== record.id)
        .sort((a, b) => a.updatedAt - b.updatedAt);

      for (let i = 0; i < evictCandidates.length; i++) {
        await this.store.delete(evictCandidates[i].id);
        try {
          await this.store.put(record);
          await this.refreshCacheStats();
          return;
        } catch (retryErr) {
          if (!isQuotaExceededError(retryErr)) return;
        }
      }
    } catch {
      // stay graceful without crashing audio/UI
    }
  }

  private async refreshCacheStats(): Promise<void> {
    try {
      const entries = await this.store.listMeta();
      let bytes = 0;
      for (let i = 0; i < entries.length; i++) {
        bytes += entries[i].byteLength || 0;
      }
      this.cacheEntriesVal = entries.length;
      this.cacheBytesVal = bytes;
    } catch {
      // ignore metadata read failure
    }
  }

  private initWorkerIfSupported(): void {
    if (this.disableWorker || typeof Worker === 'undefined' || typeof OffscreenCanvas === 'undefined') {
      this.workerAvailable = false;
      return;
    }
    try {
      // Keep worker URL inline with Vite's ES worker bundling -> standalone dist/assets/skin.worker-*.js
      const worker = new Worker(new URL('../../workers/skin.worker.ts', import.meta.url), {
        type: 'module',
      });
      worker.onmessage = (event: MessageEvent<SkinWorkerResponse>) => {
        const msg = event.data;
        if (!msg || typeof msg.requestId !== 'number') return;
        const pending = this.inflight.get(msg.requestId);
        if (!pending) {
          if (msg.ok) {
            this.closeBitmapSafely(msg.bitmap as unknown as SkinImageBitmapLike);
          }
          return;
        }
        this.inflight.delete(msg.requestId);
        if (msg.ok) {
          pending.resolve(msg);
        } else {
          pending.reject(new Error(msg.message));
        }
      };
      worker.onerror = () => {
        this.workerAvailable = false;
        for (const [id, pending] of this.inflight) {
          this.inflight.delete(id);
          pending.reject(new Error('SkinWorker runtime error'));
        }
      };
      this.worker = worker;
      this.workerAvailable = true;
    } catch {
      this.workerAvailable = false;
    }
  }

  private createMainThreadFallbackRuntime(): SkinCanvasRuntime {
    const getOrCreateCanvas = (): HTMLCanvasElement => {
      if (!this.fallbackCanvas) {
        if (typeof document === 'undefined') {
          throw new Error('No canvas runtime available.');
        }
        this.fallbackCanvas = document.createElement('canvas');
      }
      return this.fallbackCanvas;
    };

    return {
      acquireCanvas(): SkinCanvasSurfaceLike {
        return getOrCreateCanvas() as unknown as SkinCanvasSurfaceLike;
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

  private emitUpdate(deckId: JogSkinDeckId): void {
    this.onSkinUpdated?.(deckId, this.deckSlots[deckId]);
  }

  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;

    if (this.tierTimer !== null) {
      clearTimeout(this.tierTimer);
      this.tierTimer = null;
    }
    this.pendingTier = null;
    this.deferredByDeck.A = null;
    this.deferredByDeck.B = null;
    this.artworkFiles.A = null;
    this.artworkFiles.B = null;

    for (const [id, pending] of this.inflight) {
      this.inflight.delete(id);
      pending.reject(new Error('JogSkinManager disposed'));
    }

    if (this.worker) {
      this.worker.terminate();
      this.worker = null;
      this.workerAvailable = false;
    }

    this.releaseDeckBitmap('A', false);
    this.releaseDeckBitmap('B', false);

    if (this.fallbackCanvas) {
      this.fallbackCanvas.width = 0;
      this.fallbackCanvas.height = 0;
      this.fallbackCanvas = null;
    }

    if (this.idbStoreRef) {
      this.idbStoreRef.close();
    }
  }
}

export { type JogSkinAccentRgb, type JogSkinCacheRecord };
