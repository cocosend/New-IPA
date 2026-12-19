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
  Plugins?: Readonly<Record<string, unknown>>;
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

export function getCapacitorPlugin<T>(
  pluginName: string,
  cap?: CapacitorRuntimeLike | null
): T | null {
  const rt = cap === undefined ? getCapacitorRuntime() : cap;
  const raw = rt?.Plugins?.[pluginName];
  if (!raw || typeof raw !== 'object') return null;
  return raw as T;
}
