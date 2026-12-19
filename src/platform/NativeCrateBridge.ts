/**
 * ARTSS DJ CREATOR — Zero-Base64 Local Crate Bridge (Step 17)
 *
 * Wraps Capacitor `ArtssLocalCrate` (`LocalCratePlugin.swift`) exposing linked
 * `a-Shell` / Files folders via `artss-crate://track/<id>` URLs.
 *
 * Audio Read Invariant:
 * - Strictly ZERO base64 / `atob` on audio reads.
 * - Uses `fetchLocalAssetResponse` (`status === 0` safe) + `StreamingWavDecoder`
 *   with <= 4 MB Range chunks / `ReadableStream`.
 * - Zero-throw web fallback returning empty/unlinked state outside native iOS.
 */

import {
  STREAM_CHUNK_BYTES,
  fetchLocalAssetResponse,
  isLocalAssetResponseOk,
  streamingWavDecoder,
  type AudioBufferFactoryLike,
  type CopyToChannelTarget,
  type StreamingWavDecodeResult,
} from '../audio/dsp/StreamingWavDecoder';
import {
  getCapacitorPlugin,
  isNativeIosCapacitor,
  type CapacitorRuntimeLike,
  type NativeCrateTrackItem,
  type NativeLocalCratePluginLike,
} from './capacitorRuntime';

export interface NativeCrateDiagnostics {
  readonly crateFolderLinked: boolean;
  readonly crateTrackCount: number;
  readonly folderName: string;
}

export interface NativeCrateBridgeOptions {
  readonly isNativeIos?: boolean;
  readonly plugin?: NativeLocalCratePluginLike | null;
  readonly capacitor?: CapacitorRuntimeLike | null;
  readonly onTracksUpdated?: (folderName: string, tracks: ReadonlyArray<NativeCrateTrackItem>) => void;
}

export class NativeCrateBridge {
  private readonly isNativeIos: boolean;
  private readonly plugin: NativeLocalCratePluginLike | null;
  private readonly onTracksUpdated?: (folderName: string, tracks: ReadonlyArray<NativeCrateTrackItem>) => void;

  private linkedVal = false;
  private folderNameVal = '';
  private tracksVal: NativeCrateTrackItem[] = [];
  private disposed = false;

  constructor(options: NativeCrateBridgeOptions = {}) {
    this.isNativeIos = options.isNativeIos ?? isNativeIosCapacitor(options.capacitor);
    this.plugin =
      options.plugin !== undefined
        ? options.plugin
        : this.isNativeIos
          ? getCapacitorPlugin<NativeLocalCratePluginLike>('ArtssLocalCrate', options.capacitor)
          : null;
    this.onTracksUpdated = options.onTracksUpdated;
  }

  public get isAvailable(): boolean {
    return this.isNativeIos && this.plugin !== null;
  }

  public get isLinked(): boolean {
    return this.linkedVal;
  }

  public get folderName(): string {
    return this.folderNameVal;
  }

  public get tracks(): ReadonlyArray<NativeCrateTrackItem> {
    return this.tracksVal;
  }

  public getDiagnostics(): NativeCrateDiagnostics {
    return {
      crateFolderLinked: this.linkedVal,
      crateTrackCount: this.tracksVal.length,
      folderName: this.folderNameVal,
    };
  }

  private applyResult(
    linked: boolean,
    folderName: string,
    tracks: ReadonlyArray<NativeCrateTrackItem> | undefined
  ): NativeCrateTrackItem[] {
    const clean: NativeCrateTrackItem[] = [];
    if (Array.isArray(tracks)) {
      for (let i = 0; i < tracks.length; i++) {
        const t = tracks[i];
        if (!t || typeof t.id !== 'string' || typeof t.streamUrl !== 'string') continue;
        clean.push({
          id: t.id,
          name: t.name || t.id,
          sizeBytes: Number.isFinite(t.sizeBytes) && t.sizeBytes >= 0 ? t.sizeBytes : 0,
          mimeType: t.mimeType || 'audio/wav',
          mtimeMs: Number.isFinite(t.mtimeMs) ? t.mtimeMs : 0,
          streamUrl: t.streamUrl,
        });
      }
    }
    this.linkedVal = linked;
    this.folderNameVal = folderName;
    this.tracksVal = clean;
    this.onTracksUpdated?.(this.folderNameVal, this.tracksVal);
    return this.tracksVal;
  }

  public async pickCrateFolder(): Promise<{
    cancelled: boolean;
    folderName: string;
    tracks: ReadonlyArray<NativeCrateTrackItem>;
  }> {
    if (this.disposed || !this.isAvailable || !this.plugin) {
      return { cancelled: true, folderName: '', tracks: [] };
    }
    try {
      const res = await this.plugin.pickCrateFolder();
      if (res.cancelled) {
        return { cancelled: true, folderName: this.folderNameVal, tracks: this.tracksVal };
      }
      const next = this.applyResult(Boolean(res.linked), res.folderName ?? '', res.tracks);
      return { cancelled: false, folderName: this.folderNameVal, tracks: next };
    } catch {
      return { cancelled: true, folderName: this.folderNameVal, tracks: this.tracksVal };
    }
  }

  public async restoreCrateFolder(): Promise<ReadonlyArray<NativeCrateTrackItem>> {
    if (this.disposed || !this.isAvailable || !this.plugin) {
      return [];
    }
    try {
      const res = await this.plugin.restoreCrateFolder();
      return this.applyResult(Boolean(res.linked), res.folderName ?? '', res.tracks);
    } catch {
      return this.tracksVal;
    }
  }

  public async listCrateTracks(): Promise<ReadonlyArray<NativeCrateTrackItem>> {
    if (this.disposed || !this.isAvailable || !this.plugin) {
      return [];
    }
    try {
      const res = await this.plugin.listCrateTracks();
      return this.applyResult(Boolean(res.linked), res.folderName ?? '', res.tracks);
    } catch {
      return this.tracksVal;
    }
  }

  /**
   * Streams an `artss-crate://track/<id>` WAV strictly without base64:
   * - Prefers `ReadableStream` via `fetchLocalAssetResponse`.
   * - Supports bounded <= 4 MB Range-chunk streaming helper when `totalBytes` is known.
   */
  public async streamWavFromCrateUrl<T extends CopyToChannelTarget>(
    url: string,
    factory: AudioBufferFactoryLike<T>,
    options: {
      readonly totalBytes?: number;
      readonly extractAnalysisMono?: boolean;
      readonly fetchImpl?: typeof fetch;
    } = {}
  ): Promise<StreamingWavDecodeResult<T> | null> {
    if (this.disposed || !url.startsWith('artss-crate://')) {
      return null;
    }

    const doFetch = options.fetchImpl ?? fetch;
    const res = options.fetchImpl ? await doFetch(url) : await fetchLocalAssetResponse(url);
    if (!isLocalAssetResponseOk(res)) {
      throw new Error(`Crate stream failed (${res.status}): ${url}`);
    }

    const clHeader = res.headers?.get('content-length');
    const parsedLen = clHeader ? Number.parseInt(clHeader, 10) : NaN;
    const totalBytes =
      options.totalBytes && options.totalBytes > 0
        ? options.totalBytes
        : Number.isFinite(parsedLen) && parsedLen > 0
          ? parsedLen
          : undefined;

    if (res.body) {
      return streamingWavDecoder.decodeReadableStream(res.body, factory, {
        totalBytes,
        extractAnalysisMono: options.extractAnalysisMono,
      });
    }

    // Fallback: explicit <= 4 MB Range reads streamed into ReadableStream (still 0 base64)
    if (totalBytes && totalBytes > 0) {
      let cursor = 0;
      const rangeStream = new ReadableStream<Uint8Array>({
        pull: async (controller) => {
          if (cursor >= totalBytes) {
            controller.close();
            return;
          }
          const end = Math.min(totalBytes - 1, cursor + STREAM_CHUNK_BYTES - 1);
          const partRes = await doFetch(url, {
            headers: { Range: `bytes=${cursor}-${end}` },
          });
          if (!isLocalAssetResponseOk(partRes)) {
            controller.error(new Error(`Range read failed (${partRes.status})`));
            return;
          }
          const bytes = new Uint8Array(await partRes.arrayBuffer());
          if (bytes.byteLength === 0) {
            controller.close();
            return;
          }
          cursor += bytes.byteLength;
          controller.enqueue(bytes);
        },
      });
      return streamingWavDecoder.decodeReadableStream(rangeStream, factory, {
        totalBytes,
        extractAnalysisMono: options.extractAnalysisMono,
      });
    }

    const blob = await res.blob();
    return streamingWavDecoder.decodeBlob(blob, factory, {
      extractAnalysisMono: options.extractAnalysisMono,
    });
  }

  public dispose(): void {
    this.disposed = true;
    this.tracksVal = [];
  }
}
