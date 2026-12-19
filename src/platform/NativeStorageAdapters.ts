/**
 * ARTSS DJ CREATOR — Native iOS Storage Adapters (Step 17)
 *
 * Bridges the existing Step 12 & Step 13 extension points directly to
 * `ArtssNativeStoragePlugin.swift` (`Documents/Skins/` & `Documents/Recordings/`):
 * - `createNativeSkinStoreAdapter(plugin)` -> `JogSkinManager.registerNativeSkinStore()`
 * - `createNativeRecorderSinkFactory(plugin)` -> `LiveSetRecorder.registerNativeSinkFactory()`
 *
 * Base64 scope note: strictly used ONLY for small outbound skin JPEGs (11–21 KB)
 * and 250 ms recorder PCM upload chunks (~47–70 KB) over Capacitor bridge (bypassing
 * WKURLSchemeHandler POST httpBody stripping). ZERO base64 exists on WAV read paths.
 */

import {
  MAX_RIFF_DATA_BYTES,
  WAV_HEADER_BYTES,
  computeRecorderDurationSec,
  type RecorderBitDepth,
  type RecorderLimitReason,
} from '../audio/dsp/wavRecorderFormat';
import type { NativeRecorderSinkFactory } from '../audio/LiveSetRecorder';
import type {
  JogSkinCacheMeta,
  JogSkinCacheRecord,
  NativeSkinStoreAdapter,
} from '../ui/skins/jogSkinTypes';
import type {
  RecorderFinalizeResult,
  RecorderSink,
  RecorderSinkOpenMeta,
} from '../workers/recorder.worker';
import type { NativeStoragePluginLike } from './capacitorRuntime';

const BASE64_CHUNK_STEP = 0x8000;

const B64_CHARS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

export function bytesToBase64(bytes: Uint8Array): string {
  if (bytes.byteLength === 0) return '';
  if (typeof btoa === 'function') {
    const parts: string[] = [];
    for (let i = 0; i < bytes.byteLength; i += BASE64_CHUNK_STEP) {
      const slice = bytes.subarray(i, Math.min(bytes.byteLength, i + BASE64_CHUNK_STEP));
      let binary = '';
      for (let j = 0; j < slice.byteLength; j++) {
        binary += String.fromCharCode(slice[j]);
      }
      parts.push(binary);
    }
    return btoa(parts.join(''));
  }
  let out = '';
  const len = bytes.byteLength;
  for (let i = 0; i < len; i += 3) {
    const a = bytes[i];
    const b = i + 1 < len ? bytes[i + 1] : 0;
    const c = i + 2 < len ? bytes[i + 2] : 0;
    const triple = (a << 16) | (b << 8) | c;
    out += B64_CHARS[(triple >>> 18) & 63];
    out += B64_CHARS[(triple >>> 12) & 63];
    out += i + 1 < len ? B64_CHARS[(triple >>> 6) & 63] : '=';
    out += i + 2 < len ? B64_CHARS[triple & 63] : '=';
  }
  return out;
}

export function base64ToArrayBuffer(b64: string): ArrayBuffer {
  if (!b64) return new ArrayBuffer(0);
  if (typeof atob === 'function') {
    const bin = atob(b64);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) {
      out[i] = bin.charCodeAt(i);
    }
    return out.buffer;
  }
  const clean = b64.replace(/=+$/, '');
  const outLen = Math.floor((clean.length * 3) / 4);
  const out = new Uint8Array(outLen);
  let p = 0;
  for (let i = 0; i < clean.length; i += 4) {
    const v0 = B64_CHARS.indexOf(clean[i]);
    const v1 = B64_CHARS.indexOf(clean[i + 1]);
    const v2 = i + 2 < clean.length ? B64_CHARS.indexOf(clean[i + 2]) : 0;
    const v3 = i + 3 < clean.length ? B64_CHARS.indexOf(clean[i + 3]) : 0;
    if (v0 < 0 || v1 < 0) break;
    const triple = (v0 << 18) | (v1 << 12) | (Math.max(0, v2) << 6) | Math.max(0, v3);
    if (p < outLen) out[p++] = (triple >>> 16) & 255;
    if (p < outLen) out[p++] = (triple >>> 8) & 255;
    if (p < outLen) out[p++] = triple & 255;
  }
  return out.buffer;
}

/**
 * Step 13 `NativeSkinStoreAdapter` writing atomic JPEG + JSON into `Documents/Skins/`.
 */
export function createNativeSkinStoreAdapter(
  plugin: NativeStoragePluginLike
): NativeSkinStoreAdapter {
  return {
    backendName: 'native',

    async saveSkin(id: string, jpegBytes: ArrayBuffer, meta: JogSkinCacheMeta): Promise<void> {
      const u8 = new Uint8Array(jpegBytes);
      await plugin.saveSkin({
        key: id,
        jpegBase64: bytesToBase64(u8),
        metaJson: JSON.stringify(meta),
      });
    },

    async loadSkin(id: string): Promise<JogSkinCacheRecord | null> {
      const res = await plugin.loadSkin({ key: id });
      if (!res?.found || !res.jpegBase64 || !res.metaJson) {
        return null;
      }
      let parsed: JogSkinCacheMeta | null = null;
      try {
        parsed = JSON.parse(res.metaJson) as JogSkinCacheMeta;
      } catch {
        return null;
      }
      if (!parsed || typeof parsed.id !== 'string') {
        return null;
      }
      const jpegBuffer = base64ToArrayBuffer(res.jpegBase64);
      return {
        ...parsed,
        byteLength: jpegBuffer.byteLength,
        jpegBuffer,
      };
    },

    async deleteSkin(id: string): Promise<void> {
      await plugin.deleteSkin({ key: id });
    },

    async listSkinIds(): Promise<string[]> {
      const res = await plugin.listSkins();
      return Array.isArray(res?.keys) ? res.keys.filter((k) => typeof k === 'string') : [];
    },
  };
}

/**
 * Step 12 `RecorderSink` streaming 250 ms PCM chunks to `Documents/Recordings/`
 * via Swift `FileHandle` with RIFF header checkpoints every 8 chunks.
 */
class NativeFileHandleRecorderSink implements RecorderSink {
  public readonly backend = 'native' as const;
  public readonly supportsCrashRecovery = true;

  private readonly plugin: NativeStoragePluginLike;
  private sessionId: string | null = null;
  private relativePath = '';
  private fileName = '';
  private sampleRate = 48000;
  private bitDepth: RecorderBitDepth = 16;
  private dataBytesWritten = 0;
  private chunkIndex = 0;
  private closed = false;

  constructor(plugin: NativeStoragePluginLike) {
    this.plugin = plugin;
  }

  public async open(meta: RecorderSinkOpenMeta): Promise<void> {
    this.sampleRate = meta.sampleRate;
    this.bitDepth = meta.bitDepth;
    this.fileName = meta.fileName;
    this.dataBytesWritten = 0;
    this.chunkIndex = 0;
    this.closed = false;

    const opened = await this.plugin.openRecording({
      filename: meta.fileName,
      sampleRate: meta.sampleRate,
      bitDepth: meta.bitDepth,
    });
    this.sessionId = opened.sessionId;
    this.relativePath = opened.relativePath;
  }

  public async writeChunk(bytes: Uint8Array, _frames: number): Promise<void> {
    if (this.closed || !this.sessionId) {
      throw new Error('Native recorder sink is not open');
    }
    if (this.dataBytesWritten + bytes.byteLength > MAX_RIFF_DATA_BYTES) {
      throw new Error('RIFF 4 GiB limit reached');
    }
    const idx = this.chunkIndex++;
    const res = await this.plugin.appendRecordingChunk({
      sessionId: this.sessionId,
      pcmBase64: bytesToBase64(bytes),
      chunkIndex: idx,
    });
    if (typeof res?.dataBytes === 'number' && Number.isFinite(res.dataBytes)) {
      this.dataBytesWritten = res.dataBytes;
    } else {
      this.dataBytesWritten += bytes.byteLength;
    }
  }

  public async checkpoint(_dataBytes: number): Promise<void> {
    // Swift plugin automatically patches RIFF header + synchronize() every 8 chunks.
  }

  public async finalize(
    dataBytes: number,
    limitReason: RecorderLimitReason
  ): Promise<RecorderFinalizeResult> {
    const sid = this.sessionId;
    this.sessionId = null;
    this.closed = true;
    const effectiveDataBytes = Math.max(0, Math.min(MAX_RIFF_DATA_BYTES, dataBytes || this.dataBytesWritten));

    if (sid) {
      try {
        await this.plugin.finalizeRecording({
          sessionId: sid,
          dataBytes: effectiveDataBytes,
        });
      } catch (err) {
        await this.plugin.abortRecording({ sessionId: sid }).catch(() => {});
        throw err;
      }
    }

    return {
      backend: 'native',
      file: null,
      fileName: this.relativePath || this.fileName,
      dataBytes: effectiveDataBytes,
      totalBytes: effectiveDataBytes + WAV_HEADER_BYTES,
      durationSec: computeRecorderDurationSec(effectiveDataBytes, this.sampleRate, this.bitDepth),
      limitReason,
    };
  }

  public async abort(): Promise<void> {
    const sid = this.sessionId;
    this.sessionId = null;
    this.closed = true;
    if (!sid) return;
    try {
      await this.plugin.abortRecording({ sessionId: sid });
    } catch {
      // Safe best-effort cleanup
    }
  }

  public async discardFile(): Promise<void> {
    await this.abort();
  }
}

export function createNativeRecorderSinkFactory(
  plugin: NativeStoragePluginLike
): NativeRecorderSinkFactory {
  return () => new NativeFileHandleRecorderSink(plugin);
}
