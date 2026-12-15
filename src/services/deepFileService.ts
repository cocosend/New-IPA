export interface DeepVaultTrackMeta {
  id: string;
  name: string;
  folder: string;
  sizeBytes: number;
  mimeType: string;
  addedAt: number;
}

interface DeepVaultTrackRecord extends DeepVaultTrackMeta {
  blob: Blob;
}

export interface ArtssProjectSnapshot {
  format: 'artss-dj-project-v1';
  exportedAt: number;
  skin: string;
  jogTheme: string;
  jogColorA: string | null;
  jogColorB: string | null;
  crossfader: number;
  masterGain: number;
  activeFx: string;
  decks: {
    A: {
      title: string;
      bpm: number;
      pitchOffsetPercent: number;
      eqLow: number;
      eqMid: number;
      eqHigh: number;
      filter: number;
      hotCues: Array<number | null>;
    };
    B: {
      title: string;
      bpm: number;
      pitchOffsetPercent: number;
      eqLow: number;
      eqMid: number;
      eqHigh: number;
      filter: number;
      hotCues: Array<number | null>;
    };
  };
}

interface LaunchParamsLike {
  files?: Array<{ kind?: string; name?: string; getFile?: () => Promise<File> }>;
}

interface LaunchQueueLike {
  setConsumer: (consumer: (params: LaunchParamsLike) => void | Promise<void>) => void;
}

const DB_NAME = 'artss-deep-file-vault-v1';
const DB_VERSION = 1;
const STORE_TRACKS = 'tracks';
const AUDIO_EXT_RE = /\.(mp3|wav|wave|flac|ogg|opus|m4a|aac|webm|aiff|aif|mp4|mov)$/i;
const PROJECT_EXT_RE = /\.(artss|artss\.json)$/i;

export const AUDIO_FILE_ACCEPT =
  '.wav,.wave,.mp3,.flac,.m4a,.aac,.ogg,.opus,.aiff,.aif,.mp4,.webm,audio/wav,audio/x-wav,audio/wave,audio/vnd.wave,audio/mpeg,audio/flac,audio/mp4,audio/aac,audio/ogg,audio/aiff,audio/*,.artss';

function inferAudioMime(filename: string, fallbackType: string): string {
  if (fallbackType && fallbackType.startsWith('audio/')) return fallbackType;
  const lower = filename.toLowerCase();
  if (lower.endsWith('.wav') || lower.endsWith('.wave')) return 'audio/wav';
  if (lower.endsWith('.flac')) return 'audio/flac';
  if (lower.endsWith('.m4a') || lower.endsWith('.mp4')) return 'audio/mp4';
  if (lower.endsWith('.aac')) return 'audio/aac';
  if (lower.endsWith('.ogg') || lower.endsWith('.opus')) return 'audio/ogg';
  if (lower.endsWith('.aiff') || lower.endsWith('.aif')) return 'audio/aiff';
  if (lower.endsWith('.webm')) return 'audio/webm';
  return 'audio/mpeg';
}

function isAudioFile(file: File): boolean {
  return file.type.startsWith('audio/') || AUDIO_EXT_RE.test(file.name);
}

export function isArtssProjectFile(file: File): boolean {
  return PROJECT_EXT_RE.test(file.name) || file.name.endsWith('.artss.json');
}

function cleanTrackDisplayName(filename: string): string {
  return filename.replace(/\.[^/.]+$/, '').trim() || filename;
}

export class DeepFileVaultService {
  private dbPromise: Promise<IDBDatabase> | null = null;
  private tracksCache: DeepVaultTrackMeta[] = [];
  private listeners = new Set<(tracks: DeepVaultTrackMeta[]) => void>();
  private launchHooked = false;

  private openDb(): Promise<IDBDatabase> {
    if (this.dbPromise) return this.dbPromise;
    this.dbPromise = new Promise((resolve, reject) => {
      if (typeof indexedDB === 'undefined') {
        reject(new Error('IndexedDB unavailable'));
        return;
      }
      const req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(STORE_TRACKS)) {
          const store = db.createObjectStore(STORE_TRACKS, { keyPath: 'id' });
          store.createIndex('addedAt', 'addedAt', { unique: false });
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error ?? new Error('Failed to open Vault'));
    });
    return this.dbPromise;
  }

  public subscribe(listener: (tracks: DeepVaultTrackMeta[]) => void): () => void {
    this.listeners.add(listener);
    listener(this.tracksCache);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private emit(): void {
    const snap = [...this.tracksCache];
    this.listeners.forEach((fn) => fn(snap));
  }

  public async refreshIndex(): Promise<DeepVaultTrackMeta[]> {
    try {
      const db = await this.openDb();
      const metas = await new Promise<DeepVaultTrackMeta[]>((resolve, reject) => {
        const tx = db.transaction(STORE_TRACKS, 'readonly');
        const store = tx.objectStore(STORE_TRACKS);
        const items: DeepVaultTrackMeta[] = [];
        const cursorReq = store.openCursor();
        cursorReq.onsuccess = () => {
          const cursor = cursorReq.result;
          if (!cursor) {
            items.sort((a, b) => b.addedAt - a.addedAt);
            resolve(items);
            return;
          }
          const rec = cursor.value as DeepVaultTrackRecord;
          items.push({
            id: rec.id,
            name: rec.name,
            folder: rec.folder || 'Local',
            sizeBytes: rec.sizeBytes,
            mimeType: rec.mimeType,
            addedAt: rec.addedAt,
          });
          cursor.continue();
        };
        cursorReq.onerror = () => reject(cursorReq.error);
      });
      this.tracksCache = metas;
      this.emit();
      return metas;
    } catch {
      return this.tracksCache;
    }
  }

  public async saveFiles(files: File[], folderLabel = 'Local Files'): Promise<DeepVaultTrackMeta[]> {
    const audioFiles = files.filter(isAudioFile);
    if (audioFiles.length === 0) return [];
    const saved: DeepVaultTrackMeta[] = [];
    try {
      const db = await this.openDb();
      const now = Date.now();
      for (let i = 0; i < audioFiles.length; i++) {
        const file = audioFiles[i]!;
        const id = `df_${now}_${i}_${Math.random().toString(36).slice(2, 7)}`;
        const record: DeepVaultTrackRecord = {
          id,
          name: cleanTrackDisplayName(file.name),
          folder: folderLabel,
          sizeBytes: file.size,
          mimeType: inferAudioMime(file.name, file.type),
          addedAt: now + i,
          blob: file,
        };
        await new Promise<void>((resolve, reject) => {
          const tx = db.transaction(STORE_TRACKS, 'readwrite');
          tx.objectStore(STORE_TRACKS).put(record);
          tx.oncomplete = () => resolve();
          tx.onerror = () => reject(tx.error);
        });
        saved.push({
          id: record.id,
          name: record.name,
          folder: record.folder,
          sizeBytes: record.sizeBytes,
          mimeType: record.mimeType,
          addedAt: record.addedAt,
        });
      }
      await this.refreshIndex();
    } catch {
      // ignore
    }
    return saved;
  }

  public async getFileById(id: string): Promise<File | null> {
    try {
      const db = await this.openDb();
      const rec = await new Promise<DeepVaultTrackRecord | undefined>((resolve, reject) => {
        const tx = db.transaction(STORE_TRACKS, 'readonly');
        const req = tx.objectStore(STORE_TRACKS).get(id);
        req.onsuccess = () => resolve(req.result as DeepVaultTrackRecord | undefined);
        req.onerror = () => reject(req.error);
      });
      if (!rec || !rec.blob) return null;
      const ext = rec.mimeType.includes('wav')
        ? '.wav'
        : rec.mimeType.includes('flac')
          ? '.flac'
          : rec.mimeType.includes('mp4')
            ? '.m4a'
            : '.mp3';
      const fileName = AUDIO_EXT_RE.test(rec.name) ? rec.name : `${rec.name}${ext}`;
      return new File([rec.blob], fileName, {
        type: rec.mimeType || inferAudioMime(fileName, ''),
        lastModified: rec.addedAt,
      });
    } catch {
      return null;
    }
  }

  public async deleteTrack(id: string): Promise<void> {
    try {
      const db = await this.openDb();
      await new Promise<void>((resolve, reject) => {
        const tx = db.transaction(STORE_TRACKS, 'readwrite');
        tx.objectStore(STORE_TRACKS).delete(id);
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
      });
      await this.refreshIndex();
    } catch {
      // ignore
    }
  }

  public async pickDirectoryDeep(): Promise<{ files: File[]; folderName: string } | null> {
    const win = window as unknown as {
      showDirectoryPicker?: (opts?: { mode?: string }) => Promise<{
        name: string;
        entries: () => AsyncIterable<[string, unknown]>;
      }>;
    };
    if (typeof win.showDirectoryPicker !== 'function') return null;
    const dirHandle = await win.showDirectoryPicker({ mode: 'read' });
    const collected: File[] = [];
    const walk = async (
      handle: { name: string; entries: () => AsyncIterable<[string, unknown]> },
      depth: number
    ): Promise<void> => {
      if (depth > 4 || collected.length >= 160) return;
      for await (const [, entryRaw] of handle.entries()) {
        const entry = entryRaw as {
          kind?: string;
          getFile?: () => Promise<File>;
          entries?: () => AsyncIterable<[string, unknown]>;
          name?: string;
        };
        if (entry.kind === 'file' && typeof entry.getFile === 'function') {
          try {
            const f = await entry.getFile();
            if (isAudioFile(f)) collected.push(f);
          } catch {
            // skip
          }
        } else if (entry.kind === 'directory' && typeof entry.entries === 'function') {
          await walk(entry as { name: string; entries: () => AsyncIterable<[string, unknown]> }, depth + 1);
        }
      }
    };
    await walk(dirHandle, 0);
    return { files: collected, folderName: dirHandle.name };
  }

  public async pickAudioFilesNative(): Promise<File[] | null> {
    const win = window as unknown as {
      showOpenFilePicker?: (opts: unknown) => Promise<Array<{ getFile: () => Promise<File> }>>;
    };
    if (typeof win.showOpenFilePicker !== 'function') return null;
    try {
      const handles = await win.showOpenFilePicker({
        multiple: true,
        excludeAcceptAllOption: false,
        types: [
          {
            description: 'Audio (WAV, MP3, FLAC, M4A, AIFF, OGG) & ARTSS',
            accept: {
              'audio/wav': ['.wav', '.wave'],
              'audio/x-wav': ['.wav'],
              'audio/mpeg': ['.mp3'],
              'audio/flac': ['.flac'],
              'audio/mp4': ['.m4a', '.mp4'],
              'audio/aac': ['.aac'],
              'audio/ogg': ['.ogg', '.opus'],
              'audio/aiff': ['.aiff', '.aif'],
              'audio/webm': ['.webm'],
              'application/json': ['.artss'],
            },
          },
        ],
      });
      const out: File[] = [];
      for (const h of handles) out.push(await h.getFile());
      return out;
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') return [];
      return null;
    }
  }

  public hookLaunchQueue(callbacks: {
    onAudioFiles: (files: File[]) => void | Promise<void>;
    onProjectFile: (project: ArtssProjectSnapshot, fileName: string) => void | Promise<void>;
  }): void {
    if (this.launchHooked || typeof window === 'undefined') return;
    this.launchHooked = true;
    const lq = (window as unknown as { launchQueue?: LaunchQueueLike }).launchQueue;
    if (!lq || typeof lq.setConsumer !== 'function') return;
    lq.setConsumer(async (launchParams) => {
      if (!launchParams?.files || launchParams.files.length === 0) return;
      const audioBatch: File[] = [];
      for (const handle of launchParams.files) {
        if (typeof handle.getFile !== 'function') continue;
        try {
          const file = await handle.getFile();
          if (isArtssProjectFile(file)) {
            const parsed = await this.parseProjectFile(file);
            if (parsed) await callbacks.onProjectFile(parsed, file.name);
          } else if (isAudioFile(file)) {
            audioBatch.push(file);
          }
        } catch {
          // ignore
        }
      }
      if (audioBatch.length > 0) {
        await this.saveFiles(audioBatch, 'OS Files');
        await callbacks.onAudioFiles(audioBatch);
      }
    });
  }

  public async parseProjectFile(file: File): Promise<ArtssProjectSnapshot | null> {
    try {
      const parsed = JSON.parse(await file.text()) as Partial<ArtssProjectSnapshot>;
      if (parsed && parsed.format === 'artss-dj-project-v1' && parsed.decks) {
        return parsed as ArtssProjectSnapshot;
      }
      return null;
    } catch {
      return null;
    }
  }

  public exportProjectFile(snapshot: ArtssProjectSnapshot): void {
    const blob = new Blob([JSON.stringify(snapshot, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const stamp = new Date().toISOString().slice(0, 16).replace(/[:T]/g, '-');
    const a = document.createElement('a');
    a.href = url;
    a.download = `ARTSS-SET-${stamp}.artss`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 4000);
  }
}

export const deepFileVault = new DeepFileVaultService();
