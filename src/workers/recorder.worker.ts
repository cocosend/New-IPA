/**
 * ARTSS DJ CREATOR — Dedicated Lossless Set Recorder Worker (Step 12)
 *
 * Receives 16/24-bit LE stereo PCM chunks directly from `SetRecorderWorklet` over a dedicated
 * `MessageChannel` (`MessagePort`) — completely off the main UI thread.
 *
 * Storage Backends (`RecorderSink`):
 * 1. `OpfsRecorderSink` (Primary on Web / iOS Safari / Capacitor):
 *    - Synchronous `FileSystemSyncAccessHandle` inside Dedicated Worker (no `mode` arg for Safari).
 *    - Reserves 44-byte RIFF/WAVE header, appends chunks at `{ at: 44 + dataBytes }`.
 *    - Checkpoints RIFF header sizes + `flush()` every 8 chunks (~2.0 s) for crash recovery.
 *    - Guaranteed `flush()` + `close()` inside `try / finally` (zero leaked exclusive locks).
 *    - Calls `fileHandle.getFile()` STRICTLY AFTER `accessHandle.close()`.
 *    - Deletes temporary file via `removeEntry()` immediately after export/discard (quota hygiene).
 * 2. `ChunkedBlobRecorderSink` (Automatic fallback for Safari Private Mode / missing OPFS):
 *    - Accumulates chunk copies up to safe RAM limit (128 MB), auto-finalizes before OOM.
 * 3. `NativeRecorderSink` injection point (Step 17 hook via `LiveSetRecorder`).
 */

import {
  MAX_RIFF_DATA_BYTES,
  RECORDER_CHECKPOINT_INTERVAL_CHUNKS,
  RECORDER_FALLBACK_MAX_RAM_BYTES,
  RECORDER_TEMP_FILE_PREFIX,
  RECORDER_TEMP_FILE_SUFFIX,
  WAV_HEADER_BYTES,
  buildWavHeader,
  computeRecorderBlockAlign,
  computeRecorderDurationSec,
  formatRecorderTempFilename,
  parseWavHeader,
  patchWavHeaderSizes,
  type RecorderBackendKind,
  type RecorderBitDepth,
  type RecorderLimitReason,
} from '../audio/dsp/wavRecorderFormat';
import type { SetRecorderChunkPacket } from '../audio/worklets/setRecorder.worklet';

export interface RecorderSinkOpenMeta {
  readonly sampleRate: number;
  readonly bitDepth: RecorderBitDepth;
  readonly fileName: string;
}

export interface RecorderFinalizeResult {
  readonly backend: RecorderBackendKind;
  readonly file: File | Blob | null;
  readonly fileName: string;
  readonly dataBytes: number;
  readonly totalBytes: number;
  readonly durationSec: number;
  readonly limitReason: RecorderLimitReason;
}

export interface RecoveredRecordingInfo {
  readonly fileName: string;
  readonly sampleRate: number;
  readonly bitDepth: RecorderBitDepth;
  readonly dataBytes: number;
  readonly totalBytes: number;
  readonly durationSec: number;
}

/**
 * Abstract storage backend implemented by OPFS, Blob fallback, and (in Step 17)
 * Swift `Documents/Recordings/` `FileHandle` via `NativeRecorderSink`.
 */
export interface RecorderSink {
  readonly backend: RecorderBackendKind;
  readonly supportsCrashRecovery: boolean;
  open(meta: RecorderSinkOpenMeta): Promise<void>;
  writeChunk(bytes: Uint8Array, frames: number): Promise<void>;
  checkpoint(dataBytes: number): Promise<void>;
  finalize(dataBytes: number, limitReason: RecorderLimitReason): Promise<RecorderFinalizeResult>;
  abort(): Promise<void>;
  discardFile(): Promise<void>;
}

/**
 * Minimal typed subset of OPFS interfaces for strict TS & deterministic mock testing.
 */
export interface OpfsSyncAccessHandleLike {
  write(buffer: BufferSource | Uint8Array, options?: { at?: number }): number;
  flush(): void;
  close(): void;
  getSize(): number;
  truncate?(newSize: number): void;
}

export interface OpfsFileHandleLike {
  readonly name: string;
  createSyncAccessHandle(): Promise<OpfsSyncAccessHandleLike>;
  getFile(): Promise<File>;
}

export interface OpfsDirectoryHandleLike {
  getFileHandle(name: string, options?: { create?: boolean }): Promise<OpfsFileHandleLike>;
  removeEntry(name: string): Promise<void>;
  entries(): AsyncIterable<[string, { readonly kind: 'file' | 'directory'; readonly name: string }]>;
}

export interface OpfsStorageProvider {
  getDirectory(): Promise<OpfsDirectoryHandleLike>;
}

function getDefaultOpfsProvider(): OpfsStorageProvider | null {
  if (typeof navigator === 'undefined' || !navigator.storage) return null;
  const st = navigator.storage as StorageManager & {
    getDirectory?: () => Promise<FileSystemDirectoryHandle>;
  };
  if (typeof st.getDirectory !== 'function') return null;
  return {
    getDirectory: async () =>
      (await st.getDirectory!()) as unknown as OpfsDirectoryHandleLike,
  };
}

function isQuotaError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const e = err as { name?: string; message?: string };
  return (
    e.name === 'QuotaExceededError' ||
    e.name === 'NS_ERROR_DOM_QUOTA_REACHED' ||
    (typeof e.message === 'string' && /quota/i.test(e.message))
  );
}

/**
 * Primary production sink using OPFS `FileSystemSyncAccessHandle`.
 */
export class OpfsRecorderSink implements RecorderSink {
  public readonly backend: RecorderBackendKind = 'opfs';
  public readonly supportsCrashRecovery = true;

  private readonly provider: OpfsStorageProvider;
  private dirHandle: OpfsDirectoryHandleLike | null = null;
  private fileHandle: OpfsFileHandleLike | null = null;
  private accessHandle: OpfsSyncAccessHandleLike | null = null;
  private fileName = '';
  private sampleRate = 48000;
  private bitDepth: RecorderBitDepth = 16;
  private dataBytes = 0;
  private readonly header44 = new Uint8Array(WAV_HEADER_BYTES);
  private lastCloseSucceeded = false;

  constructor(provider: OpfsStorageProvider) {
    this.provider = provider;
  }

  public isHandleOpen(): boolean {
    return this.accessHandle !== null;
  }

  public getActiveFileName(): string {
    return this.fileName;
  }

  public async open(meta: RecorderSinkOpenMeta): Promise<void> {
    this.sampleRate = meta.sampleRate;
    this.bitDepth = meta.bitDepth;
    this.fileName = meta.fileName;
    this.dataBytes = 0;
    this.lastCloseSucceeded = false;

    const dir = await this.provider.getDirectory();
    const fh = await dir.getFileHandle(meta.fileName, { create: true });
    // Strictly omit non-standard `mode` option for full iOS Safari 15.2–18+ compatibility
    const handle = await fh.createSyncAccessHandle();

    try {
      buildWavHeader(this.header44, this.sampleRate, this.bitDepth, 0);
      handle.write(this.header44, { at: 0 });
      handle.flush();
      this.dirHandle = dir;
      this.fileHandle = fh;
      this.accessHandle = handle;
    } catch (err) {
      try {
        handle.close();
      } catch {
        // ignore close error during failed open
      }
      this.accessHandle = null;
      throw err;
    }
  }

  public async writeChunk(bytes: Uint8Array, _frames: number): Promise<void> {
    const handle = this.accessHandle;
    if (!handle) {
      throw new Error('OPFS access handle is not open');
    }
    const writeAt = WAV_HEADER_BYTES + this.dataBytes;
    const written = handle.write(bytes, { at: writeAt });
    this.dataBytes += written > 0 ? written : bytes.byteLength;
  }

  public async checkpoint(dataBytes: number): Promise<void> {
    const handle = this.accessHandle;
    if (!handle) return;
    const safeBytes = Math.min(MAX_RIFF_DATA_BYTES, Math.max(0, Math.floor(dataBytes)));
    patchWavHeaderSizes(this.header44, safeBytes);
    handle.write(this.header44, { at: 0 });
    handle.flush();
  }

  private closeHandleSafely(finalDataBytes: number | null): void {
    const handle = this.accessHandle;
    if (!handle) {
      this.lastCloseSucceeded = true;
      return;
    }
    try {
      if (finalDataBytes !== null) {
        const safeBytes = Math.min(MAX_RIFF_DATA_BYTES, Math.max(0, Math.floor(finalDataBytes)));
        patchWavHeaderSizes(this.header44, safeBytes);
        try {
          handle.write(this.header44, { at: 0 });
        } catch {
          // ignore if disk quota exhausted while patching header
        }
      }
      try {
        handle.flush();
      } catch {
        // ignore flush error prior to mandatory close()
      }
    } finally {
      try {
        handle.close();
      } finally {
        this.accessHandle = null;
        this.lastCloseSucceeded = true;
      }
    }
  }

  public async finalize(
    dataBytes: number,
    limitReason: RecorderLimitReason
  ): Promise<RecorderFinalizeResult> {
    const safeBytes = Math.min(
      MAX_RIFF_DATA_BYTES,
      Math.max(0, Math.floor(Number.isFinite(dataBytes) ? dataBytes : this.dataBytes))
    );

    // 1. Update 44-byte RIFF header, flush() and ALWAYS close() inside try/finally
    this.closeHandleSafely(safeBytes);

    // 2. STRICTLY AFTER close(): read finalized File handle without locking issues
    let file: File | null = null;
    if (this.lastCloseSucceeded && this.fileHandle) {
      try {
        file = await this.fileHandle.getFile();
      } catch {
        file = null;
      }
    }

    const totalBytes = file ? file.size : WAV_HEADER_BYTES + safeBytes;
    return {
      backend: this.backend,
      file,
      fileName: this.fileName,
      dataBytes: safeBytes,
      totalBytes,
      durationSec: computeRecorderDurationSec(safeBytes, this.sampleRate, this.bitDepth),
      limitReason,
    };
  }

  public async abort(): Promise<void> {
    this.closeHandleSafely(this.dataBytes > 0 ? this.dataBytes : null);
    await this.discardFile();
  }

  public async discardFile(): Promise<void> {
    const name = this.fileName;
    const dir = this.dirHandle;
    if (this.accessHandle) {
      this.closeHandleSafely(null);
    }
    this.fileHandle = null;
    this.fileName = '';
    this.dataBytes = 0;
    if (dir && name) {
      try {
        await dir.removeEntry(name);
      } catch {
        // File may already be deleted
      }
    }
  }
}

/**
 * Automatic RAM-bounded fallback sink when OPFS is unavailable (e.g. Safari Private Mode).
 */
export class ChunkedBlobRecorderSink implements RecorderSink {
  public readonly backend: RecorderBackendKind = 'blob-fallback';
  public readonly supportsCrashRecovery = false;

  private readonly maxRamBytes: number;
  private chunks: Uint8Array[] = [];
  private dataBytes = 0;
  private fileName = '';
  private sampleRate = 48000;
  private bitDepth: RecorderBitDepth = 16;

  constructor(maxRamBytes = RECORDER_FALLBACK_MAX_RAM_BYTES) {
    this.maxRamBytes = maxRamBytes;
  }

  public getMaxRamBytes(): number {
    return this.maxRamBytes;
  }

  public async open(meta: RecorderSinkOpenMeta): Promise<void> {
    this.chunks = [];
    this.dataBytes = 0;
    this.fileName = meta.fileName;
    this.sampleRate = meta.sampleRate;
    this.bitDepth = meta.bitDepth;
  }

  public async writeChunk(bytes: Uint8Array, _frames: number): Promise<void> {
    if (this.dataBytes + bytes.byteLength > this.maxRamBytes) {
      const err = new Error('RAM fallback limit reached');
      err.name = 'RamLimitError';
      throw err;
    }
    // Copy chunk bytes before worker immediately recycles the Transferable pool ArrayBuffer
    const copy = new Uint8Array(bytes.byteLength);
    copy.set(bytes);
    this.chunks.push(copy);
    this.dataBytes += copy.byteLength;
  }

  public async checkpoint(_dataBytes: number): Promise<void> {
    // No persistent disk backing in Blob fallback mode
  }

  public async finalize(
    dataBytes: number,
    limitReason: RecorderLimitReason
  ): Promise<RecorderFinalizeResult> {
    const safeBytes = Math.min(MAX_RIFF_DATA_BYTES, Math.max(0, Math.floor(this.dataBytes || dataBytes)));
    const header = buildWavHeader(
      new Uint8Array(WAV_HEADER_BYTES),
      this.sampleRate,
      this.bitDepth,
      safeBytes
    );
    const parts: BlobPart[] = [header as unknown as BlobPart];
    for (let i = 0; i < this.chunks.length; i++) {
      parts.push(this.chunks[i] as unknown as BlobPart);
    }
    const blob = new Blob(parts, { type: 'audio/wav' });
    this.chunks = [];

    return {
      backend: this.backend,
      file: blob,
      fileName: this.fileName,
      dataBytes: safeBytes,
      totalBytes: blob.size,
      durationSec: computeRecorderDurationSec(safeBytes, this.sampleRate, this.bitDepth),
      limitReason,
    };
  }

  public async abort(): Promise<void> {
    this.chunks = [];
    this.dataBytes = 0;
    this.fileName = '';
  }

  public async discardFile(): Promise<void> {
    this.chunks = [];
    this.dataBytes = 0;
    this.fileName = '';
  }
}

/**
 * Scans OPFS root directory for any unfinished `artss_live_rec_*.wav` file left behind
 * after an unexpected WebKit reload/crash (checkpointed every ~2 s).
 */
export async function probeRecoveredOpfsRecording(
  provider: OpfsStorageProvider
): Promise<RecoveredRecordingInfo | null> {
  try {
    const dir = await provider.getDirectory();
    let newest: RecoveredRecordingInfo | null = null;
    for await (const [name, entry] of dir.entries()) {
      if (
        entry.kind !== 'file' ||
        !name.startsWith(RECORDER_TEMP_FILE_PREFIX) ||
        !name.endsWith(RECORDER_TEMP_FILE_SUFFIX)
      ) {
        continue;
      }
      try {
        const fh = await dir.getFileHandle(name, { create: false });
        const file = await fh.getFile();
        if (file.size <= WAV_HEADER_BYTES) continue;
        const headBuf = await file.slice(0, WAV_HEADER_BYTES).arrayBuffer();
        const parsed = parseWavHeader(new Uint8Array(headBuf));
        if (!parsed.valid || parsed.dataBytes <= 0) continue;
        const bitDepth: RecorderBitDepth = parsed.bitsPerSample === 24 ? 24 : 16;
        const candidate: RecoveredRecordingInfo = {
          fileName: name,
          sampleRate: parsed.sampleRate,
          bitDepth,
          dataBytes: parsed.dataBytes,
          totalBytes: file.size,
          durationSec: computeRecorderDurationSec(parsed.dataBytes, parsed.sampleRate, bitDepth),
        };
        if (!newest || candidate.fileName > newest.fileName) {
          newest = candidate;
        }
      } catch {
        // Ignore unreadable leftover entries
      }
    }
    return newest;
  } catch {
    return null;
  }
}

export async function readRecoveredOpfsFile(
  provider: OpfsStorageProvider,
  fileName: string
): Promise<File | null> {
  try {
    const dir = await provider.getDirectory();
    const fh = await dir.getFileHandle(fileName, { create: false });
    return await fh.getFile();
  } catch {
    return null;
  }
}

export async function deleteOpfsEntrySafe(
  provider: OpfsStorageProvider,
  fileName: string
): Promise<void> {
  try {
    const dir = await provider.getDirectory();
    await dir.removeEntry(fileName);
  } catch {
    // ignore missing entry
  }
}

export interface RecorderWorkerProgressMsg {
  readonly type: 'progress';
  readonly backend: RecorderBackendKind;
  readonly chunksWritten: number;
  readonly droppedChunks: number;
  readonly dataBytes: number;
  readonly durationSec: number;
  readonly seq: number;
}

export interface RecorderWorkerReadyMsg {
  readonly type: 'started';
  readonly backend: RecorderBackendKind;
  readonly fileName: string;
}

export interface RecorderWorkerFinalizedMsg {
  readonly type: 'finalized';
  readonly result: RecorderFinalizeResult;
  readonly chunksWritten: number;
  readonly droppedChunks: number;
}

export interface RecorderWorkerErrorMsg {
  readonly type: 'error';
  readonly message: string;
  readonly isQuota: boolean;
}

export interface RecorderWorkerRecoveredMsg {
  readonly type: 'recovered';
  readonly info: RecoveredRecordingInfo | null;
}

export interface RecorderWorkerRecoveredFileMsg {
  readonly type: 'recovered-file';
  readonly fileName: string;
  readonly file: File | null;
}

export interface RecorderWorkerDiscardedMsg {
  readonly type: 'discarded';
  readonly fileName: string;
}

export type RecorderWorkerOutboundMsg =
  | RecorderWorkerReadyMsg
  | RecorderWorkerProgressMsg
  | RecorderWorkerFinalizedMsg
  | RecorderWorkerErrorMsg
  | RecorderWorkerRecoveredMsg
  | RecorderWorkerRecoveredFileMsg
  | RecorderWorkerDiscardedMsg;

export interface RecorderSessionOptions {
  readonly opfsProvider?: OpfsStorageProvider | null;
  readonly fallbackMaxRamBytes?: number;
  readonly maxRiffDataBytes?: number;
  readonly checkpointIntervalChunks?: number;
  readonly onEvent?: (msg: RecorderWorkerOutboundMsg) => void;
}

/**
 * Pure worker session controller (fully testable outside browser Worker context).
 */
export class RecorderSessionController {
  private readonly opfsProvider: OpfsStorageProvider | null;
  private readonly fallbackMaxRamBytes: number;
  private readonly maxRiffDataBytes: number;
  private readonly checkpointIntervalChunks: number;
  private readonly onEvent: (msg: RecorderWorkerOutboundMsg) => void;

  private sink: RecorderSink | null = null;
  private workletPort: MessagePort | null = null;
  private isActive = false;
  private sampleRate = 48000;
  private bitDepth: RecorderBitDepth = 16;
  private blockAlign = 4;
  private dataBytes = 0;
  private chunksWritten = 0;
  private chunksSinceCheckpoint = 0;
  private droppedChunks = 0;
  private lastSeq = 0;
  private activeFileName = '';
  private finalizeChain: Promise<void> = Promise.resolve();
  private readonly recycleTransferScratch: [ArrayBuffer] = [new ArrayBuffer(0)];

  constructor(options?: RecorderSessionOptions) {
    this.opfsProvider =
      options && 'opfsProvider' in options
        ? options.opfsProvider ?? null
        : getDefaultOpfsProvider();
    this.fallbackMaxRamBytes = options?.fallbackMaxRamBytes ?? RECORDER_FALLBACK_MAX_RAM_BYTES;
    this.maxRiffDataBytes = options?.maxRiffDataBytes ?? MAX_RIFF_DATA_BYTES;
    this.checkpointIntervalChunks =
      options?.checkpointIntervalChunks ?? RECORDER_CHECKPOINT_INTERVAL_CHUNKS;
    this.onEvent = options?.onEvent ?? (() => {});
  }

  public getBackend(): RecorderBackendKind {
    return this.sink?.backend ?? 'opfs';
  }

  public getActiveFileName(): string {
    return this.activeFileName;
  }

  public getIsActive(): boolean {
    return this.isActive;
  }

  public getStats(): {
    readonly chunksWritten: number;
    readonly droppedChunks: number;
    readonly dataBytes: number;
    readonly lastSeq: number;
  } {
    return {
      chunksWritten: this.chunksWritten,
      droppedChunks: this.droppedChunks,
      dataBytes: this.dataBytes,
      lastSeq: this.lastSeq,
    };
  }

  public async start(
    sampleRate: number,
    bitDepth: RecorderBitDepth,
    workletPort: MessagePort | null,
    fileName?: string
  ): Promise<RecorderBackendKind> {
    if (this.isActive) {
      await this.forceAbort();
    }

    this.sampleRate = Math.max(8000, Math.round(sampleRate || 48000));
    this.bitDepth = bitDepth === 24 ? 24 : 16;
    this.blockAlign = computeRecorderBlockAlign(this.bitDepth);
    this.dataBytes = 0;
    this.chunksWritten = 0;
    this.chunksSinceCheckpoint = 0;
    this.droppedChunks = 0;
    this.lastSeq = 0;
    this.activeFileName = fileName ?? formatRecorderTempFilename(this.bitDepth, this.sampleRate);

    const openMeta: RecorderSinkOpenMeta = {
      sampleRate: this.sampleRate,
      bitDepth: this.bitDepth,
      fileName: this.activeFileName,
    };

    // Try OPFS first; cleanly fall back to RAM-bounded ChunkedBlobRecorderSink if unavailable
    let openedSink: RecorderSink | null = null;
    if (this.opfsProvider) {
      const opfsSink = new OpfsRecorderSink(this.opfsProvider);
      try {
        await opfsSink.open(openMeta);
        openedSink = opfsSink;
      } catch {
        await opfsSink.abort().catch(() => {});
        openedSink = null;
      }
    }

    if (!openedSink) {
      const blobSink = new ChunkedBlobRecorderSink(this.fallbackMaxRamBytes);
      await blobSink.open(openMeta);
      openedSink = blobSink;
    }

    this.sink = openedSink;
    this.isActive = true;
    this.bindWorkletPort(workletPort);

    this.onEvent({
      type: 'started',
      backend: openedSink.backend,
      fileName: this.activeFileName,
    });
    return openedSink.backend;
  }

  /**
   * Seamlessly re-attaches a fresh MessagePort from a Watchdog-recreated `SetRecorderWorkletNode`
   * without closing the active OPFS file or resetting counters!
   */
  public rebindWorkletPort(workletPort: MessagePort | null): void {
    this.bindWorkletPort(workletPort);
  }

  private bindWorkletPort(port: MessagePort | null): void {
    if (this.workletPort) {
      this.workletPort.onmessage = null;
      try {
        this.workletPort.close?.();
      } catch {
        // ignore
      }
      this.workletPort = null;
    }
    if (!port) return;
    this.workletPort = port;
    port.onmessage = (ev: MessageEvent<SetRecorderChunkPacket>) => {
      const pkt = ev.data;
      if (!pkt || pkt.type !== 'chunk') return;
      this.enqueuePacket(pkt);
    };
    if (typeof (port as { start?: () => void }).start === 'function') {
      (port as { start: () => void }).start();
    }
  }

  public enqueuePacket(pkt: SetRecorderChunkPacket): void {
    this.finalizeChain = this.finalizeChain.then(() => this.handleChunkPacket(pkt));
  }

  public async waitForIdle(): Promise<void> {
    await this.finalizeChain;
  }

  public async handleChunkPacket(pkt: SetRecorderChunkPacket): Promise<void> {
    const port = this.workletPort;
    const buf = pkt.buffer;
    const shouldRecycle = buf && buf.byteLength > 0 && !pkt.isFinal;

    if (!this.isActive || !this.sink) {
      if (shouldRecycle && port) {
        this.recycleTransferScratch[0] = buf;
        port.postMessage({ type: 'recycle', buffer: buf }, this.recycleTransferScratch);
      }
      return;
    }

    this.droppedChunks = Math.max(this.droppedChunks, pkt.droppedChunks || 0);
    this.lastSeq = Math.max(this.lastSeq, pkt.seq + 1);

    let autoFinalizeLimit: RecorderLimitReason = null;
    let fatalErr: unknown = null;

    try {
      const byteLength = Math.max(0, Math.min(pkt.byteLength, buf.byteLength));
      if (byteLength > 0) {
        // Enforce strict 4 GiB RIFF ceiling (0xFFFFFFFF - 44) before overflow can corrupt header
        const remainingRiff = this.maxRiffDataBytes - this.dataBytes;
        let writeLen = byteLength;
        if (writeLen >= remainingRiff) {
          // Align down to whole stereo PCM frame
          writeLen = Math.max(0, Math.floor(remainingRiff / this.blockAlign) * this.blockAlign);
          autoFinalizeLimit = 'riff-4gb';
        }

        if (writeLen > 0) {
          const view = new Uint8Array(buf, 0, writeLen);
          const framesWritten = Math.floor(writeLen / this.blockAlign);
          await this.sink.writeChunk(view, framesWritten);
          this.dataBytes += writeLen;
          this.chunksWritten++;
          this.chunksSinceCheckpoint++;

          // Crash-recovery checkpoint every 8 chunks (~2.0 s)
          if (this.chunksSinceCheckpoint >= this.checkpointIntervalChunks) {
            this.chunksSinceCheckpoint = 0;
            await this.sink.checkpoint(this.dataBytes);
          }

          if (this.chunksWritten % 2 === 0 || pkt.isFinal) {
            this.onEvent({
              type: 'progress',
              backend: this.sink.backend,
              chunksWritten: this.chunksWritten,
              droppedChunks: this.droppedChunks,
              dataBytes: this.dataBytes,
              durationSec: computeRecorderDurationSec(
                this.dataBytes,
                this.sampleRate,
                this.bitDepth
              ),
              seq: this.lastSeq,
            });
          }
        }
      }
    } catch (err) {
      fatalErr = err;
      if (isQuotaError(err)) {
        autoFinalizeLimit = 'quota';
      } else if (err instanceof Error && err.name === 'RamLimitError') {
        autoFinalizeLimit = 'ram-limit';
      }
    } finally {
      // ALWAYS recycle the Transferable ArrayBuffer back into the 8-buffer pool
      if (shouldRecycle && port) {
        try {
          this.recycleTransferScratch[0] = buf;
          port.postMessage({ type: 'recycle', buffer: buf }, this.recycleTransferScratch);
        } catch {
          // Port closed during stop/rebind
        }
      }
    }

    if (fatalErr && !autoFinalizeLimit) {
      const msg = fatalErr instanceof Error ? fatalErr.message : 'Recorder write error';
      this.onEvent({ type: 'error', message: msg, isQuota: false });
      await this.finalizeSession(null);
      return;
    }

    if (autoFinalizeLimit) {
      if (autoFinalizeLimit === 'quota') {
        this.onEvent({
          type: 'error',
          message: 'Storage quota reached — recording finalized safely',
          isQuota: true,
        });
      }
      await this.finalizeSession(autoFinalizeLimit);
      return;
    }

    if (pkt.isFinal) {
      await this.finalizeSession(null);
    }
  }

  public async finalizeSession(limitReason: RecorderLimitReason): Promise<RecorderFinalizeResult | null> {
    if (!this.isActive || !this.sink) return null;
    this.isActive = false;
    const sink = this.sink;
    let result: RecorderFinalizeResult;
    try {
      result = await sink.finalize(this.dataBytes, limitReason);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Recorder finalize error';
      this.onEvent({ type: 'error', message: msg, isQuota: isQuotaError(err) });
      await sink.abort().catch(() => {});
      this.sink = null;
      return null;
    }

    this.onEvent({
      type: 'finalized',
      result,
      chunksWritten: this.chunksWritten,
      droppedChunks: this.droppedChunks,
    });
    return result;
  }

  public async forceAbort(): Promise<void> {
    this.isActive = false;
    this.bindWorkletPort(null);
    if (this.sink) {
      const sink = this.sink;
      this.sink = null;
      await sink.abort().catch(() => {});
    }
    this.activeFileName = '';
  }

  public async discardCurrentOrNamed(fileName?: string): Promise<void> {
    if (this.sink && (!fileName || this.activeFileName === fileName)) {
      await this.sink.discardFile().catch(() => {});
      this.sink = null;
      this.activeFileName = '';
    } else if (this.opfsProvider && fileName) {
      await deleteOpfsEntrySafe(this.opfsProvider, fileName);
    }
    this.onEvent({ type: 'discarded', fileName: fileName ?? '' });
  }

  public async probeRecovered(): Promise<RecoveredRecordingInfo | null> {
    const info = this.opfsProvider ? await probeRecoveredOpfsRecording(this.opfsProvider) : null;
    this.onEvent({ type: 'recovered', info });
    return info;
  }

  public async fetchRecoveredFile(fileName: string): Promise<File | null> {
    const file = this.opfsProvider ? await readRecoveredOpfsFile(this.opfsProvider, fileName) : null;
    this.onEvent({ type: 'recovered-file', fileName, file });
    return file;
  }

  public dispose(): void {
    void this.forceAbort();
  }
}

// ============================================================================
// Dedicated Web Worker Runtime Bootstrap (skipped when imported in Node/tsx)
// ============================================================================

export type RecorderWorkerInboundCmd =
  | {
      readonly type: 'start';
      readonly sampleRate: number;
      readonly bitDepth: RecorderBitDepth;
      readonly port: MessagePort;
      readonly fileName?: string;
    }
  | {
      readonly type: 'rebind-port';
      readonly port: MessagePort;
    }
  | {
      readonly type: 'stop';
    }
  | {
      readonly type: 'abort';
    }
  | {
      readonly type: 'probe-recovered';
    }
  | {
      readonly type: 'get-recovered-file';
      readonly fileName: string;
    }
  | {
      readonly type: 'discard';
      readonly fileName?: string;
    };

const isDedicatedWorkerEnv =
  typeof self !== 'undefined' &&
  typeof (self as { postMessage?: unknown }).postMessage === 'function' &&
  typeof (globalThis as { window?: unknown }).window === 'undefined' &&
  typeof (globalThis as { process?: unknown }).process === 'undefined';

interface RecorderWorkerScopeLike {
  onmessage: ((ev: MessageEvent<RecorderWorkerInboundCmd>) => void) | null;
  postMessage(message: RecorderWorkerOutboundMsg): void;
}

if (isDedicatedWorkerEnv) {
  const workerSelf = self as unknown as RecorderWorkerScopeLike;
  const controller = new RecorderSessionController({
    onEvent: (msg) => {
      workerSelf.postMessage(msg);
    },
  });

  workerSelf.onmessage = (event: MessageEvent<RecorderWorkerInboundCmd>) => {
    const cmd = event.data;
    if (!cmd) return;
    if (cmd.type === 'start') {
      void controller.start(cmd.sampleRate, cmd.bitDepth, cmd.port, cmd.fileName);
    } else if (cmd.type === 'rebind-port') {
      controller.rebindWorkletPort(cmd.port);
    } else if (cmd.type === 'stop') {
      void controller.waitForIdle().then(() => controller.finalizeSession(null));
    } else if (cmd.type === 'abort') {
      void controller.forceAbort();
    } else if (cmd.type === 'probe-recovered') {
      void controller.probeRecovered();
    } else if (cmd.type === 'get-recovered-file') {
      void controller.fetchRecoveredFile(cmd.fileName);
    } else if (cmd.type === 'discard') {
      void controller.discardCurrentOrNamed(cmd.fileName);
    }
  };
}
