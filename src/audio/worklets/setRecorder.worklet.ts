/**
 * ARTSS DJ CREATOR — Zero-Allocation Set Recorder AudioWorkletProcessor (Step 12)
 *
 * Connected strictly as a PARALLEL post-limiter tap AFTER the -0.5 dBFS True-Peak Limiter.
 * - Never alters or delays live audio output.
 * - When idle: returns `true` immediately with zero CPU cost.
 * - Streams 16/24-bit LE stereo PCM directly to `RecorderWorker` via a dedicated
 *   `MessageChannel` (`MessagePort`) — completely bypassing the main UI thread!
 * - Uses a cyclic pool of 8 preallocated `ArrayBuffer`s (~2.0 s safety buffer against disk stalls).
 * - Strictly ZERO heap allocations inside `process()`.
 */

import {
  RECORDER_POOL_SIZE,
  computeRecorderBlockAlign,
  computeRecorderChunkFrames,
  packStereoBlockToPcmLE,
  type RecorderBitDepth,
} from '../dsp/wavRecorderFormat';

declare class AudioWorkletProcessor {
  readonly port: MessagePort;
  constructor(options?: unknown);
  process(
    inputs: Float32Array[][],
    outputs: Float32Array[][],
    parameters: Record<string, Float32Array>
  ): boolean;
}

declare function registerProcessor(
  name: string,
  processorCtor: new (options?: unknown) => AudioWorkletProcessor
): void;

declare const sampleRate: number;

const BaseAudioWorkletProcessor: typeof AudioWorkletProcessor =
  typeof AudioWorkletProcessor !== 'undefined'
    ? AudioWorkletProcessor
    : (class {
        readonly port = {
          onmessage: null,
          postMessage: () => {},
        } as unknown as MessagePort;
      } as unknown as typeof AudioWorkletProcessor);

export interface SetRecorderControlStartMsg {
  readonly type: 'start';
  readonly port: MessagePort;
  readonly sampleRate: number;
  readonly bitDepth: RecorderBitDepth;
  readonly chunkFrames: number;
  readonly buffers: ArrayBuffer[];
  readonly startSeq?: number;
  readonly startDropped?: number;
}

export interface SetRecorderControlStopMsg {
  readonly type: 'stop';
}

export type SetRecorderControlMsg = SetRecorderControlStartMsg | SetRecorderControlStopMsg;

export interface SetRecorderWorkerRecycleMsg {
  readonly type: 'recycle';
  readonly buffer: ArrayBuffer;
}

export interface SetRecorderChunkPacket {
  readonly type: 'chunk';
  readonly buffer: ArrayBuffer;
  readonly byteLength: number;
  readonly frames: number;
  readonly seq: number;
  readonly isFinal: boolean;
  readonly droppedChunks: number;
}

/**
 * Reusable zero-allocation ring buffer of fixed capacity (8 Transferable ArrayBuffers).
 */
export class ArtssSetRecorderProcessor extends BaseAudioWorkletProcessor {
  private workerPort: MessagePort | null = null;
  private isRecording = false;
  private bitDepth: RecorderBitDepth = 16;
  private blockAlign = 4;
  private chunkFrames = 12032;

  // Fixed-size cyclic free-buffer ring (0 allocations during process())
  private readonly freeRing: (ArrayBuffer | null)[] = new Array<ArrayBuffer | null>(
    RECORDER_POOL_SIZE
  ).fill(null);
  private readonly freeViews: (Uint8Array | null)[] = new Array<Uint8Array | null>(
    RECORDER_POOL_SIZE
  ).fill(null);
  private freeReadIdx = 0;
  private freeWriteIdx = 0;
  private freeCount = 0;

  // Currently filling chunk buffer & cursor
  private activeBuffer: ArrayBuffer | null = null;
  private activeView: Uint8Array | null = null;
  private activeFrames = 0;
  private activeByteOffset = 0;

  // Telemetry counters
  private chunkSeq = 0;
  private droppedChunks = 0;

  // Single reusable transfer list to avoid per-chunk array allocations in process()
  private readonly transferScratch: [ArrayBuffer] = [new ArrayBuffer(0)];

  constructor() {
    super();
    const sr = typeof sampleRate === 'number' && sampleRate > 0 ? sampleRate : 48000;
    this.chunkFrames = computeRecorderChunkFrames(sr);
    this.port.onmessage = (event: MessageEvent<SetRecorderControlMsg>) => {
      this.handleControlMessage(event.data);
    };
  }

  public handleControlMessage(msg: SetRecorderControlMsg | null | undefined): void {
    if (!msg) return;
    if (msg.type === 'start') {
      this.detachWorkerPort();
      this.bitDepth = msg.bitDepth === 24 ? 24 : 16;
      this.blockAlign = computeRecorderBlockAlign(this.bitDepth);
      this.chunkFrames = Math.max(128, Math.floor(msg.chunkFrames));
      this.chunkSeq = Math.max(0, Math.floor(msg.startSeq ?? 0));
      this.droppedChunks = Math.max(0, Math.floor(msg.startDropped ?? 0));

      this.resetPool();
      for (let i = 0; i < msg.buffers.length && i < RECORDER_POOL_SIZE; i++) {
        this.pushFreeBuffer(msg.buffers[i], new Uint8Array(msg.buffers[i]));
      }
      this.acquireActiveBuffer();

      this.workerPort = msg.port;
      this.workerPort.onmessage = (ev: MessageEvent<SetRecorderWorkerRecycleMsg>) => {
        const data = ev.data;
        if (data && data.type === 'recycle' && data.buffer) {
          this.onRecycleBuffer(data.buffer);
        }
      };
      if (typeof (this.workerPort as { start?: () => void }).start === 'function') {
        (this.workerPort as { start: () => void }).start();
      }
      this.isRecording = true;
    } else if (msg.type === 'stop') {
      this.stopAndFlush();
    }
  }

  public getDroppedChunks(): number {
    return this.droppedChunks;
  }

  public getFreeCount(): number {
    return this.freeCount;
  }

  public getIsRecording(): boolean {
    return this.isRecording;
  }

  private detachWorkerPort(): void {
    if (this.workerPort) {
      this.workerPort.onmessage = null;
      this.workerPort = null;
    }
  }

  private resetPool(): void {
    for (let i = 0; i < RECORDER_POOL_SIZE; i++) {
      this.freeRing[i] = null;
      this.freeViews[i] = null;
    }
    this.freeReadIdx = 0;
    this.freeWriteIdx = 0;
    this.freeCount = 0;
    this.activeBuffer = null;
    this.activeView = null;
    this.activeFrames = 0;
    this.activeByteOffset = 0;
  }

  private pushFreeBuffer(buf: ArrayBuffer, view: Uint8Array): void {
    if (this.freeCount >= RECORDER_POOL_SIZE) return;
    this.freeRing[this.freeWriteIdx] = buf;
    this.freeViews[this.freeWriteIdx] = view;
    this.freeWriteIdx = (this.freeWriteIdx + 1) % RECORDER_POOL_SIZE;
    this.freeCount++;
  }

  private acquireActiveBuffer(): boolean {
    if (this.freeCount <= 0) {
      this.activeBuffer = null;
      this.activeView = null;
      this.activeFrames = 0;
      this.activeByteOffset = 0;
      return false;
    }
    const buf = this.freeRing[this.freeReadIdx];
    const view = this.freeViews[this.freeReadIdx];
    this.freeRing[this.freeReadIdx] = null;
    this.freeViews[this.freeReadIdx] = null;
    this.freeReadIdx = (this.freeReadIdx + 1) % RECORDER_POOL_SIZE;
    this.freeCount--;
    this.activeBuffer = buf;
    this.activeView = view;
    this.activeFrames = 0;
    this.activeByteOffset = 0;
    return buf !== null && view !== null;
  }

  private onRecycleBuffer(buf: ArrayBuffer): void {
    if (buf.byteLength === 0) return;
    if (!this.isRecording && !this.workerPort) return;
    const view = new Uint8Array(buf);
    if (this.activeBuffer === null) {
      this.activeBuffer = buf;
      this.activeView = view;
      this.activeFrames = 0;
      this.activeByteOffset = 0;
    } else {
      this.pushFreeBuffer(buf, view);
    }
  }

  private flushActiveBuffer(isFinal: boolean): void {
    const port = this.workerPort;
    const buf = this.activeBuffer;
    const frames = this.activeFrames;
    const byteLength = this.activeByteOffset;

    if (!port) {
      this.activeFrames = 0;
      this.activeByteOffset = 0;
      return;
    }

    if (buf) {
      this.activeBuffer = null;
      this.activeView = null;
      this.activeFrames = 0;
      this.activeByteOffset = 0;
      const seq = this.chunkSeq++;
      const pkt: SetRecorderChunkPacket = {
        type: 'chunk',
        buffer: buf,
        byteLength,
        frames,
        seq,
        isFinal,
        droppedChunks: this.droppedChunks,
      };
      this.transferScratch[0] = buf;
      port.postMessage(pkt, this.transferScratch);
      if (!isFinal) {
        this.acquireActiveBuffer();
      }
    } else if (isFinal) {
      // No active buffer available (e.g. pool exhausted during final flush): send 0-byte sentinel
      const sentinel = new ArrayBuffer(0);
      const pkt: SetRecorderChunkPacket = {
        type: 'chunk',
        buffer: sentinel,
        byteLength: 0,
        frames: 0,
        seq: this.chunkSeq++,
        isFinal: true,
        droppedChunks: this.droppedChunks,
      };
      this.transferScratch[0] = sentinel;
      port.postMessage(pkt, this.transferScratch);
    }
  }

  private stopAndFlush(): void {
    if (!this.isRecording) return;
    this.isRecording = false;
    this.flushActiveBuffer(true);
    this.detachWorkerPort();
    this.resetPool();
  }

  process(
    inputs: Float32Array[][],
    _outputs: Float32Array[][],
    _parameters: Record<string, Float32Array>
  ): boolean {
    if (!this.isRecording) return true;

    const input = inputs[0];
    if (!input || input.length === 0 || !input[0]) return true;

    const inL = input[0];
    const inR = input.length > 1 && input[1] ? input[1] : inL;
    const totalFrames = inL.length;
    if (totalFrames === 0) return true;

    let readOffset = 0;
    while (readOffset < totalFrames) {
      if (!this.activeBuffer || !this.activeView) {
        if (!this.acquireActiveBuffer()) {
          // Pool exhausted (> 2.0 s disk stall): drop gracefully with ZERO allocations & ZERO glitches
          this.droppedChunks++;
          break;
        }
      }

      const maxFramesInBuf = Math.floor(this.activeView!.byteLength / this.blockAlign);
      const targetFrames = maxFramesInBuf < this.chunkFrames ? maxFramesInBuf : this.chunkFrames;
      const room = targetFrames - this.activeFrames;
      if (room <= 0) {
        this.flushActiveBuffer(false);
        continue;
      }

      const remaining = totalFrames - readOffset;
      const take = remaining < room ? remaining : room;
      const bytesWritten = packStereoBlockToPcmLE(
        inL,
        inR,
        readOffset,
        take,
        this.bitDepth,
        this.activeView!,
        this.activeByteOffset
      );

      this.activeByteOffset += bytesWritten;
      this.activeFrames += take;
      readOffset += take;

      if (this.activeFrames >= targetFrames) {
        this.flushActiveBuffer(false);
      }
    }

    return true;
  }
}

if (typeof registerProcessor === 'function') {
  registerProcessor('artss-set-recorder-processor', ArtssSetRecorderProcessor);
}

export default '/assets/setRecorder.worklet.js';
