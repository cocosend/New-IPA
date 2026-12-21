/**
 * ARTSS DJ CREATOR — Jetsam-Safe Audio Memory Manager (Step 2 of 15)
 *
 * Layer 1 (Audio & Logic Core) — 0 DOM/UI/Canvas imports, strict TypeScript (zero type suppressions).
 *
 * Enforces deterministic iOS WKWebView RAM survival invariants:
 * - Atomic `Release-Before-Decode` protocol (`replaceDeckBufferSafely`) preventing
 *   650+ MB transient PCM spikes when swapping heavy 130 MB 48kHz/24-bit WAV tracks.
 * - Exclusive FIFO `decodeLock` mutex preventing parallel multi-deck WAV decodes.
 * - Strict 32 MiB (`ARCHITECTURE_LIMITS.MAX_PINNED_POOL_BYTES`) ceiling on pinned
 *   phrase slices, copied strictly via `copyFromChannel()` / `copyToChannel()` in
 *   64 KiB scratch chunks (zero `getChannelData()` copies).
 * - Real-time Jetsam pressure tier telemetry (`nominal` / `conservative_50` /
 *   `strict_65` / `critical_85`) including transient MIR worker buffers.
 */

import {
  ARCHITECTURE_LIMITS,
  type AudioMemoryPressureLevel,
  type AudioMemorySnapshot,
  type DeckId,
} from '../contracts';

/**
 * Structural subset of Web Audio `AudioBuffer` so all memory accounting and
 * `copyFromChannel`/`copyToChannel` slicing runs natively in headless Node without DOM hacks.
 */
export interface AudioBufferLike {
  readonly length: number;
  readonly numberOfChannels: number;
  readonly sampleRate: number;
  readonly duration: number;
  copyFromChannel(
    destination: Float32Array<ArrayBuffer>,
    channelNumber: number,
    bufferOffset?: number
  ): void;
  copyToChannel(
    source: Float32Array<ArrayBuffer>,
    channelNumber: number,
    bufferOffset?: number
  ): void;
}

export type DeviceMemoryProfile =
  | 'iphone_350mb'
  | 'iphone_400mb'
  | 'iphone_450mb'
  | 'desktop_1000mb';

export const DEVICE_MEMORY_BUDGET_BYTES: Readonly<Record<DeviceMemoryProfile, number>> =
  Object.freeze({
    iphone_350mb: 350 * 1024 * 1024,
    iphone_400mb: 400 * 1024 * 1024,
    iphone_450mb: 450 * 1024 * 1024,
    desktop_1000mb: 1000 * 1024 * 1024,
  });

export const DEFAULT_DEVICE_MEMORY_BUDGET_BYTES = DEVICE_MEMORY_BUDGET_BYTES.iphone_400mb;
const PINNED_SLICE_CHUNK_FRAMES = 16_384; // 16,384 samples * 4 bytes = 64 KiB scratch chunk
const FLOAT32_BYTES_PER_SAMPLE = 4;

export interface PinnedBufferEntry<T extends AudioBufferLike = AudioBufferLike> {
  readonly pinnedId: string;
  readonly buffer: T;
  readonly byteLength: number;
  readonly startSec: number;
  readonly endSec: number;
  readonly sampleRate: number;
  readonly numberOfChannels: number;
  readonly createdAtMs: number;
}

export class PinnedPoolLimitError extends Error {
  public readonly requestedBytes: number;
  public readonly availableBytes: number;
  public readonly limitBytes: number;

  constructor(requestedBytes: number, availableBytes: number, limitBytes: number) {
    super(
      `Pinned phrase pool limit exceeded: requested ${requestedBytes} bytes, available ${availableBytes} bytes, limit ${limitBytes} bytes`
    );
    this.name = 'PinnedPoolLimitError';
    this.requestedBytes = requestedBytes;
    this.availableBytes = availableBytes;
    this.limitBytes = limitBytes;
  }
}

export interface ReplaceDeckBufferParams<T extends AudioBufferLike> {
  readonly deckId: DeckId;
  readonly releaseCurrent: () => void | Promise<void>;
  readonly decodeNext: () => Promise<T>;
  readonly signal?: AbortSignal;
}

export interface ExtractPinnedSliceParams<T extends AudioBufferLike = AudioBufferLike> {
  readonly pinnedId: string;
  readonly sourceBuffer: AudioBufferLike;
  readonly startSec: number;
  readonly endSec: number;
  readonly createBuffer: (channels: number, length: number, sampleRate: number) => T;
}

export interface AudioMemoryManagerOptions {
  readonly deviceBudgetBytes?: number;
  readonly profile?: DeviceMemoryProfile;
  readonly pinnedPoolLimitBytes?: number;
  readonly activeAudioContextCount?: number;
  readonly yieldForGcImpl?: () => Promise<void>;
}

/**
 * Computes exact uncompressed 32-bit IEEE 754 float non-interleaved PCM byte weight:
 * `buffer.length * buffer.numberOfChannels * 4`.
 */
export function computeAudioBufferBytes(
  buffer: Pick<AudioBufferLike, 'length' | 'numberOfChannels'> | null | undefined
): number {
  if (!buffer) return 0;
  const frames = Number.isFinite(buffer.length) ? Math.max(0, Math.floor(buffer.length)) : 0;
  const channels = Number.isFinite(buffer.numberOfChannels)
    ? Math.max(0, Math.floor(buffer.numberOfChannels))
    : 0;
  return frames * channels * FLOAT32_BYTES_PER_SAMPLE;
}

/**
 * Classifies RAM pressure ratio against WebKit Jetsam thresholds:
 * - `< 0.50` -> `'nominal'`
 * - `>= 0.50 && < 0.65` -> `'conservative_50'`
 * - `>= 0.65 && < 0.85` -> `'strict_65'` (WebKit Strict Mode JIT drop)
 * - `>= 0.85` -> `'critical_85'` (imminent Jetsam Kill)
 */
export function classifyMemoryPressure(usageRatio: number): AudioMemoryPressureLevel {
  if (!Number.isFinite(usageRatio) || usageRatio < 0.5) {
    return 'nominal';
  }
  if (usageRatio < 0.65) {
    return 'conservative_50';
  }
  if (usageRatio < 0.85) {
    return 'strict_65';
  }
  return 'critical_85';
}

function defaultYieldForGc(): Promise<void> {
  return new Promise<void>((resolve) => {
    const scheduleTimer = (): void => {
      setTimeout(resolve, 0);
    };
    if (typeof queueMicrotask === 'function') {
      queueMicrotask(scheduleTimer);
    } else {
      void Promise.resolve().then(scheduleTimer);
    }
  });
}

export class AudioMemoryManager {
  private readonly deckBuffers: Record<DeckId, AudioBufferLike | null> = {
    A: null,
    B: null,
  };
  private readonly pinnedPhrases = new Map<string, PinnedBufferEntry>();
  private readonly listeners = new Set<(snapshot: AudioMemorySnapshot) => void>();
  private readonly decodeLockWaiters: Array<() => void> = [];
  private readonly yieldForGc: () => Promise<void>;
  private readonly pinnedPoolLimitBytes: number;

  private deviceBudgetBytes: number;
  private workerTransientBytes = 0;
  private activeAudioContextCount: number;
  private decodeLockHeld = false;

  constructor(options?: AudioMemoryManagerOptions) {
    if (options?.deviceBudgetBytes !== undefined) {
      this.deviceBudgetBytes = this.sanitizeBudgetBytes(options.deviceBudgetBytes);
    } else if (options?.profile !== undefined) {
      this.deviceBudgetBytes = DEVICE_MEMORY_BUDGET_BYTES[options.profile];
    } else {
      this.deviceBudgetBytes = DEFAULT_DEVICE_MEMORY_BUDGET_BYTES;
    }

    const rawPinnedLimit = options?.pinnedPoolLimitBytes ?? ARCHITECTURE_LIMITS.MAX_PINNED_POOL_BYTES;
    this.pinnedPoolLimitBytes = Math.min(
      ARCHITECTURE_LIMITS.MAX_PINNED_POOL_BYTES,
      Math.max(0, Math.floor(Number.isFinite(rawPinnedLimit) ? rawPinnedLimit : ARCHITECTURE_LIMITS.MAX_PINNED_POOL_BYTES))
    );

    const rawCtxCount = options?.activeAudioContextCount ?? 1;
    this.activeAudioContextCount = Number.isFinite(rawCtxCount) ? Math.max(0, Math.floor(rawCtxCount)) : 1;
    this.yieldForGc = options?.yieldForGcImpl ?? defaultYieldForGc;
  }

  private sanitizeBudgetBytes(bytes: number): number {
    if (!Number.isFinite(bytes) || bytes <= 0) {
      return DEFAULT_DEVICE_MEMORY_BUDGET_BYTES;
    }
    return Math.max(64 * 1024 * 1024, Math.floor(bytes));
  }

  public setDeviceProfile(profile: DeviceMemoryProfile): void {
    this.deviceBudgetBytes = DEVICE_MEMORY_BUDGET_BYTES[profile];
    this.emitSnapshot();
  }

  public setDeviceBudgetBytes(bytes: number): void {
    this.deviceBudgetBytes = this.sanitizeBudgetBytes(bytes);
    this.emitSnapshot();
  }

  public setActiveAudioContextCount(count: number): void {
    this.activeAudioContextCount = Number.isFinite(count) ? Math.max(0, Math.floor(count)) : 0;
    this.emitSnapshot();
  }

  /**
   * Tracks temporary Mid+Side PCM buffers held by the offline MIR worker so pressure
   * tiers reflect true peak RAM utilization.
   */
  public setWorkerTransientBytes(bytes: number): void {
    const sanitized = Number.isFinite(bytes) ? Math.max(0, Math.floor(bytes)) : 0;
    if (sanitized === this.workerTransientBytes) return;
    this.workerTransientBytes = sanitized;
    this.emitSnapshot();
  }

  public getDeckBuffer(deckId: DeckId): AudioBufferLike | null {
    return this.deckBuffers[deckId];
  }

  /**
   * Registers a pre-existing deck buffer directly (or `null` to clear).
   * Prefer `replaceDeckBufferSafely` for live WAV swaps.
   */
  public setDeckBuffer(deckId: DeckId, buffer: AudioBufferLike | null): void {
    this.deckBuffers[deckId] = buffer;
    this.emitSnapshot();
  }

  /**
   * Releases the deck's decoded buffer reference immediately and notifies subscribers.
   */
  public releaseDeck(deckId: DeckId): void {
    if (this.deckBuffers[deckId] === null) return;
    this.deckBuffers[deckId] = null;
    this.emitSnapshot();
  }

  public isDecodeLockHeld(): boolean {
    return this.decodeLockHeld;
  }

  private acquireDecodeLock(): Promise<void> {
    if (!this.decodeLockHeld) {
      this.decodeLockHeld = true;
      this.emitSnapshot();
      return Promise.resolve();
    }
    return new Promise<void>((resolve) => {
      this.decodeLockWaiters.push(resolve);
    });
  }

  private releaseDecodeLock(): void {
    const nextWaiter = this.decodeLockWaiters.shift();
    if (nextWaiter) {
      nextWaiter();
      return;
    }
    this.decodeLockHeld = false;
    this.emitSnapshot();
  }

  /**
   * Atomic Release-Before-Decode protocol serialized by the FIFO `decodeLock` mutex:
   * 1. Acquires exclusive `decodeLock` (guarantees zero parallel WAV decodes across Deck A & B).
   * 2. Calls `await releaseCurrent()` to stop & disconnect outgoing `AudioBufferSourceNode`.
   * 3. Clears `this.deckBuffers[deckId] = null` and broadcasts updated snapshot BEFORE decoding.
   * 4. Yields a microtask + macrotask (`queueMicrotask` + `setTimeout(0)`) for GC reclamation.
   * 5. Aborts cleanly if `signal?.aborted`.
   * 6. Runs `await decodeNext()` without retaining any intermediate encoded `ArrayBuffer`.
   * 7. Aborts cleanly without binding if `signal?.aborted` flipped during decode.
   * 8. Binds `nextBuffer` to `deckId`, broadcasts snapshot, and releases `decodeLock` in `finally`.
   */
  public async replaceDeckBufferSafely<T extends AudioBufferLike>(
    params: ReplaceDeckBufferParams<T>
  ): Promise<T | null> {
    await this.acquireDecodeLock();
    try {
      if (params.signal?.aborted) {
        return null;
      }

      await params.releaseCurrent();

      this.deckBuffers[params.deckId] = null;
      this.emitSnapshot();

      await this.yieldForGc();

      if (params.signal?.aborted) {
        return null;
      }

      const nextBuffer = await params.decodeNext();

      if (params.signal?.aborted) {
        this.deckBuffers[params.deckId] = null;
        this.emitSnapshot();
        return null;
      }

      this.deckBuffers[params.deckId] = nextBuffer;
      this.emitSnapshot();
      return nextBuffer;
    } finally {
      this.releaseDecodeLock();
    }
  }

  /**
   * Slices a bounded pinned phrase from `sourceBuffer` into a newly allocated buffer,
   * strictly enforcing `MAX_PINNED_POOL_BYTES` (32 MiB) BEFORE allocation and copying samples
   * exclusively via chunked `copyFromChannel()` -> `copyToChannel()` (64 KiB scratch chunk).
   */
  public extractPinnedSlice<T extends AudioBufferLike = AudioBufferLike>(
    params: ExtractPinnedSliceParams<T>
  ): PinnedBufferEntry<T> {
    const pinnedId = params.pinnedId.trim();
    if (pinnedId.length === 0) {
      throw new Error('extractPinnedSlice requires a non-empty pinnedId');
    }

    const { sourceBuffer } = params;
    const channels = Math.floor(sourceBuffer.numberOfChannels);
    const sampleRate = sourceBuffer.sampleRate;
    const sourceFrames = Math.floor(sourceBuffer.length);
    const duration = Number.isFinite(sourceBuffer.duration) && sourceBuffer.duration > 0
      ? sourceBuffer.duration
      : sampleRate > 0
        ? sourceFrames / sampleRate
        : 0;

    if (channels <= 0 || !Number.isFinite(sampleRate) || sampleRate <= 0 || sourceFrames <= 0) {
      throw new RangeError('Source AudioBufferLike has invalid channel count, sampleRate, or length');
    }

    const rawStart = Number.isFinite(params.startSec) ? params.startSec : 0;
    const rawEnd = Number.isFinite(params.endSec) ? params.endSec : duration;
    const clampedStart = Math.max(0, Math.min(duration, rawStart));
    const clampedEnd = Math.max(clampedStart, Math.min(duration, rawEnd));

    const startSample = Math.max(0, Math.min(sourceFrames, Math.floor(clampedStart * sampleRate)));
    const endSample = Math.max(startSample, Math.min(sourceFrames, Math.round(clampedEnd * sampleRate)));
    const frameCount = endSample - startSample;

    if (frameCount <= 0) {
      throw new RangeError(
        `extractPinnedSlice produced empty slice for [${clampedStart}s..${clampedEnd}s]`
      );
    }

    const sliceBytes = frameCount * channels * FLOAT32_BYTES_PER_SAMPLE;
    const existingEntry = this.pinnedPhrases.get(pinnedId);
    const existingBytes = existingEntry ? existingEntry.byteLength : 0;
    const currentPoolBytes = this.computePinnedPoolBytes();
    const basePoolBytes = currentPoolBytes - existingBytes;

    if (basePoolBytes + sliceBytes > this.pinnedPoolLimitBytes) {
      const availableBytes = Math.max(0, this.pinnedPoolLimitBytes - basePoolBytes);
      throw new PinnedPoolLimitError(sliceBytes, availableBytes, this.pinnedPoolLimitBytes);
    }

    const destBuffer = params.createBuffer(channels, frameCount, sampleRate);
    const chunkCapacity = Math.min(frameCount, PINNED_SLICE_CHUNK_FRAMES);
    const scratch = new Float32Array(chunkCapacity);

    for (let ch = 0; ch < channels; ch++) {
      let copied = 0;
      while (copied < frameCount) {
        const chunkLen = Math.min(chunkCapacity, frameCount - copied);
        const chunkView = chunkLen === chunkCapacity ? scratch : scratch.subarray(0, chunkLen);
        sourceBuffer.copyFromChannel(chunkView, ch, startSample + copied);
        destBuffer.copyToChannel(chunkView, ch, copied);
        copied += chunkLen;
      }
    }

    const entry: PinnedBufferEntry<T> = {
      pinnedId,
      buffer: destBuffer,
      byteLength: sliceBytes,
      startSec: clampedStart,
      endSec: clampedEnd,
      sampleRate,
      numberOfChannels: channels,
      createdAtMs: Date.now(),
    };

    this.pinnedPhrases.set(pinnedId, entry);
    this.emitSnapshot();
    return entry;
  }

  public getPinnedBuffer(pinnedId: string): AudioBufferLike | null {
    return this.pinnedPhrases.get(pinnedId)?.buffer ?? null;
  }

  public getPinnedEntry(pinnedId: string): PinnedBufferEntry | null {
    return this.pinnedPhrases.get(pinnedId) ?? null;
  }

  public releasePinned(pinnedId: string): boolean {
    const deleted = this.pinnedPhrases.delete(pinnedId);
    if (deleted) {
      this.emitSnapshot();
    }
    return deleted;
  }

  public releaseAllPinned(): number {
    const count = this.pinnedPhrases.size;
    if (count === 0) return 0;
    this.pinnedPhrases.clear();
    this.emitSnapshot();
    return count;
  }

  private computePinnedPoolBytes(): number {
    let total = 0;
    for (const entry of this.pinnedPhrases.values()) {
      total += entry.byteLength;
    }
    return total;
  }

  public getSnapshot(): AudioMemorySnapshot {
    const deckABytes = computeAudioBufferBytes(this.deckBuffers.A);
    const deckBBytes = computeAudioBufferBytes(this.deckBuffers.B);
    const decodedDeckBufferBytes = deckABytes + deckBBytes;
    const pinnedPoolBytes = this.computePinnedPoolBytes();
    const workerTransientBytes = this.workerTransientBytes;
    const totalBytes = decodedDeckBufferBytes + pinnedPoolBytes + workerTransientBytes;
    const budgetBytes = this.deviceBudgetBytes;
    const usageRatio = budgetBytes > 0 ? totalBytes / budgetBytes : 0;

    return {
      activeAudioContextCount: this.activeAudioContextCount,
      deckABytes,
      deckBBytes,
      decodedDeckBufferBytes,
      pinnedPoolBytes,
      pinnedPoolLimitBytes: this.pinnedPoolLimitBytes,
      workerTransientBytes,
      totalBytes,
      budgetBytes,
      usageRatio,
      decodeLockHeld: this.decodeLockHeld,
      pressureLevel: classifyMemoryPressure(usageRatio),
    };
  }

  public subscribe(listener: (snapshot: AudioMemorySnapshot) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private emitSnapshot(): void {
    if (this.listeners.size === 0) return;
    const snapshot = this.getSnapshot();
    for (const listener of this.listeners) {
      listener(snapshot);
    }
  }

  public dispose(): void {
    this.deckBuffers.A = null;
    this.deckBuffers.B = null;
    this.pinnedPhrases.clear();
    this.workerTransientBytes = 0;
    this.listeners.clear();
  }
}
