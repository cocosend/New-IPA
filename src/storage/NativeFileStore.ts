/**
 * ARTSS DJ CREATOR — Native iOS Directory.Data File Store (Step 2 of 15)
 *
 * Production iOS persistence architecture:
 * - Stores strictly relative paths (`RelativeMediaPath`) inside Capacitor `Directory.Data`.
 * - Rejects absolute sandbox URIs (`file://`, `capacitor://`, `http://`, leading `/`, `..`)
 *   so records survive Xcode rebuilds & iOS container UUID rotations.
 * - Zero Base64 binary reads: audio & images are read exclusively via
 *   `Filesystem.getUri({ path, directory: 'DATA' })` -> `Capacitor.convertFileSrc(uri)` -> `fetch(url)`.
 * - Zero new npm dependencies: connects through a strictly typed runtime bridge to `window.Capacitor`.
 * - Dependency-injectable `NativeStorageAdapter` for 100% deterministic headless Node tests.
 */

import {
  asRelativeMediaPath,
  type RelativeMediaPath,
  type StoredArtworkRecord,
  type StoredTrackRecord,
} from '../contracts';
import {
  getCapacitorPlugin,
  getCapacitorRuntime,
  isCapacitorNativePlatform,
  type CapacitorBlobWriterPluginLike,
  type CapacitorFilesystemPluginLike,
  type CapacitorPreferencesPluginLike,
  type CapacitorRuntimeLike,
} from '../platform/capacitorRuntime';

export const MAX_ANALYSIS_JSON_BYTES = 512 * 1024; // 512 KiB strict cap for JSON metadata caches
const CHUNKED_BINARY_WRITE_BYTES = 256 * 1024; // 256 KiB chunk ceiling for fallback streaming writes
const SAFE_SEGMENT_RE = /^[a-zA-Z0-9._-]{1,128}$/;

export interface BinaryBlobWriter {
  writeBlob(options: {
    readonly relativePath: RelativeMediaPath;
    readonly directory: 'DATA';
    readonly blob: Blob;
    readonly recursive: boolean;
  }): Promise<void>;
}

export interface NativeStorageAdapter {
  isNativePlatform(): boolean;
  getFileUri(relativePath: RelativeMediaPath): Promise<string>;
  convertFileSrc(fileUri: string): string;
  fetchUrl(url: string, init?: RequestInit): Promise<Response>;
  writeBinaryBlob(relativePath: RelativeMediaPath, blob: Blob, writer?: BinaryBlobWriter): Promise<void>;
  readWebBlob?(relativePath: RelativeMediaPath): Promise<Blob | null>;
  writeUtf8Text(relativePath: RelativeMediaPath, text: string): Promise<void>;
  readUtf8Text?(relativePath: RelativeMediaPath): Promise<string | null>;
  listDirectory(relativeDir: RelativeMediaPath): Promise<readonly string[]>;
  deleteFile(relativePath: RelativeMediaPath): Promise<void>;
  getPreference(key: string): Promise<string | null>;
  setPreference(key: string, value: string): Promise<void>;
  removePreference(key: string): Promise<void>;
}

export interface OrphanPruneReport {
  readonly scannedCount: number;
  readonly deletedPaths: readonly RelativeMediaPath[];
  readonly failedPaths: readonly RelativeMediaPath[];
}

export interface NativeFileStoreOptions {
  readonly adapter?: NativeStorageAdapter;
  readonly defaultBinaryWriter?: BinaryBlobWriter;
}

function uint8ArrayToBase64Chunk(bytes: Uint8Array): string {
  let binary = '';
  const step = 0x8000;
  for (let i = 0; i < bytes.length; i += step) {
    const slice = bytes.subarray(i, Math.min(bytes.length, i + step));
    binary += String.fromCharCode(...slice);
  }
  return btoa(binary);
}

function assertValidSafeId(rawId: string, label: string): string {
  const trimmed = rawId.trim();
  if (
    trimmed.length === 0 ||
    trimmed !== rawId ||
    trimmed === '.' ||
    trimmed === '..' ||
    !SAFE_SEGMENT_RE.test(trimmed)
  ) {
    throw new Error(`Invalid ${label}: "${rawId}"`);
  }
  return trimmed;
}

function utf8ByteLength(text: string): number {
  if (typeof TextEncoder !== 'undefined') {
    return new TextEncoder().encode(text).byteLength;
  }
  return text.length * 2;
}

/**
 * Validates that a track record stores strictly relative paths inside `Directory.Data`.
 */
export function validateStoredTrackRecord(record: StoredTrackRecord): StoredTrackRecord {
  asRelativeMediaPath(record.relativePath);
  if (record.artworkRelativePath !== null) {
    asRelativeMediaPath(record.artworkRelativePath);
  }
  return record;
}

/**
 * Validates that an artwork record stores strictly relative paths inside `Directory.Data`.
 */
export function validateStoredArtworkRecord(record: StoredArtworkRecord): StoredArtworkRecord {
  asRelativeMediaPath(record.relativePath);
  return record;
}

/**
 * Builds a Capacitor-backed `BinaryBlobWriter` that prefers native streaming plugins
 * (e.g. `BlobWriter` / `capacitor-blob-writer`) and falls back to bounded 256 KiB
 * chunked writes via `Filesystem.writeFile` + `Filesystem.appendFile` (never holding a
 * full Base64 string of a 100 MB WAV in JS heap).
 */
export function createCapacitorBinaryBlobWriter(
  cap?: CapacitorRuntimeLike | null
): BinaryBlobWriter {
  return {
    async writeBlob({ relativePath, directory, blob, recursive }): Promise<void> {
      const validPath = asRelativeMediaPath(relativePath);
      const blobWriter = getCapacitorPlugin<CapacitorBlobWriterPluginLike>('BlobWriter', cap);
      if (blobWriter && typeof blobWriter.writeFile === 'function') {
        await blobWriter.writeFile({
          path: validPath,
          directory,
          blob,
          recursive,
          fast_mode: true,
        });
        return;
      }
      if (blobWriter && typeof blobWriter.writeBlob === 'function') {
        await blobWriter.writeBlob({
          path: validPath,
          directory,
          blob,
          recursive,
        });
        return;
      }

      const fsPlugin = getCapacitorPlugin<CapacitorFilesystemPluginLike>('Filesystem', cap);
      if (!fsPlugin) {
        throw new Error('Capacitor Filesystem plugin is unavailable for binary write');
      }

      const totalSize = blob.size;
      if (totalSize === 0) {
        await fsPlugin.writeFile({
          path: validPath,
          data: '',
          directory,
          recursive,
        });
        return;
      }

      let offset = 0;
      while (offset < totalSize) {
        const end = Math.min(totalSize, offset + CHUNKED_BINARY_WRITE_BYTES);
        const chunkBuf = await blob.slice(offset, end).arrayBuffer();
        const encoded = uint8ArrayToBase64Chunk(new Uint8Array(chunkBuf));
        if (offset === 0) {
          await fsPlugin.writeFile({
            path: validPath,
            data: encoded,
            directory,
            recursive,
          });
        } else if (typeof fsPlugin.appendFile === 'function') {
          await fsPlugin.appendFile({
            path: validPath,
            data: encoded,
            directory,
          });
        } else {
          throw new Error(
            'Capacitor Filesystem.appendFile is unavailable; install a streaming BinaryBlobWriter plugin'
          );
        }
        offset = end;
      }
    },
  };
}

/**
 * Runtime Capacitor native adapter bound to `window.Capacitor` (`Plugins.Filesystem`,
 * `Plugins.Preferences`, optional `Plugins.BlobWriter`, and `Capacitor.convertFileSrc`).
 * Zero npm imports required so `bun.lock` stays untouched.
 */
export function createCapacitorNativeStorageAdapter(options?: {
  readonly capacitor?: CapacitorRuntimeLike | null;
  readonly fetchImpl?: (input: string, init?: RequestInit) => Promise<Response>;
  readonly defaultWriter?: BinaryBlobWriter;
}): NativeStorageAdapter {
  const resolveCap = (): CapacitorRuntimeLike | null =>
    options?.capacitor !== undefined ? options.capacitor : getCapacitorRuntime();

  const resolveFs = (): CapacitorFilesystemPluginLike => {
    const fsPlugin = getCapacitorPlugin<CapacitorFilesystemPluginLike>('Filesystem', resolveCap());
    if (!fsPlugin) {
      throw new Error('Capacitor Filesystem plugin is not registered on window.Capacitor.Plugins');
    }
    return fsPlugin;
  };

  const resolvePrefs = (): CapacitorPreferencesPluginLike => {
    const prefs = getCapacitorPlugin<CapacitorPreferencesPluginLike>('Preferences', resolveCap());
    if (!prefs) {
      throw new Error('Capacitor Preferences plugin is not registered on window.Capacitor.Plugins');
    }
    return prefs;
  };

  const fetchImpl =
    options?.fetchImpl ??
    ((input: string, init?: RequestInit) => {
      if (typeof globalThis.fetch !== 'function') {
        return Promise.reject(new Error('Global fetch is unavailable'));
      }
      return globalThis.fetch(input, init);
    });

  const fallbackWriter = options?.defaultWriter ?? createCapacitorBinaryBlobWriter(resolveCap());

  return {
    isNativePlatform(): boolean {
      return isCapacitorNativePlatform(resolveCap());
    },

    async getFileUri(relativePath: RelativeMediaPath): Promise<string> {
      const validPath = asRelativeMediaPath(relativePath);
      const fsPlugin = resolveFs();
      const result = await fsPlugin.getUri({
        path: validPath,
        directory: 'DATA',
      });
      if (!result || typeof result.uri !== 'string' || result.uri.length === 0) {
        throw new Error(`Capacitor Filesystem.getUri returned empty URI for ${validPath}`);
      }
      return result.uri;
    },

    convertFileSrc(fileUri: string): string {
      const cap = resolveCap();
      if (!cap || typeof cap.convertFileSrc !== 'function') {
        throw new Error('Capacitor.convertFileSrc is unavailable on native runtime');
      }
      return cap.convertFileSrc(fileUri);
    },

    fetchUrl(url: string, init?: RequestInit): Promise<Response> {
      return fetchImpl(url, init);
    },

    async writeBinaryBlob(
      relativePath: RelativeMediaPath,
      blob: Blob,
      writer?: BinaryBlobWriter
    ): Promise<void> {
      const validPath = asRelativeMediaPath(relativePath);
      const activeWriter = writer ?? fallbackWriter;
      await activeWriter.writeBlob({
        relativePath: validPath,
        directory: 'DATA',
        blob,
        recursive: true,
      });
    },

    async writeUtf8Text(relativePath: RelativeMediaPath, text: string): Promise<void> {
      const validPath = asRelativeMediaPath(relativePath);
      const fsPlugin = resolveFs();
      await fsPlugin.writeFile({
        path: validPath,
        data: text,
        directory: 'DATA',
        encoding: 'utf8',
        recursive: true,
      });
    },

    async listDirectory(relativeDir: RelativeMediaPath): Promise<readonly string[]> {
      const validDir = asRelativeMediaPath(relativeDir);
      const fsPlugin = resolveFs();
      try {
        const res = await fsPlugin.readdir({
          path: validDir,
          directory: 'DATA',
        });
        const entries = res?.files ?? [];
        const names: string[] = [];
        for (let i = 0; i < entries.length; i++) {
          const item = entries[i];
          if (typeof item === 'string') {
            if (item.length > 0) names.push(item);
          } else if (item && typeof item.name === 'string' && item.name.length > 0) {
            if (item.type === undefined || item.type === 'file') {
              names.push(item.name);
            }
          }
        }
        return names;
      } catch {
        return [];
      }
    },

    async deleteFile(relativePath: RelativeMediaPath): Promise<void> {
      const validPath = asRelativeMediaPath(relativePath);
      const fsPlugin = resolveFs();
      await fsPlugin.deleteFile({
        path: validPath,
        directory: 'DATA',
      });
    },

    async getPreference(key: string): Promise<string | null> {
      const prefs = resolvePrefs();
      const res = await prefs.get({ key });
      return typeof res?.value === 'string' ? res.value : null;
    },

    async setPreference(key: string, value: string): Promise<void> {
      const prefs = resolvePrefs();
      await prefs.set({ key, value });
    },

    async removePreference(key: string): Promise<void> {
      const prefs = resolvePrefs();
      await prefs.remove({ key });
    },
  };
}

interface OpfsWritableLike {
  write(data: Blob | string): Promise<void>;
  close(): Promise<void>;
}

interface OpfsFileHandleLike {
  readonly kind: 'file';
  readonly name: string;
  getFile(): Promise<File>;
  createWritable(): Promise<OpfsWritableLike>;
}

interface OpfsDirectoryHandleLike {
  readonly kind: 'directory';
  readonly name: string;
  getDirectoryHandle(name: string, options?: { create?: boolean }): Promise<OpfsDirectoryHandleLike>;
  getFileHandle(name: string, options?: { create?: boolean }): Promise<OpfsFileHandleLike>;
  removeEntry(name: string): Promise<void>;
  values(): AsyncIterableIterator<OpfsFileHandleLike | OpfsDirectoryHandleLike>;
}

async function getOpfsRoot(): Promise<OpfsDirectoryHandleLike | null> {
  if (typeof navigator === 'undefined') return null;
  const storage = (navigator as unknown as {
    storage?: { getDirectory?: () => Promise<OpfsDirectoryHandleLike> };
  }).storage;
  if (!storage || typeof storage.getDirectory !== 'function') return null;
  try {
    return await storage.getDirectory();
  } catch {
    return null;
  }
}

async function resolveOpfsParentDir(
  root: OpfsDirectoryHandleLike,
  segments: readonly string[],
  create: boolean
): Promise<OpfsDirectoryHandleLike | null> {
  let current = root;
  for (let i = 0; i < segments.length - 1; i++) {
    const seg = segments[i];
    if (!seg) return null;
    try {
      current = await current.getDirectoryHandle(seg, { create });
    } catch {
      return null;
    }
  }
  return current;
}

/**
 * Desktop Web / Headless fallback adapter backed by OPFS when available, or clean
 * in-memory Blobs + `localStorage` fallback (strictly for web development/testing).
 */
export function createWebFallbackStorageAdapter(options?: {
  readonly useOpfs?: boolean;
  readonly storagePrefix?: string;
}): NativeStorageAdapter {
  const useOpfs = options?.useOpfs ?? true;
  const storagePrefix = options?.storagePrefix ?? 'artss_pref_v2:';
  const memoryFiles = new Map<string, Blob>();
  const memoryPrefs = new Map<string, string>();

  const readBlobInternal = async (relativePath: RelativeMediaPath): Promise<Blob | null> => {
    const validPath = asRelativeMediaPath(relativePath);
    if (useOpfs) {
      const root = await getOpfsRoot();
      if (root) {
        const segments = validPath.split('/');
        const parent = await resolveOpfsParentDir(root, segments, false);
        const fileName = segments[segments.length - 1];
        if (parent && fileName) {
          try {
            const fh = await parent.getFileHandle(fileName, { create: false });
            return await fh.getFile();
          } catch {
            // Fall through to memory map
          }
        }
      }
    }
    return memoryFiles.get(validPath) ?? null;
  };

  const writeBlobInternal = async (relativePath: RelativeMediaPath, blob: Blob): Promise<void> => {
    const validPath = asRelativeMediaPath(relativePath);
    if (useOpfs) {
      const root = await getOpfsRoot();
      if (root) {
        const segments = validPath.split('/');
        const parent = await resolveOpfsParentDir(root, segments, true);
        const fileName = segments[segments.length - 1];
        if (parent && fileName) {
          try {
            const fh = await parent.getFileHandle(fileName, { create: true });
            const writable = await fh.createWritable();
            await writable.write(blob);
            await writable.close();
            return;
          } catch {
            // Fall back to memory map when OPFS write is restricted
          }
        }
      }
    }
    memoryFiles.set(validPath, blob);
  };

  return {
    isNativePlatform(): boolean {
      return false;
    },

    async getFileUri(relativePath: RelativeMediaPath): Promise<string> {
      const validPath = asRelativeMediaPath(relativePath);
      return `web-data:///${validPath}`;
    },

    convertFileSrc(fileUri: string): string {
      return fileUri;
    },

    async fetchUrl(url: string, init?: RequestInit): Promise<Response> {
      if (typeof globalThis.fetch === 'function') {
        return globalThis.fetch(url, init);
      }
      return new Response(null, { status: 404 });
    },

    async writeBinaryBlob(
      relativePath: RelativeMediaPath,
      blob: Blob,
      writer?: BinaryBlobWriter
    ): Promise<void> {
      const validPath = asRelativeMediaPath(relativePath);
      if (writer) {
        await writer.writeBlob({
          relativePath: validPath,
          directory: 'DATA',
          blob,
          recursive: true,
        });
        return;
      }
      await writeBlobInternal(validPath, blob);
    },

    async readWebBlob(relativePath: RelativeMediaPath): Promise<Blob | null> {
      const blob = await readBlobInternal(relativePath);
      if (!blob) return null;
      // Keep virtual URL map bounded only when explicitly resolved
      return blob;
    },

    async writeUtf8Text(relativePath: RelativeMediaPath, text: string): Promise<void> {
      const blob = new Blob([text], { type: 'application/json;charset=utf-8' });
      await writeBlobInternal(relativePath, blob);
    },

    async readUtf8Text(relativePath: RelativeMediaPath): Promise<string | null> {
      const blob = await readBlobInternal(relativePath);
      if (!blob) return null;
      return await blob.text();
    },

    async listDirectory(relativeDir: RelativeMediaPath): Promise<readonly string[]> {
      const validDir = asRelativeMediaPath(relativeDir);
      const found = new Set<string>();

      if (useOpfs) {
        const root = await getOpfsRoot();
        if (root) {
          const segments = validDir.split('/');
          let dir: OpfsDirectoryHandleLike | null = root;
          for (let i = 0; i < segments.length; i++) {
            const seg = segments[i];
            if (!seg || !dir) {
              dir = null;
              break;
            }
            try {
              dir = await dir.getDirectoryHandle(seg, { create: false });
            } catch {
              dir = null;
              break;
            }
          }
          if (dir) {
            try {
              for await (const entry of dir.values()) {
                if (entry.kind === 'file') {
                  found.add(entry.name);
                }
              }
            } catch {
              // Ignore OPFS iteration error
            }
          }
        }
      }

      const prefix = `${validDir}/`;
      for (const key of memoryFiles.keys()) {
        if (key.startsWith(prefix)) {
          const rest = key.slice(prefix.length);
          if (rest.length > 0 && !rest.includes('/')) {
            found.add(rest);
          }
        }
      }

      return Array.from(found).sort();
    },

    async deleteFile(relativePath: RelativeMediaPath): Promise<void> {
      const validPath = asRelativeMediaPath(relativePath);
      memoryFiles.delete(validPath);
      if (useOpfs) {
        const root = await getOpfsRoot();
        if (root) {
          const segments = validPath.split('/');
          const parent = await resolveOpfsParentDir(root, segments, false);
          const fileName = segments[segments.length - 1];
          if (parent && fileName) {
            try {
              await parent.removeEntry(fileName);
            } catch {
              // Ignore missing entry
            }
          }
        }
      }
    },

    async getPreference(key: string): Promise<string | null> {
      const fullKey = `${storagePrefix}${key}`;
      if (typeof window !== 'undefined' && typeof window.localStorage !== 'undefined') {
        try {
          return window.localStorage.getItem(fullKey);
        } catch {
          return memoryPrefs.get(fullKey) ?? null;
        }
      }
      return memoryPrefs.get(fullKey) ?? null;
    },

    async setPreference(key: string, value: string): Promise<void> {
      const fullKey = `${storagePrefix}${key}`;
      if (typeof window !== 'undefined' && typeof window.localStorage !== 'undefined') {
        try {
          window.localStorage.setItem(fullKey, value);
          return;
        } catch {
          // Fall through to in-memory preference map
        }
      }
      memoryPrefs.set(fullKey, value);
    },

    async removePreference(key: string): Promise<void> {
      const fullKey = `${storagePrefix}${key}`;
      memoryPrefs.delete(fullKey);
      if (typeof window !== 'undefined' && typeof window.localStorage !== 'undefined') {
        try {
          window.localStorage.removeItem(fullKey);
        } catch {
          // Ignore storage error
        }
      }
    },
  };
}

export function createDefaultNativeStorageAdapter(): NativeStorageAdapter {
  if (isCapacitorNativePlatform()) {
    return createCapacitorNativeStorageAdapter();
  }
  return createWebFallbackStorageAdapter();
}

/**
 * Production native file store backed by Capacitor `Directory.Data`.
 *
 * Guarantees:
 * 1. Only `RelativeMediaPath` values are accepted or stored.
 * 2. Playback URLs are NEVER cached across runs — always resolved freshly via
 *    `getFileUri` + `convertFileSrc` on native iOS so Xcode UUID rotations never break playback.
 * 3. Zero Base64 reads for binary media — `readAsArrayBuffer` and `readAsBlob` stream strictly
 *    through `resolvePlaybackUrl(path)` -> `fetch(url)` on native iOS.
 */
export class NativeFileStore {
  private readonly adapter: NativeStorageAdapter;
  private readonly defaultBinaryWriter?: BinaryBlobWriter;

  constructor(options?: NativeFileStoreOptions) {
    this.adapter = options?.adapter ?? createDefaultNativeStorageAdapter();
    this.defaultBinaryWriter = options?.defaultBinaryWriter;
  }

  public isNativePlatform(): boolean {
    return this.adapter.isNativePlatform();
  }

  /**
   * Resolves a fresh playback/fetch URL for a relative path inside `Directory.Data`.
   * Absolute sandbox URIs are NEVER persisted or cached across calls.
   */
  public async resolvePlaybackUrl(relativePath: RelativeMediaPath): Promise<string> {
    const validPath = asRelativeMediaPath(relativePath);
    if (this.adapter.isNativePlatform()) {
      const freshUri = await this.adapter.getFileUri(validPath);
      return this.adapter.convertFileSrc(freshUri);
    }
    if (this.adapter.readWebBlob && typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function') {
      const blob = await this.adapter.readWebBlob(validPath);
      if (blob) {
        return URL.createObjectURL(blob);
      }
    }
    const uri = await this.adapter.getFileUri(validPath);
    return this.adapter.convertFileSrc(uri);
  }

  /**
   * Reads a binary media file (WAV/FLAC/MP3/JPEG/PNG) as an `ArrayBuffer`.
   * On native iOS, streams strictly through `resolvePlaybackUrl` -> `fetch(url)` -> `arrayBuffer()`.
   * Zero Base64 decoding!
   */
  public async readAsArrayBuffer(relativePath: RelativeMediaPath): Promise<ArrayBuffer> {
    const validPath = asRelativeMediaPath(relativePath);
    if (!this.adapter.isNativePlatform() && this.adapter.readWebBlob) {
      const blob = await this.adapter.readWebBlob(validPath);
      if (!blob) {
        throw new Error(`File not found in web storage: ${validPath}`);
      }
      return await blob.arrayBuffer();
    }

    const playbackUrl = await this.resolvePlaybackUrl(validPath);
    const response = await this.adapter.fetchUrl(playbackUrl);
    if (!response.ok) {
      throw new Error(`Failed to fetch media ArrayBuffer (${response.status}): ${validPath}`);
    }
    return await response.arrayBuffer();
  }

  /**
   * Reads a binary media file as a `Blob`.
   * On native iOS, streams strictly through `resolvePlaybackUrl` -> `fetch(url)` -> `blob()`.
   * Zero Base64 decoding!
   */
  public async readAsBlob(relativePath: RelativeMediaPath): Promise<Blob> {
    const validPath = asRelativeMediaPath(relativePath);
    if (!this.adapter.isNativePlatform() && this.adapter.readWebBlob) {
      const blob = await this.adapter.readWebBlob(validPath);
      if (!blob) {
        throw new Error(`File not found in web storage: ${validPath}`);
      }
      return blob;
    }

    const playbackUrl = await this.resolvePlaybackUrl(validPath);
    const response = await this.adapter.fetchUrl(playbackUrl);
    if (!response.ok) {
      throw new Error(`Failed to fetch media Blob (${response.status}): ${validPath}`);
    }
    return await response.blob();
  }

  /**
   * Writes a binary `Blob` to a strictly relative path inside `Directory.Data`.
   */
  public async writeBinaryFile(
    relativePath: RelativeMediaPath,
    blob: Blob,
    writer?: BinaryBlobWriter
  ): Promise<RelativeMediaPath> {
    const validPath = asRelativeMediaPath(relativePath);
    await this.adapter.writeBinaryBlob(validPath, blob, writer ?? this.defaultBinaryWriter);
    return validPath;
  }

  /**
   * Persists a compact MIR analysis JSON payload (`< 512 KiB`) under `analysis/<trackId>.json`.
   */
  public async saveAnalysisJson<T>(trackId: string, payload: T): Promise<RelativeMediaPath> {
    const safeId = assertValidSafeId(trackId, 'trackId');
    const relPath = asRelativeMediaPath(`analysis/${safeId}.json`);
    const serialized = JSON.stringify(payload);
    if (typeof serialized !== 'string') {
      throw new Error(`Analysis payload for "${safeId}" is not JSON-serializable`);
    }
    const byteLength = utf8ByteLength(serialized);
    if (byteLength > MAX_ANALYSIS_JSON_BYTES) {
      throw new Error(
        `Analysis JSON payload for "${safeId}" exceeds ${MAX_ANALYSIS_JSON_BYTES} bytes (${byteLength} bytes)`
      );
    }
    await this.adapter.writeUtf8Text(relPath, serialized);
    return relPath;
  }

  /**
   * Loads a compact MIR analysis JSON payload (`< 512 KiB`) from `analysis/<trackId>.json`.
   * On native iOS, streams via `resolvePlaybackUrl` -> `fetch(url)` -> `text()` (zero Base64).
   */
  public async loadAnalysisJson<T>(trackId: string): Promise<T | null> {
    const safeId = assertValidSafeId(trackId, 'trackId');
    const relPath = asRelativeMediaPath(`analysis/${safeId}.json`);

    let rawText: string | null = null;
    if (!this.adapter.isNativePlatform() && this.adapter.readUtf8Text) {
      rawText = await this.adapter.readUtf8Text(relPath);
    } else {
      try {
        const url = await this.resolvePlaybackUrl(relPath);
        const response = await this.adapter.fetchUrl(url);
        if (!response.ok) return null;
        rawText = await response.text();
      } catch {
        return null;
      }
    }

    if (rawText === null || rawText.length === 0) return null;
    if (utf8ByteLength(rawText) > MAX_ANALYSIS_JSON_BYTES) {
      return null;
    }

    try {
      return JSON.parse(rawText) as T;
    } catch {
      return null;
    }
  }

  /**
   * Saves a small JSON preference or library index via native Capacitor Preferences
   * (with safe `localStorage` fallback strictly on Web).
   */
  public async saveJsonPreference<T>(key: string, value: T): Promise<void> {
    const trimmedKey = key.trim();
    if (trimmedKey.length === 0) {
      throw new Error('Preference key must be non-empty');
    }
    const serialized = JSON.stringify(value);
    if (typeof serialized !== 'string') {
      throw new Error(`Preference "${trimmedKey}" value is not JSON-serializable`);
    }
    await this.adapter.setPreference(trimmedKey, serialized);
  }

  /**
   * Loads a JSON preference or library index. Returns `null` if missing or malformed.
   */
  public async loadJsonPreference<T>(key: string): Promise<T | null> {
    const trimmedKey = key.trim();
    if (trimmedKey.length === 0) {
      throw new Error('Preference key must be non-empty');
    }
    const raw = await this.adapter.getPreference(trimmedKey);
    if (raw === null || raw.length === 0) return null;
    try {
      return JSON.parse(raw) as T;
    } catch {
      return null;
    }
  }

  public async removePreference(key: string): Promise<void> {
    const trimmedKey = key.trim();
    if (trimmedKey.length === 0) {
      throw new Error('Preference key must be non-empty');
    }
    await this.adapter.removePreference(trimmedKey);
  }

  /**
   * Validates and persists a list of `StoredTrackRecord` items to Preferences,
   * rejecting any record with non-relative `file://` or `capacitor://` paths.
   */
  public async saveTrackRecordsIndex(
    key: string,
    records: readonly StoredTrackRecord[]
  ): Promise<void> {
    for (let i = 0; i < records.length; i++) {
      const rec = records[i];
      if (rec) validateStoredTrackRecord(rec);
    }
    await this.saveJsonPreference(key, records);
  }

  /**
   * Validates and persists a list of `StoredArtworkRecord` items to Preferences.
   */
  public async saveArtworkRecordsIndex(
    key: string,
    records: readonly StoredArtworkRecord[]
  ): Promise<void> {
    for (let i = 0; i < records.length; i++) {
      const rec = records[i];
      if (rec) validateStoredArtworkRecord(rec);
    }
    await this.saveJsonPreference(key, records);
  }

  /**
   * Scans `analysis/` and `artwork/` subdirectories inside `Directory.Data` and safely
   * deletes orphaned artifacts not referenced in `validRelativePaths`.
   */
  public async verifyAndPruneOrphans(
    validRelativePaths: ReadonlySet<string>,
    directories: readonly RelativeMediaPath[] = [
      asRelativeMediaPath('analysis'),
      asRelativeMediaPath('artwork'),
    ]
  ): Promise<OrphanPruneReport> {
    const normalizedValid = new Set<string>();
    for (const candidate of validRelativePaths) {
      normalizedValid.add(asRelativeMediaPath(candidate));
    }

    let scannedCount = 0;
    const deletedPaths: RelativeMediaPath[] = [];
    const failedPaths: RelativeMediaPath[] = [];

    for (let d = 0; d < directories.length; d++) {
      const dir = directories[d];
      if (!dir) continue;
      const validDir = asRelativeMediaPath(dir);
      const entries = await this.adapter.listDirectory(validDir);

      for (let i = 0; i < entries.length; i++) {
        const entryName = entries[i];
        if (!entryName || entryName === '.' || entryName === '..') continue;
        let fullRel: RelativeMediaPath;
        try {
          fullRel = asRelativeMediaPath(`${validDir}/${entryName}`);
        } catch {
          continue;
        }
        scannedCount += 1;
        if (!normalizedValid.has(fullRel)) {
          try {
            await this.adapter.deleteFile(fullRel);
            deletedPaths.push(fullRel);
          } catch {
            failedPaths.push(fullRel);
          }
        }
      }
    }

    return {
      scannedCount,
      deletedPaths,
      failedPaths,
    };
  }
}
