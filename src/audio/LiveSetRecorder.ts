/**
 * ARTSS DJ CREATOR — LiveSetRecorder Controller (Step 12)
 *
 * Thin main-thread orchestrator for lossless 16/24-bit PCM WAV recording:
 * - Zero PCM chunks traverse the main thread (direct MessageChannel: AudioWorklet <-> RecorderWorker).
 * - Allocates the cyclic 8-buffer Transferable pool (376 KB 16-bit / 564 KB 24-bit @ 48 kHz).
 * - Survives iOS Screen-Lock Watchdog AudioContext recreation via `rebindWorkletNode()`.
 * - Exposes a clean `NativeRecorderSinkFactory` injection point for Step 17
 *   (Swift `Documents/Recordings/` `FileHandle` bridge in Capacitor).
 * - Enforces OPFS quota hygiene (`removeEntry()` immediately after export or Discard).
 */

import {
  MAX_RIFF_DATA_BYTES,
  RECORDER_POOL_SIZE,
  computeRecorderChunkBytes,
  computeRecorderChunkFrames,
  computeRecorderDurationSec,
  computeRecorderPoolMemoryBytes,
  formatRecorderExportFilename,
  formatRecorderTempFilename,
  type RecorderBackendKind,
  type RecorderBitDepth,
  type RecorderLimitReason,
  type RecorderStateKind,
} from './dsp/wavRecorderFormat';
import type { SetRecorderChunkPacket } from './worklets/setRecorder.worklet';
import type {
  RecorderFinalizeResult,
  RecorderSink,
  RecorderWorkerInboundCmd,
  RecorderWorkerOutboundMsg,
  RecoveredRecordingInfo,
} from '../workers/recorder.worker';

export type NativeRecorderSinkFactory = () => RecorderSink;

export interface RecorderDiagnostics {
  readonly state: RecorderStateKind;
  readonly bitDepth: RecorderBitDepth;
  readonly backend: RecorderBackendKind;
  readonly chunksWritten: number;
  readonly droppedChunks: number;
  readonly bytesWritten: number;
  readonly durationSec: number;
  readonly poolMemoryKb: number;
  readonly hasRecoveredFile: boolean;
}

export interface RecorderSnapshot extends RecorderDiagnostics {
  readonly recoveredFileName: string;
  readonly recoveredBytes: number;
  readonly errorMessage: string | null;
  readonly limitReason: RecorderLimitReason;
  readonly pendingFileName: string;
}

export type RecorderSnapshotListener = (snapshot: Readonly<RecorderSnapshot>) => void;

export interface LiveSetRecorderOptions {
  /** Disable spawning real Web Worker (for headless Node/tsx tests) */
  readonly disableWebWorker?: boolean;
}

export class LiveSetRecorder {
  private readonly disableWebWorker: boolean;
  private readonly listeners = new Set<RecorderSnapshotListener>();

  private worker: Worker | null = null;
  private nativeSinkFactory: NativeRecorderSinkFactory | null = null;

  private state: RecorderStateKind = 'idle';
  private bitDepth: RecorderBitDepth = 16;
  private backend: RecorderBackendKind = 'opfs';
  private chunksWritten = 0;
  private droppedChunks = 0;
  private bytesWritten = 0;
  private durationSec = 0;
  private poolMemoryKb = 0;
  private lastSeq = 0;
  private sampleRate = 48000;

  private recoveredInfo: RecoveredRecordingInfo | null = null;
  private pendingResult: RecorderFinalizeResult | null = null;
  private errorMessage: string | null = null;
  private limitReason: RecorderLimitReason = null;

  private activeWorkletNode: AudioWorkletNode | null = null;
  private nativeSink: RecorderSink | null = null;
  private nativePort: MessagePort | null = null;
  private nativeWriteChain: Promise<void> = Promise.resolve();
  private nativeLimitHit: RecorderLimitReason = null;
  private nativeFileName = '';
  private pendingStopResolve: ((file: File | Blob | null) => void) | null = null;
  private pendingRecoveredFileResolve: ((file: File | null) => void) | null = null;
  private pendingStopTimer: ReturnType<typeof setTimeout> | null = null;
  private disposed = false;

  constructor(options?: LiveSetRecorderOptions) {
    this.disableWebWorker = Boolean(options?.disableWebWorker);
    this.poolMemoryKb = Number(
      (computeRecorderPoolMemoryBytes(48000, this.bitDepth, RECORDER_POOL_SIZE) / 1024).toFixed(1)
    );
  }

  /**
   * Step 17 integration point: inject a Capacitor Swift `Documents/Recordings/` FileHandle sink
   * without modifying the recorder worklet or AudioCore.
   */
  public registerNativeSinkFactory(factory: NativeRecorderSinkFactory | null): void {
    this.nativeSinkFactory = factory;
    if (this.state === 'idle') {
      this.backend = factory ? 'native' : 'opfs';
      this.emit();
    }
  }

  public getNativeSinkFactory(): NativeRecorderSinkFactory | null {
    return this.nativeSinkFactory;
  }

  public subscribe(listener: RecorderSnapshotListener): () => void {
    this.listeners.add(listener);
    listener(this.getSnapshot());
    return () => {
      this.listeners.delete(listener);
    };
  }

  public getDiagnostics(): RecorderDiagnostics {
    return {
      state: this.state,
      bitDepth: this.bitDepth,
      backend: this.backend,
      chunksWritten: this.chunksWritten,
      droppedChunks: this.droppedChunks,
      bytesWritten: this.bytesWritten,
      durationSec: Number(this.durationSec.toFixed(2)),
      poolMemoryKb: this.poolMemoryKb,
      hasRecoveredFile: this.recoveredInfo !== null,
    };
  }

  public getSnapshot(): RecorderSnapshot {
    return {
      ...this.getDiagnostics(),
      recoveredFileName: this.recoveredInfo?.fileName ?? '',
      recoveredBytes: this.recoveredInfo?.totalBytes ?? 0,
      errorMessage: this.errorMessage,
      limitReason: this.limitReason,
      pendingFileName:
        this.pendingResult?.fileName ?? this.recoveredInfo?.fileName ?? '',
    };
  }

  public isRecording(): boolean {
    return this.state === 'recording';
  }

  public getBitDepth(): RecorderBitDepth {
    return this.bitDepth;
  }

  public setBitDepth(bitDepth: RecorderBitDepth): boolean {
    if (this.state === 'recording' || this.state === 'stopping') {
      return false;
    }
    this.bitDepth = bitDepth === 24 ? 24 : 16;
    this.poolMemoryKb = Number(
      (
        computeRecorderPoolMemoryBytes(this.sampleRate, this.bitDepth, RECORDER_POOL_SIZE) / 1024
      ).toFixed(1)
    );
    this.emit();
    return true;
  }

  private emit(): void {
    const snap = this.getSnapshot();
    for (const cb of this.listeners) {
      try {
        cb(snap);
      } catch {
        // Never allow UI listeners to interfere with recording
      }
    }
  }

  private ensureWorker(): Worker | null {
    if (this.disposed || this.disableWebWorker || typeof Worker === 'undefined') {
      return null;
    }
    if (this.worker) return this.worker;

    try {
      const worker = new Worker(
        new URL('../workers/recorder.worker.ts', import.meta.url),
        { type: 'module' }
      );
      worker.onmessage = (ev: MessageEvent<RecorderWorkerOutboundMsg>) => {
        this.handleWorkerEvent(ev.data);
      };
      worker.onerror = (ev) => {
        this.errorMessage = ev.message || 'Recorder worker error';
        this.state = 'error';
        this.resolveStop(null);
        this.emit();
      };
      this.worker = worker;
      return worker;
    } catch {
      return null;
    }
  }

  private handleWorkerEvent(msg: RecorderWorkerOutboundMsg | null | undefined): void {
    if (!msg || this.disposed) return;

    if (msg.type === 'started') {
      this.backend = msg.backend;
      this.emit();
    } else if (msg.type === 'progress') {
      this.backend = msg.backend;
      this.chunksWritten = msg.chunksWritten;
      this.droppedChunks = msg.droppedChunks;
      this.bytesWritten = msg.dataBytes;
      this.durationSec = msg.durationSec;
      this.lastSeq = msg.seq;
      this.emit();
    } else if (msg.type === 'finalized') {
      this.clearStopTimer();
      this.backend = msg.result.backend;
      this.chunksWritten = msg.chunksWritten;
      this.droppedChunks = msg.droppedChunks;
      this.bytesWritten = msg.result.dataBytes;
      this.durationSec = msg.result.durationSec;
      this.limitReason = msg.result.limitReason;
      this.pendingResult = msg.result;
      this.state = msg.result.file ? 'ready' : 'idle';
      this.resolveStop(msg.result.file);
      this.emit();
    } else if (msg.type === 'error') {
      this.errorMessage = msg.message;
      if (msg.isQuota) {
        this.limitReason = 'quota';
      }
      this.emit();
    } else if (msg.type === 'recovered') {
      this.recoveredInfo = msg.info;
      if (msg.info && this.state === 'idle') {
        this.state = 'ready';
        this.bytesWritten = msg.info.dataBytes;
        this.durationSec = msg.info.durationSec;
        this.bitDepth = msg.info.bitDepth;
      }
      this.emit();
    } else if (msg.type === 'recovered-file') {
      const resolve = this.pendingRecoveredFileResolve;
      this.pendingRecoveredFileResolve = null;
      resolve?.(msg.file);
    } else if (msg.type === 'discarded') {
      if (!msg.fileName || this.recoveredInfo?.fileName === msg.fileName) {
        this.recoveredInfo = null;
      }
      this.emit();
    }
  }

  private allocatePoolBuffers(sampleRate: number, bitDepth: RecorderBitDepth): ArrayBuffer[] {
    const chunkBytes = computeRecorderChunkBytes(sampleRate, bitDepth);
    this.poolMemoryKb = Number(((chunkBytes * RECORDER_POOL_SIZE) / 1024).toFixed(1));
    const buffers: ArrayBuffer[] = [];
    for (let i = 0; i < RECORDER_POOL_SIZE; i++) {
      buffers.push(new ArrayBuffer(chunkBytes));
    }
    return buffers;
  }

  private postToWorker(cmd: RecorderWorkerInboundCmd, transfer?: Transferable[]): void {
    const w = this.worker;
    if (!w) return;
    if (transfer && transfer.length > 0) {
      w.postMessage(cmd, transfer);
    } else {
      w.postMessage(cmd);
    }
  }

  public start(sampleRate: number, workletNode: AudioWorkletNode | null): boolean {
    if (this.disposed || this.state === 'recording' || this.state === 'stopping') {
      return false;
    }
    if (!workletNode || typeof MessageChannel === 'undefined') {
      this.errorMessage = 'AudioWorklet set recorder unavailable';
      this.state = 'error';
      this.emit();
      return false;
    }

    // Native iOS path: Capacitor Swift plugins live on main thread, so drive RecorderSink directly
    if (this.nativeSinkFactory) {
      const sink = this.nativeSinkFactory();
      this.nativeSink = sink;
      this.nativeLimitHit = null;
      this.nativeWriteChain = Promise.resolve();
      this.nativeFileName = formatRecorderTempFilename(this.bitDepth, this.sampleRate);
      this.backend = 'native';

      const channel = new MessageChannel();
      const buffers = this.allocatePoolBuffers(this.sampleRate, this.bitDepth);
      const chunkFrames = computeRecorderChunkFrames(this.sampleRate);
      this.bindNativePort(channel.port1);

      const openMeta = {
        sampleRate: this.sampleRate,
        bitDepth: this.bitDepth,
        fileName: this.nativeFileName,
      };
      this.nativeWriteChain = sink
        .open(openMeta)
        .then(() => {
          this.emit();
        })
        .catch(async (err: unknown) => {
          this.errorMessage = err instanceof Error ? err.message : 'Native recorder open failed';
          this.state = 'error';
          await sink.abort().catch(() => {});
          if (this.nativeSink === sink) this.nativeSink = null;
          this.emit();
        });

      workletNode.port.postMessage(
        {
          type: 'start',
          port: channel.port2,
          sampleRate: this.sampleRate,
          bitDepth: this.bitDepth,
          chunkFrames,
          buffers,
          startSeq: 0,
          startDropped: 0,
        },
        [channel.port2, ...buffers]
      );

      this.state = 'recording';
      this.emit();
      return true;
    }

    const worker = this.ensureWorker();
    if (!worker) {
      this.errorMessage = 'Recorder worker unavailable';
      this.state = 'error';
      this.emit();
      return false;
    }

    this.sampleRate = Math.max(8000, Math.round(sampleRate || 48000));
    this.errorMessage = null;
    this.limitReason = null;
    this.pendingResult = null;
    this.chunksWritten = 0;
    this.droppedChunks = 0;
    this.bytesWritten = 0;
    this.durationSec = 0;
    this.lastSeq = 0;
    this.activeWorkletNode = workletNode;

    const channel = new MessageChannel();
    const buffers = this.allocatePoolBuffers(this.sampleRate, this.bitDepth);
    const chunkFrames = computeRecorderChunkFrames(this.sampleRate);

    // 1. Hand port1 to RecorderWorker directly
    this.postToWorker(
      {
        type: 'start',
        sampleRate: this.sampleRate,
        bitDepth: this.bitDepth,
        port: channel.port1,
      },
      [channel.port1]
    );

    // 2. Hand port2 + 8 cyclic ArrayBuffers directly to SetRecorderWorklet
    workletNode.port.postMessage(
      {
        type: 'start',
        port: channel.port2,
        sampleRate: this.sampleRate,
        bitDepth: this.bitDepth,
        chunkFrames,
        buffers,
        startSeq: 0,
        startDropped: 0,
      },
      [channel.port2, ...buffers]
    );

    this.state = 'recording';
    this.emit();
    return true;
  }

  private bindNativePort(port: MessagePort): void {
    if (this.nativePort) {
      this.nativePort.onmessage = null;
      try {
        this.nativePort.close();
      } catch {
        // ignore
      }
      this.nativePort = null;
    }
    this.nativePort = port;
    port.onmessage = (ev: MessageEvent<SetRecorderChunkPacket | { type: 'stopped' }>) => {
      const msg = ev.data;
      if (!msg) return;
      if (msg.type === 'stopped') {
        void this.finalizeNativeSession();
        return;
      }
      if (msg.type !== 'chunk') return;

      const pkt = msg as SetRecorderChunkPacket;
      const sink = this.nativeSink;
      const bytesCopy = new Uint8Array(pkt.byteLength);
      bytesCopy.set(new Uint8Array(pkt.buffer, 0, pkt.byteLength));
      this.lastSeq = pkt.seq;
      this.droppedChunks = pkt.droppedChunks;

      // Return cyclic buffer back to audio thread immediately (zero blocking)
      try {
        port.postMessage({ type: 'recycle', buffer: pkt.buffer }, [pkt.buffer]);
      } catch {
        // port already closed
      }

      if (!sink || this.nativeLimitHit) return;
      if (this.bytesWritten + bytesCopy.byteLength > MAX_RIFF_DATA_BYTES) {
        this.nativeLimitHit = 'riff-4gb';
        void this.finalizeNativeSession();
        return;
      }

      this.nativeWriteChain = this.nativeWriteChain.then(async () => {
        if (!this.nativeSink || this.nativeSink !== sink) return;
        try {
          await sink.writeChunk(bytesCopy, pkt.frames);
          this.chunksWritten += 1;
          this.bytesWritten += bytesCopy.byteLength;
          this.durationSec = computeRecorderDurationSec(
            this.bytesWritten,
            this.sampleRate,
            this.bitDepth
          );
          this.emit();
        } catch (err) {
          this.errorMessage = err instanceof Error ? err.message : 'Native chunk write failed';
          this.emit();
        }
      });
    };
    port.start?.();
  }

  private async finalizeNativeSession(): Promise<void> {
    const sink = this.nativeSink;
    this.nativeSink = null;
    if (this.nativePort) {
      this.nativePort.onmessage = null;
      try {
        this.nativePort.close();
      } catch {
        // ignore
      }
      this.nativePort = null;
    }
    this.clearStopTimer();
    if (!sink) {
      this.state = 'idle';
      this.resolveStop(null);
      this.emit();
      return;
    }

    try {
      await this.nativeWriteChain;
      const result = await sink.finalize(this.bytesWritten, this.nativeLimitHit);
      this.pendingResult = result;
      this.backend = result.backend;
      this.bytesWritten = result.dataBytes;
      this.durationSec = result.durationSec;
      this.limitReason = result.limitReason;
      this.state = 'ready';
      this.resolveStop(result.file);
    } catch (err) {
      await sink.abort().catch(() => {});
      this.errorMessage = err instanceof Error ? err.message : 'Native recorder finalize failed';
      this.state = 'error';
      this.resolveStop(null);
    }
    this.emit();
  }

  /**
   * Seamless Watchdog handover: attaches a freshly recreated `SetRecorderWorkletNode`
   * on the new `AudioContext` to the STILL-RUNNING `RecorderWorker` and open OPFS file!
   */
  public rebindWorkletNode(sampleRate: number, newWorkletNode: AudioWorkletNode | null): boolean {
    if (this.disposed || this.state !== 'recording') return false;
    this.activeWorkletNode = newWorkletNode;
    if (this.nativeSink) {
      if (!newWorkletNode || typeof MessageChannel === 'undefined') return false;
      this.sampleRate = Math.max(8000, Math.round(sampleRate || this.sampleRate));
      const channel = new MessageChannel();
      const buffers = this.allocatePoolBuffers(this.sampleRate, this.bitDepth);
      const chunkFrames = computeRecorderChunkFrames(this.sampleRate);
      this.bindNativePort(channel.port1);
      newWorkletNode.port.postMessage(
        {
          type: 'start',
          port: channel.port2,
          sampleRate: this.sampleRate,
          bitDepth: this.bitDepth,
          chunkFrames,
          buffers,
          startSeq: this.lastSeq,
          startDropped: this.droppedChunks,
        },
        [channel.port2, ...buffers]
      );
      return true;
    }

    if (!newWorkletNode || !this.worker || typeof MessageChannel === 'undefined') {
      return false;
    }

    this.sampleRate = Math.max(8000, Math.round(sampleRate || this.sampleRate));
    const channel = new MessageChannel();
    const buffers = this.allocatePoolBuffers(this.sampleRate, this.bitDepth);
    const chunkFrames = computeRecorderChunkFrames(this.sampleRate);

    // Rebind live worker to new audio-thread MessagePort (active OPFS file stays untouched!)
    this.postToWorker(
      {
        type: 'rebind-port',
        port: channel.port1,
      },
      [channel.port1]
    );

    // Start new AudioWorklet node seamlessly from preserved sequence/drop counters
    newWorkletNode.port.postMessage(
      {
        type: 'start',
        port: channel.port2,
        sampleRate: this.sampleRate,
        bitDepth: this.bitDepth,
        chunkFrames,
        buffers,
        startSeq: this.lastSeq,
        startDropped: this.droppedChunks,
      },
      [channel.port2, ...buffers]
    );
    return true;
  }

  public stop(): Promise<File | Blob | null> {
    if (this.state !== 'recording') {
      return Promise.resolve(this.pendingResult?.file ?? null);
    }

    this.state = 'stopping';
    this.emit();

    return new Promise((resolve) => {
      this.pendingStopResolve = resolve;
      // Safety timeout so UI never hangs forever if worker/worklet dropped during tab kill
      this.clearStopTimer();
      this.pendingStopTimer = setTimeout(() => {
        this.pendingStopTimer = null;
        if (this.nativeSink) {
          void this.finalizeNativeSession();
        } else {
          this.postToWorker({ type: 'stop' });
        }
      }, 1500);

      try {
        this.activeWorkletNode?.port.postMessage({ type: 'stop' });
      } catch {
        if (this.nativeSink) {
          void this.finalizeNativeSession();
        } else {
          this.postToWorker({ type: 'stop' });
        }
      }
      this.activeWorkletNode = null;
    });
  }

  private clearStopTimer(): void {
    if (this.pendingStopTimer !== null) {
      clearTimeout(this.pendingStopTimer);
      this.pendingStopTimer = null;
    }
  }

  private resolveStop(file: File | Blob | null): void {
    this.clearStopTimer();
    const r = this.pendingStopResolve;
    this.pendingStopResolve = null;
    r?.(file);
  }

  public probeRecoveredFile(): void {
    if (this.disposed) return;
    const w = this.ensureWorker();
    if (!w) return;
    this.postToWorker({ type: 'probe-recovered' });
  }

  /**
   * Returns the ready/recovered WAV File/Blob and suggested export filename.
   */
  public async takeExportFile(): Promise<{ file: File | Blob; filename: string } | null> {
    if (this.pendingResult?.file) {
      const file = this.pendingResult.file;
      const filename = formatRecorderExportFilename(this.bitDepth);
      return { file, filename };
    }
    if (this.recoveredInfo) {
      const w = this.ensureWorker();
      if (!w) return null;
      const file = await new Promise<File | null>((resolve) => {
        this.pendingRecoveredFileResolve = resolve;
        this.postToWorker({
          type: 'get-recovered-file',
          fileName: this.recoveredInfo!.fileName,
        });
        setTimeout(() => {
          if (this.pendingRecoveredFileResolve === resolve) {
            this.pendingRecoveredFileResolve = null;
            resolve(null);
          }
        }, 4000);
      });
      if (!file) return null;
      return {
        file,
        filename: formatRecorderExportFilename(this.recoveredInfo.bitDepth),
      };
    }
    return null;
  }

  /**
   * Deletes the temporary OPFS recording immediately after export or Discard
   * so WKWebView does not keep consuming ~15% disk quota.
   */
  public discardPendingFile(): void {
    const fileName = this.pendingResult?.fileName ?? this.recoveredInfo?.fileName;
    if (this.worker && fileName) {
      this.postToWorker({ type: 'discard', fileName });
    } else if (this.worker) {
      this.postToWorker({ type: 'discard' });
    }
    this.pendingResult = null;
    this.recoveredInfo = null;
    this.bytesWritten = 0;
    this.durationSec = 0;
    this.chunksWritten = 0;
    this.droppedChunks = 0;
    this.limitReason = null;
    this.errorMessage = null;
    if (this.state !== 'recording') {
      this.state = 'idle';
    }
    this.emit();
  }

  public dispose(): void {
    this.disposed = true;
    this.clearStopTimer();
    this.resolveStop(null);
    if (this.activeWorkletNode) {
      try {
        this.activeWorkletNode.port.postMessage({ type: 'stop' });
      } catch {
        // ignore
      }
      this.activeWorkletNode = null;
    }
    if (this.nativePort) {
      this.nativePort.onmessage = null;
      try {
        this.nativePort.close();
      } catch {
        // ignore
      }
      this.nativePort = null;
    }
    if (this.nativeSink) {
      const s = this.nativeSink;
      this.nativeSink = null;
      void s.abort().catch(() => {});
    }
    if (this.worker) {
      try {
        this.worker.postMessage({ type: 'abort' } satisfies RecorderWorkerInboundCmd);
        this.worker.terminate();
      } catch {
        // ignore
      }
      this.worker.onmessage = null;
      this.worker.onerror = null;
      this.worker = null;
    }
    this.pendingResult = null;
    this.recoveredInfo = null;
    this.pendingRecoveredFileResolve = null;
    this.listeners.clear();
  }
}
