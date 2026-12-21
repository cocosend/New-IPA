/**
 * ARTSS DJ CREATOR — Zero-Dependency Capacitor Runtime Accessor (Step 16)
 *
 * Works identically under Capacitor 8.5+ and Capacitor 9.2.0 without inflating
 * the Web/iOS JS bundle or breaking frozen `bun.lock` installs.
 */

export interface CapacitorPluginListenerHandle {
  remove: () => Promise<void> | void;
}

export interface CapacitorRuntimeLike {
  isNativePlatform?: () => boolean;
  getPlatform?: () => string;
  convertFileSrc?: (filePath: string) => string;
  Plugins?: Readonly<Record<string, unknown>>;
}

export interface CapacitorFilesystemReaddirEntry {
  readonly name: string;
  readonly type?: 'file' | 'directory';
  readonly size?: number;
}

export interface CapacitorFilesystemPluginLike {
  getUri(options: {
    readonly path: string;
    readonly directory: 'DATA';
  }): Promise<{ readonly uri: string }>;
  writeFile(options: {
    readonly path: string;
    readonly data: string;
    readonly directory: 'DATA';
    readonly encoding?: 'utf8';
    readonly recursive?: boolean;
  }): Promise<{ readonly uri?: string }>;
  appendFile?(options: {
    readonly path: string;
    readonly data: string;
    readonly directory: 'DATA';
    readonly encoding?: 'utf8';
  }): Promise<void>;
  deleteFile(options: {
    readonly path: string;
    readonly directory: 'DATA';
  }): Promise<void>;
  readdir(options: {
    readonly path: string;
    readonly directory: 'DATA';
  }): Promise<{ readonly files: ReadonlyArray<string | CapacitorFilesystemReaddirEntry> }>;
  mkdir?(options: {
    readonly path: string;
    readonly directory: 'DATA';
    readonly recursive?: boolean;
  }): Promise<void>;
}

export interface CapacitorPreferencesPluginLike {
  get(options: { readonly key: string }): Promise<{ readonly value: string | null }>;
  set(options: { readonly key: string; readonly value: string }): Promise<void>;
  remove(options: { readonly key: string }): Promise<void>;
}

export interface CapacitorBlobWriterPluginLike {
  writeFile?(options: {
    readonly path: string;
    readonly directory: 'DATA';
    readonly blob: Blob;
    readonly recursive?: boolean;
    readonly fast_mode?: boolean;
  }): Promise<{ readonly uri?: string }>;
  writeBlob?(options: {
    readonly path: string;
    readonly directory: 'DATA';
    readonly blob: Blob;
    readonly recursive?: boolean;
  }): Promise<{ readonly uri?: string }>;
}

export interface NativeAudioSessionPluginLike {
  parkAmbient(): Promise<{ state?: string; active?: boolean; token?: number }>;
  beginPlayback(): Promise<{ state?: string; active?: boolean; token?: number }>;
  pausePlayback(options: {
    inBackground: boolean;
  }): Promise<{ state?: string; active?: boolean; token?: number }>;
  getStatus(): Promise<{ state?: string; active?: boolean; category?: string; token?: number }>;
  addListener?(
    eventName: 'interruption',
    listener: (payload: { type?: string; shouldResume?: boolean }) => void
  ): Promise<CapacitorPluginListenerHandle> | CapacitorPluginListenerHandle;
  addListener?(
    eventName: 'routeChange',
    listener: (payload: { reason?: string; shouldPause?: boolean }) => void
  ): Promise<CapacitorPluginListenerHandle> | CapacitorPluginListenerHandle;
  addListener?(
    eventName: 'mediaServicesReset',
    listener: (payload: Record<string, never>) => void
  ): Promise<CapacitorPluginListenerHandle> | CapacitorPluginListenerHandle;
}

export interface NativeHapticsPluginLike {
  prepare(options: { style: string }): Promise<void>;
  impact(options: { style: string }): Promise<void>;
  isSupported(): Promise<{ supported?: boolean }>;
}

export type CapacitorHapticsImpactStyle = 'HEAVY' | 'MEDIUM' | 'LIGHT';

export interface CapacitorHapticsPluginLike {
  impact(options: { readonly style: CapacitorHapticsImpactStyle }): Promise<void> | void;
  selectionStart(): Promise<void> | void;
  selectionChanged(): Promise<void> | void;
  selectionEnd(): Promise<void> | void;
}

/**
 * Runtime accessor for `@capacitor/haptics` (`window.Capacitor?.Plugins?.Haptics`)
 * with zero static npm imports so `package.json` / `bun.lock` remain untouched.
 */
export function getNativeHapticsPlugin(
  cap?: CapacitorRuntimeLike | null
): CapacitorHapticsPluginLike | null {
  const raw = getCapacitorPlugin<Partial<CapacitorHapticsPluginLike>>('Haptics', cap);
  if (
    !raw ||
    typeof raw.impact !== 'function' ||
    typeof raw.selectionStart !== 'function' ||
    typeof raw.selectionChanged !== 'function' ||
    typeof raw.selectionEnd !== 'function'
  ) {
    return null;
  }
  return raw as CapacitorHapticsPluginLike;
}

export interface NativeCrateTrackItem {
  readonly id: string;
  readonly name: string;
  readonly sizeBytes: number;
  readonly mimeType: string;
  readonly mtimeMs: number;
  readonly streamUrl: string;
}

export interface NativeCrateFolderResult {
  readonly cancelled?: boolean;
  readonly linked?: boolean;
  readonly folderName?: string;
  readonly tracks?: ReadonlyArray<NativeCrateTrackItem>;
}

export interface NativeLocalCratePluginLike {
  pickCrateFolder(): Promise<NativeCrateFolderResult>;
  restoreCrateFolder(): Promise<NativeCrateFolderResult>;
  listCrateTracks(): Promise<NativeCrateFolderResult>;
}

export interface NativeStoragePluginLike {
  saveSkin(options: {
    key: string;
    jpegBase64: string;
    metaJson: string;
  }): Promise<{ ok?: boolean; key?: string; byteLength?: number; skinUrl?: string }>;
  loadSkin(options: {
    key: string;
  }): Promise<{ found?: boolean; key?: string; jpegBase64?: string; metaJson?: string; skinUrl?: string }>;
  deleteSkin(options: { key: string }): Promise<{ ok?: boolean }>;
  listSkins(): Promise<{ keys?: string[] }>;
  openRecording(options: {
    filename: string;
    sampleRate: number;
    bitDepth: number;
  }): Promise<{ sessionId: string; relativePath: string }>;
  appendRecordingChunk(options: {
    sessionId: string;
    pcmBase64: string;
    chunkIndex: number;
  }): Promise<{ ok?: boolean; dataBytes?: number; checkpointed?: boolean }>;
  finalizeRecording(options: {
    sessionId: string;
    dataBytes: number;
  }): Promise<{ ok?: boolean; relativePath?: string; bytesWritten?: number; dataBytes?: number }>;
  abortRecording(options: { sessionId: string }): Promise<{ ok?: boolean }>;
  saveSession(options: { json: string }): Promise<{ ok?: boolean; bytes?: number }>;
  loadSession(): Promise<{ found?: boolean; json?: string }>;
}

export function getCapacitorRuntime(): CapacitorRuntimeLike | null {
  if (typeof window === 'undefined') return null;
  const w = window as unknown as { Capacitor?: CapacitorRuntimeLike };
  return w.Capacitor ?? null;
}

export function isCapacitorNativePlatform(cap?: CapacitorRuntimeLike | null): boolean {
  const rt = cap === undefined ? getCapacitorRuntime() : cap;
  if (!rt || typeof rt.isNativePlatform !== 'function') return false;
  try {
    return Boolean(rt.isNativePlatform());
  } catch {
    return false;
  }
}

export function getCapacitorPlatform(cap?: CapacitorRuntimeLike | null): string {
  const rt = cap === undefined ? getCapacitorRuntime() : cap;
  if (!rt || typeof rt.getPlatform !== 'function') return 'web';
  try {
    return rt.getPlatform() || 'web';
  } catch {
    return 'web';
  }
}

export function isNativeIosCapacitor(cap?: CapacitorRuntimeLike | null): boolean {
  return isCapacitorNativePlatform(cap) && getCapacitorPlatform(cap) === 'ios';
}

export interface CapacitorAppState {
  readonly isActive: boolean;
}

export interface CapacitorAppPluginLike {
  addListener(
    eventName: 'appStateChange',
    listenerFunc: (state: CapacitorAppState) => void
  ): Promise<CapacitorPluginListenerHandle> | CapacitorPluginListenerHandle;
}

export function getCapacitorPlugin<T>(
  pluginName: string,
  cap?: CapacitorRuntimeLike | null
): T | null {
  const rt = cap === undefined ? getCapacitorRuntime() : cap;
  const raw = rt?.Plugins?.[pluginName];
  if (!raw || typeof raw !== 'object') return null;
  return raw as T;
}

function isPromiseLikeHandle(
  value: Promise<CapacitorPluginListenerHandle> | CapacitorPluginListenerHandle
): value is Promise<CapacitorPluginListenerHandle> {
  return typeof (value as Promise<CapacitorPluginListenerHandle>).then === 'function';
}

/**
 * Subscribes to Capacitor `App.addListener('appStateChange', ...)` strictly via the
 * runtime bridge (`window.Capacitor.Plugins.App`) with zero npm dependency imports.
 * Safely handles both synchronous and Promise-based listener handles, including the
 * race condition where unsubscribe is invoked before the registration Promise resolves.
 */
export function subscribeNativeAppStateChange(
  onChange: (isActive: boolean) => void,
  cap?: CapacitorRuntimeLike | null
): () => void {
  const appPlugin = getCapacitorPlugin<CapacitorAppPluginLike>('App', cap);
  if (!appPlugin || typeof appPlugin.addListener !== 'function') {
    return () => {};
  }

  let disposed = false;
  let resolvedHandle: CapacitorPluginListenerHandle | null = null;

  const removeHandleSafely = (handle: CapacitorPluginListenerHandle | null): void => {
    if (!handle || typeof handle.remove !== 'function') return;
    try {
      const res = handle.remove();
      if (res && typeof (res as Promise<void>).catch === 'function') {
        void (res as Promise<void>).catch(() => {});
      }
    } catch {
      // Best-effort native bridge cleanup
    }
  };

  try {
    const registration = appPlugin.addListener('appStateChange', (state: CapacitorAppState) => {
      if (disposed) return;
      onChange(Boolean(state?.isActive));
    });

    if (isPromiseLikeHandle(registration)) {
      registration
        .then((handle) => {
          if (disposed) {
            removeHandleSafely(handle);
            return;
          }
          resolvedHandle = handle;
        })
        .catch(() => {
          // Ignore native plugin listener registration failures gracefully
        });
    } else {
      resolvedHandle = registration;
    }
  } catch {
    return () => {};
  }

  return () => {
    if (disposed) return;
    disposed = true;
    const handle = resolvedHandle;
    resolvedHandle = null;
    removeHandleSafely(handle);
  };
}
