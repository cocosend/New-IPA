import {
  LocalCrateItemMeta,
  LocalCrateState,
} from '../types';

const DB_NAME = 'artss_dj_offline_crate_v1';
const DB_VERSION = 1;
const STORE_META = 'meta';
const STORE_BLOBS = 'blobs';

type LocalCrateListener = (state: LocalCrateState) => void;

interface StoredBinaryPayload {
  buffer: ArrayBuffer;
  blobType: string;
}

function makeId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `lc_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
}

function isStoredBinaryPayload(val: unknown): val is StoredBinaryPayload {
  return (
    Boolean(val) &&
    typeof val === 'object' &&
    'buffer' in (val as Record<string, unknown>) &&
    (val as StoredBinaryPayload).buffer instanceof ArrayBuffer
  );
}

/**
 * Offline IndexedDB Track & Mix Crate (iOS Safari / WebKit reliable).
 * Persists uploaded WAV/MP3/FLAC tracks and recorded WAV mixes locally across reloads.
 */
export class LocalCrateService {
  private dbPromise: Promise<IDBDatabase> | null = null;
  private hydratePromise: Promise<void> | null = null;
  private listeners = new Set<LocalCrateListener>();

  public state: LocalCrateState = {
    items: [],
    totalBytes: 0,
    isHydrating: true,
    errorMessage: null,
  };

  constructor() {
    void this.hydrate();
  }

  public subscribe(listener: LocalCrateListener): () => void {
    this.listeners.add(listener);
    listener(this.state);
    return () => this.listeners.delete(listener);
  }

  private notify(): void {
    for (const cb of this.listeners) {
      cb(this.state);
    }
  }

  private openDb(): Promise<IDBDatabase> {
    if (this.dbPromise) return this.dbPromise;
    this.dbPromise = new Promise<IDBDatabase>((resolve, reject) => {
      if (typeof indexedDB === 'undefined') {
        this.dbPromise = null;
        reject(new Error('IndexedDB unavailable'));
        return;
      }
      const req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(STORE_META)) {
          db.createObjectStore(STORE_META, { keyPath: 'id' });
        }
        if (!db.objectStoreNames.contains(STORE_BLOBS)) {
          db.createObjectStore(STORE_BLOBS);
        }
      };
      req.onsuccess = () => {
        const db = req.result;
        db.onversionchange = () => {
          db.close();
          this.dbPromise = null;
        };
        db.onclose = () => {
          this.dbPromise = null;
        };
        resolve(db);
      };
      req.onblocked = () => {
        this.dbPromise = null;
        reject(new Error('IndexedDB blocked by another tab'));
      };
      req.onerror = () => {
        this.dbPromise = null;
        reject(req.error ?? new Error('Failed to open IndexedDB'));
      };
    });
    return this.dbPromise;
  }

  public async hydrate(): Promise<void> {
    if (this.hydratePromise) return this.hydratePromise;
    this.state.isHydrating = true;
    this.hydratePromise = (async () => {
      try {
        const db = await this.openDb();
        const items = await new Promise<LocalCrateItemMeta[]>((resolve, reject) => {
          const tx = db.transaction(STORE_META, 'readonly');
          const req = tx.objectStore(STORE_META).getAll();
          req.onsuccess = () => resolve((req.result as LocalCrateItemMeta[]) ?? []);
          req.onerror = () => reject(req.error);
        });
        items.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
        this.state.items = items;
        this.state.totalBytes = items.reduce((acc, it) => acc + (it.size || 0), 0);
        this.state.errorMessage = null;
      } catch {
        this.state.errorMessage = 'Офлайн-хранилище недоступно';
      } finally {
        this.state.isHydrating = false;
        this.hydratePromise = null;
        this.notify();
      }
    })();
    return this.hydratePromise;
  }

  public async saveTrack(
    file: File,
    meta: { format: string; bpm: number; key: string; duration: number }
  ): Promise<LocalCrateItemMeta | null> {
    const existing = this.state.items.find(
      (it) =>
        it.kind === 'track' &&
        it.name.toLowerCase() === file.name.toLowerCase() &&
        it.size === file.size
    );
    const record: LocalCrateItemMeta = {
      id: existing?.id ?? makeId(),
      kind: 'track',
      name: file.name,
      mimeType: file.type || 'audio/wav',
      format: meta.format || 'AUDIO',
      size: file.size,
      bpm: Number(meta.bpm.toFixed(1)),
      key: meta.key,
      duration: meta.duration,
      createdAt: new Date().toISOString(),
    };
    return this.putRecord(record, file);
  }

  public async updateTrackMetaByFile(
    file: File,
    meta: { format?: string; bpm: number; key: string; duration: number }
  ): Promise<void> {
    const existing = this.state.items.find(
      (it) =>
        it.kind === 'track' &&
        it.name.toLowerCase() === file.name.toLowerCase() &&
        it.size === file.size
    );
    if (!existing) return;

    const nextBpm = Number(meta.bpm.toFixed(1));
    const nextKey = meta.key || existing.key;
    const nextDur = meta.duration || existing.duration;
    const nextFmt = meta.format || existing.format;

    if (
      existing.bpm === nextBpm &&
      existing.key === nextKey &&
      existing.duration === nextDur &&
      existing.format === nextFmt
    ) {
      return;
    }

    const updated: LocalCrateItemMeta = {
      ...existing,
      format: nextFmt,
      bpm: nextBpm,
      key: nextKey,
      duration: nextDur,
    };

    try {
      const db = await this.openDb();
      await new Promise<void>((resolve, reject) => {
        const tx = db.transaction(STORE_META, 'readwrite');
        tx.objectStore(STORE_META).put(updated);
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
      });
      this.state.items = this.state.items.map((it) => (it.id === updated.id ? updated : it));
      this.notify();
    } catch {
      // ignore metadata backfill error
    }
  }

  public async saveMix(
    name: string,
    blob: Blob,
    bpm: number,
    duration: number
  ): Promise<LocalCrateItemMeta | null> {
    const record: LocalCrateItemMeta = {
      id: makeId(),
      kind: 'mix',
      name,
      mimeType: blob.type || 'audio/wav',
      format: 'WAV',
      size: blob.size,
      bpm: Number(bpm.toFixed(1)),
      duration,
      createdAt: new Date().toISOString(),
    };
    return this.putRecord(record, blob);
  }

  private async putRecord(
    record: LocalCrateItemMeta,
    blob: Blob
  ): Promise<LocalCrateItemMeta | null> {
    try {
      const buffer = await blob.arrayBuffer();
      const payload: StoredBinaryPayload = {
        buffer,
        blobType: blob.type || record.mimeType || 'audio/wav',
      };
      const db = await this.openDb();
      await new Promise<void>((resolve, reject) => {
        const tx = db.transaction([STORE_META, STORE_BLOBS], 'readwrite');
        tx.objectStore(STORE_META).put(record);
        tx.objectStore(STORE_BLOBS).put(payload, record.id);
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
      });
      const next = this.state.items.filter((it) => it.id !== record.id);
      next.unshift(record);
      this.state.items = next;
      this.state.totalBytes = next.reduce((acc, it) => acc + (it.size || 0), 0);
      this.state.errorMessage = null;
      this.notify();
      return record;
    } catch (err) {
      const name = err instanceof Error ? err.name : '';
      this.state.errorMessage =
        name === 'QuotaExceededError'
          ? 'Недостаточно места в офлайн-хранилище'
          : 'Ошибка записи в офлайн-хранилище';
      this.notify();
      return null;
    }
  }

  public async getFile(id: string): Promise<File | null> {
    const meta = this.state.items.find((it) => it.id === id);
    if (!meta) return null;
    try {
      const db = await this.openDb();
      const raw = await new Promise<unknown>((resolve, reject) => {
        const tx = db.transaction(STORE_BLOBS, 'readonly');
        const req = tx.objectStore(STORE_BLOBS).get(id);
        req.onsuccess = () => resolve(req.result ?? null);
        req.onerror = () => reject(req.error);
      });
      if (!raw) return null;
      if (isStoredBinaryPayload(raw)) {
        return new File([raw.buffer], meta.name, {
          type: raw.blobType || meta.mimeType || 'audio/wav',
        });
      }
      if (raw instanceof Blob) {
        return new File([raw], meta.name, { type: raw.type || meta.mimeType });
      }
      return null;
    } catch {
      return null;
    }
  }

  public async deleteItem(id: string): Promise<void> {
    try {
      const db = await this.openDb();
      await new Promise<void>((resolve, reject) => {
        const tx = db.transaction([STORE_META, STORE_BLOBS], 'readwrite');
        tx.objectStore(STORE_META).delete(id);
        tx.objectStore(STORE_BLOBS).delete(id);
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
      });
      this.state.items = this.state.items.filter((it) => it.id !== id);
      this.state.totalBytes = this.state.items.reduce((acc, it) => acc + (it.size || 0), 0);
      this.notify();
    } catch {
      // ignore
    }
  }
}
