import {
  BuilderPresetPayload,
  CockpitSessionPayload,
  LocalCrateFilter,
  LocalCrateItemMeta,
  LocalCrateKind,
  LocalCrateState,
} from '../types';

const DB_NAME = 'beatwave_local_crate_v1';
const DB_VERSION = 1;
const STORE_META = 'meta';
const STORE_BLOBS = 'blobs';

type LocalCrateListener = (state: LocalCrateState) => void;

function makeId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `lc_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
}

/**
 * Offline Local Crate backed by native IndexedDB.
 * Stores raw binary audio/video blobs and pattern JSON in a dedicated blob store
 * so metadata listing and search remain instant with zero main-thread stalls.
 */
export class LocalCrateService {
  private dbPromise: Promise<IDBDatabase> | null = null;
  private listeners = new Set<LocalCrateListener>();

  public state: LocalCrateState = {
    items: [],
    totalBytes: 0,
    isHydrating: true,
    filter: 'ALL',
    searchQuery: '',
    statusMessage: 'Offline crate ready — loaded tracks & mixes persist locally.',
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
        reject(new Error('IndexedDB unavailable in this browser context.'));
        return;
      }
      const req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(STORE_META)) {
          const metaStore = db.createObjectStore(STORE_META, { keyPath: 'id' });
          metaStore.createIndex('createdAt', 'createdAt', { unique: false });
          metaStore.createIndex('kind', 'kind', { unique: false });
        }
        if (!db.objectStoreNames.contains(STORE_BLOBS)) {
          db.createObjectStore(STORE_BLOBS);
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () =>
        reject(req.error ?? new Error('Failed to open offline crate database.'));
    });
    return this.dbPromise;
  }

  public async hydrate(): Promise<void> {
    this.state.isHydrating = true;
    this.notify();
    try {
      const db = await this.openDb();
      const items = await new Promise<LocalCrateItemMeta[]>((resolve, reject) => {
        const tx = db.transaction(STORE_META, 'readonly');
        const store = tx.objectStore(STORE_META);
        const req = store.getAll();
        req.onsuccess = () => resolve((req.result as LocalCrateItemMeta[]) ?? []);
        req.onerror = () => reject(req.error);
      });
      items.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
      this.state.items = items;
      this.state.totalBytes = items.reduce((acc, it) => acc + (it.size || 0), 0);
      this.state.errorMessage = null;
      this.state.statusMessage =
        items.length > 0
          ? `${items.length} item${items.length === 1 ? '' : 's'} stored offline in IndexedDB.`
          : 'Offline crate empty — load any MP3, MP4, WAV, or WebM to persist locally.';
    } catch (err) {
      this.state.errorMessage =
        err instanceof Error ? err.message : 'Offline crate unavailable.';
    } finally {
      this.state.isHydrating = false;
      this.notify();
    }
  }

  public setFilter(filter: LocalCrateFilter): void {
    this.state.filter = filter;
    this.notify();
  }

  public setSearchQuery(query: string): void {
    this.state.searchQuery = query;
    this.notify();
  }

  public getFilteredItems(): LocalCrateItemMeta[] {
    const q = this.state.searchQuery.trim().toLowerCase();
    return this.state.items.filter((it) => {
      if (this.state.filter === 'TRACKS' && it.kind !== 'track') return false;
      if (this.state.filter === 'MIXES' && it.kind !== 'mix') return false;
      if (this.state.filter === 'PATTERNS' && it.kind !== 'pattern') return false;
      if (this.state.filter === 'SESSIONS' && it.kind !== 'session') return false;
      if (!q) return true;
      return (
        it.name.toLowerCase().includes(q) ||
        it.format.toLowerCase().includes(q) ||
        (it.key ?? '').toLowerCase().includes(q) ||
        (it.bpm ? String(Math.round(it.bpm)).includes(q) : false)
      );
    });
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
    const id = existing?.id ?? makeId();
    const record: LocalCrateItemMeta = {
      id,
      kind: 'track',
      name: file.name,
      mimeType: file.type || 'audio/mpeg',
      format: meta.format || 'AUDIO',
      size: file.size,
      bpm: Number(meta.bpm.toFixed(1)),
      key: meta.key,
      duration: meta.duration,
      createdAt: new Date().toISOString(),
    };
    return this.putRecord(record, file);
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

  public async savePattern(
    payload: BuilderPresetPayload
  ): Promise<LocalCrateItemMeta | null> {
    const jsonBlob = new Blob([JSON.stringify(payload, null, 2)], {
      type: 'application/json',
    });
    const fileName = payload.name.endsWith('.pattern.json')
      ? payload.name
      : `${payload.name}.pattern.json`;
    const record: LocalCrateItemMeta = {
      id: makeId(),
      kind: 'pattern',
      name: fileName,
      mimeType: 'application/json',
      format: 'JSON',
      size: jsonBlob.size,
      steps: payload.stepCount,
      createdAt: payload.createdAt || new Date().toISOString(),
    };
    return this.putRecord(record, jsonBlob);
  }

  public async saveSession(
    payload: CockpitSessionPayload
  ): Promise<LocalCrateItemMeta | null> {
    const jsonBlob = new Blob([JSON.stringify(payload, null, 2)], {
      type: 'application/json',
    });
    const fileName = payload.name.endsWith('.session.json')
      ? payload.name
      : `${payload.name}.session.json`;
    const record: LocalCrateItemMeta = {
      id: makeId(),
      kind: 'session',
      name: fileName,
      mimeType: 'application/json',
      format: 'SESSION',
      size: jsonBlob.size,
      bpm: Number(payload.decks.A.bpm.toFixed(1)),
      key: `${payload.decks.A.key}/${payload.decks.B.key}`,
      createdAt: payload.createdAt || new Date().toISOString(),
    };
    return this.putRecord(record, jsonBlob);
  }

  private async putRecord(
    record: LocalCrateItemMeta,
    blob: Blob
  ): Promise<LocalCrateItemMeta | null> {
    try {
      const db = await this.openDb();
      await new Promise<void>((resolve, reject) => {
        const tx = db.transaction([STORE_META, STORE_BLOBS], 'readwrite');
        tx.objectStore(STORE_META).put(record);
        tx.objectStore(STORE_BLOBS).put(blob, record.id);
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
        tx.onabort = () =>
          reject(tx.error ?? new Error('Storage quota reached while saving offline.'));
      });
      const next = this.state.items.filter((it) => it.id !== record.id);
      next.unshift(record);
      this.state.items = next;
      this.state.totalBytes = next.reduce((acc, it) => acc + (it.size || 0), 0);
      this.state.errorMessage = null;
      this.state.statusMessage = `Saved "${record.name}" to Offline Crate.`;
      this.notify();
      return record;
    } catch (err) {
      this.state.errorMessage =
        err instanceof Error
          ? err.message
          : 'Could not persist file to offline IndexedDB storage.';
      this.notify();
      return null;
    }
  }

  public async getBlob(id: string): Promise<Blob | null> {
    try {
      const db = await this.openDb();
      return await new Promise<Blob | null>((resolve, reject) => {
        const tx = db.transaction(STORE_BLOBS, 'readonly');
        const req = tx.objectStore(STORE_BLOBS).get(id);
        req.onsuccess = () => resolve((req.result as Blob) ?? null);
        req.onerror = () => reject(req.error);
      });
    } catch {
      return null;
    }
  }

  public async getItemWithBlob(
    id: string
  ): Promise<{ meta: LocalCrateItemMeta; blob: Blob } | null> {
    const meta = this.state.items.find((it) => it.id === id);
    if (!meta) return null;
    const blob = await this.getBlob(id);
    if (!blob) return null;
    return { meta, blob };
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
      const removed = this.state.items.find((it) => it.id === id);
      this.state.items = this.state.items.filter((it) => it.id !== id);
      this.state.totalBytes = this.state.items.reduce(
        (acc, it) => acc + (it.size || 0),
        0
      );
      this.state.errorMessage = null;
      this.state.statusMessage = removed
        ? `Removed "${removed.name}" from Offline Crate.`
        : 'Item removed from Offline Crate.';
      this.notify();
    } catch (err) {
      this.state.errorMessage =
        err instanceof Error ? err.message : 'Failed to delete offline item.';
      this.notify();
    }
  }

  public getItemKindLabel(kind: LocalCrateKind, meta: LocalCrateItemMeta): string {
    if (kind === 'mix') return 'MIX WAV';
    if (kind === 'pattern') return `SEQ ${meta.steps ?? 16}`;
    if (kind === 'session') return 'SESSION';
    return meta.format || 'AUDIO';
  }
}
