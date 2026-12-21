/**
 * ARTSS DJ CREATOR — Layer 2 MIR Phrase Analyzer Client (Step 8 of 15)
 *
 * Orchestrates:
 * 1. Authoritative on-disk analysis cache via `NativeFileStore` (`analysis/<key>.json`, ZERO IndexedDB).
 * 2. Chunked `copyFromChannel()` Mid/Side downsampling to 11,025 Hz (ZERO `getChannelData()`).
 * 3. Off-main-thread execution in `mirPhrase.worker.ts` via Transferable ArrayBuffers
 *    (with deterministic async inline fallback when `Worker` is unavailable).
 * 4. Strict `AudioMemoryManager.setWorkerTransientBytes(...)` peak RAM accounting —
 *    guaranteed reset to `0` in `finally` on success, error, or abort.
 * 5. Race-condition protection via `AbortSignal` + per-deck superseding cancellation.
 */

import type { AudioBufferLike, AudioMemoryManager } from '../audio/AudioMemoryManager';
import {
  MIR_ANALYSIS_SCHEMA_VERSION,
  type DeckId,
  type MirWorkerRequest,
  type MirWorkerResponse,
  type PhraseSlot,
  type TrackAnalysisResult,
} from '../contracts';
import type { NativeFileStore } from '../storage/NativeFileStore';
import {
  TARGET_ANALYSIS_SR,
  analyzeMirPhrases,
  extractDownsampledMidSide,
} from '../workers/MirPhraseCore';

export interface MirWorkerLike {
  onmessage: ((event: MessageEvent<MirWorkerResponse>) => void) | null;
  onerror: ((event: Event) => void) | null;
  postMessage(message: MirWorkerRequest, transfer?: Transferable[]): void;
  terminate(): void;
}

export interface MirPhraseAnalyzerClientOptions {
  readonly fileStore: NativeFileStore;
  readonly memoryManager: AudioMemoryManager;
  readonly createWorker?: () => MirWorkerLike | null;
  readonly targetSampleRate?: number;
}

export interface AnalyzeDeckBufferParams {
  readonly deckId?: DeckId | null;
  readonly trackId: string;
  readonly signature: string;
  readonly buffer: AudioBufferLike;
  readonly knownBpm?: number;
  readonly knownBeatOffsetSec?: number;
  readonly signal?: AbortSignal;
}

export interface AnalyzeDeckBufferOutput {
  readonly result: TrackAnalysisResult;
  readonly fromCache: boolean;
  readonly cachePath: string | null;
  readonly workerTransientBytesPeak: number;
}

export class MirAnalysisAbortedError extends Error {
  public readonly jobId: number;

  constructor(jobId: number, reason = 'MIR analysis aborted') {
    super(reason);
    this.name = 'MirAnalysisAbortedError';
    this.jobId = jobId;
  }
}

interface SerializedMirCacheRecord {
  readonly schemaVersion: number;
  readonly signature: string;
  readonly trackId: string;
  readonly durationSec: number;
  readonly sampleRate: number;
  readonly bpm: number;
  readonly bpmConfidence: number;
  readonly beatOffsetSec: number;
  readonly firstDownbeatSec: number;
  readonly barDurationSec: number;
  readonly numBars: number;
  readonly camelotKey: string;
  readonly keyConfidence: number;
  readonly integratedLufs: number;
  readonly autoGainDb: number;
  readonly truePeakDbfs: number;
  readonly phraseSlots: readonly [PhraseSlot, PhraseSlot, PhraseSlot, PhraseSlot];
  readonly waveformColumns: number;
  readonly waveformDurationSec: number;
  readonly waveformBandsBase64: string;
  readonly analysisTimeMs: number;
  readonly ssmBytes: number;
}

interface PendingWorkerJob {
  readonly resolve: (result: TrackAnalysisResult) => void;
  readonly reject: (err: Error) => void;
}

interface ActiveDeckJob {
  readonly jobId: number;
  readonly controller: AbortController;
}

const BASE64_CHARS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

function encodeUint8Base64(bytes: Uint8Array): string {
  const len = bytes.length;
  if (len === 0) return '';
  const parts: string[] = [];
  for (let i = 0; i < len; i += 3) {
    const b0 = bytes[i] ?? 0;
    const hasB1 = i + 1 < len;
    const hasB2 = i + 2 < len;
    const b1 = hasB1 ? (bytes[i + 1] ?? 0) : 0;
    const b2 = hasB2 ? (bytes[i + 2] ?? 0) : 0;

    const c0 = b0 >> 2;
    const c1 = ((b0 & 0x03) << 4) | (b1 >> 4);
    const c2 = ((b1 & 0x0f) << 2) | (b2 >> 6);
    const c3 = b2 & 0x3f;

    parts.push(
      BASE64_CHARS.charAt(c0),
      BASE64_CHARS.charAt(c1),
      hasB1 ? BASE64_CHARS.charAt(c2) : '=',
      hasB2 ? BASE64_CHARS.charAt(c3) : '='
    );
  }
  return parts.join('');
}

const BASE64_LUT = new Int16Array(128).fill(-1);
for (let i = 0; i < BASE64_CHARS.length; i++) {
  BASE64_LUT[BASE64_CHARS.charCodeAt(i)] = i;
}

function decodeBase64Uint8(encoded: string): Uint8Array<ArrayBuffer> | null {
  if (encoded.length === 0) return new Uint8Array(0);
  if (encoded.length % 4 !== 0) return null;

  let pad = 0;
  if (encoded.endsWith('==')) pad = 2;
  else if (encoded.endsWith('=')) pad = 1;

  const outLen = (encoded.length / 4) * 3 - pad;
  if (outLen < 0) return null;
  const out = new Uint8Array(outLen);

  let outIdx = 0;
  for (let i = 0; i < encoded.length; i += 4) {
    const code0 = encoded.charCodeAt(i);
    const code1 = encoded.charCodeAt(i + 1);
    const code2 = encoded.charCodeAt(i + 2);
    const code3 = encoded.charCodeAt(i + 3);

    const v0 = code0 < 128 ? (BASE64_LUT[code0] ?? -1) : -1;
    const v1 = code1 < 128 ? (BASE64_LUT[code1] ?? -1) : -1;
    const isPad2 = code2 === 61;
    const isPad3 = code3 === 61;
    const v2 = isPad2 ? 0 : code2 < 128 ? (BASE64_LUT[code2] ?? -1) : -1;
    const v3 = isPad3 ? 0 : code3 < 128 ? (BASE64_LUT[code3] ?? -1) : -1;

    if (v0 < 0 || v1 < 0 || v2 < 0 || v3 < 0) return null;

    const triple = (v0 << 18) | (v1 << 12) | (v2 << 6) | v3;
    if (outIdx < outLen) out[outIdx++] = (triple >> 16) & 0xff;
    if (!isPad2 && outIdx < outLen) out[outIdx++] = (triple >> 8) & 0xff;
    if (!isPad3 && outIdx < outLen) out[outIdx++] = triple & 0xff;
  }

  return out;
}

function fnv1a32String(text: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return (h >>> 0).toString(16).padStart(8, '0');
}

export function buildMirCacheKey(signature: string): string {
  const cleaned = signature.replace(/[^a-zA-Z0-9._-]/g, '_').replace(/^\.+/, '');
  const hash = fnv1a32String(signature);
  if (cleaned.length > 0 && cleaned.length <= 96 && cleaned === signature) {
    return `mir_v${MIR_ANALYSIS_SCHEMA_VERSION}_${cleaned}`;
  }
  const prefix = cleaned.slice(0, 72) || 'sig';
  return `mir_v${MIR_ANALYSIS_SCHEMA_VERSION}_${prefix}_${hash}`;
}

function serializeMirAnalysis(
  signature: string,
  result: TrackAnalysisResult
): SerializedMirCacheRecord {
  return {
    schemaVersion: result.schemaVersion,
    signature,
    trackId: result.trackId,
    durationSec: result.durationSec,
    sampleRate: result.sampleRate,
    bpm: result.bpm,
    bpmConfidence: result.bpmConfidence,
    beatOffsetSec: result.beatOffsetSec,
    firstDownbeatSec: result.firstDownbeatSec,
    barDurationSec: result.barDurationSec,
    numBars: result.numBars,
    camelotKey: result.camelotKey,
    keyConfidence: result.keyConfidence,
    integratedLufs: result.integratedLufs,
    autoGainDb: result.autoGainDb,
    truePeakDbfs: result.truePeakDbfs,
    phraseSlots: result.phraseSlots,
    waveformColumns: result.waveform.columns,
    waveformDurationSec: result.waveform.durationSec,
    waveformBandsBase64: encodeUint8Base64(result.waveform.bands),
    analysisTimeMs: result.analysisTimeMs,
    ssmBytes: result.ssmBytes,
  };
}

function deserializeMirAnalysis(
  raw: SerializedMirCacheRecord | null,
  expectedSignature: string,
  expectedDurationSec: number
): TrackAnalysisResult | null {
  if (!raw || typeof raw !== 'object') return null;
  if (raw.schemaVersion !== MIR_ANALYSIS_SCHEMA_VERSION) return null;
  if (raw.signature !== expectedSignature) return null;
  if (!Number.isFinite(raw.durationSec) || raw.durationSec < 0) return null;
  if (
    Number.isFinite(expectedDurationSec) &&
    expectedDurationSec > 0 &&
    Math.abs(raw.durationSec - expectedDurationSec) > 0.5
  ) {
    return null;
  }
  if (!Array.isArray(raw.phraseSlots) || raw.phraseSlots.length !== 4) return null;
  if (
    typeof raw.waveformColumns !== 'number' ||
    !Number.isInteger(raw.waveformColumns) ||
    raw.waveformColumns <= 0 ||
    typeof raw.waveformBandsBase64 !== 'string'
  ) {
    return null;
  }

  const bands = decodeBase64Uint8(raw.waveformBandsBase64);
  if (!bands || bands.length !== raw.waveformColumns * 3) return null;

  return {
    trackId: raw.trackId,
    signature: raw.signature,
    schemaVersion: raw.schemaVersion,
    durationSec: raw.durationSec,
    sampleRate: raw.sampleRate,
    bpm: raw.bpm,
    bpmConfidence: raw.bpmConfidence,
    beatOffsetSec: raw.beatOffsetSec,
    firstDownbeatSec: raw.firstDownbeatSec,
    barDurationSec: raw.barDurationSec,
    numBars: raw.numBars,
    camelotKey: raw.camelotKey,
    keyConfidence: raw.keyConfidence,
    integratedLufs: raw.integratedLufs,
    autoGainDb: raw.autoGainDb,
    truePeakDbfs: raw.truePeakDbfs,
    phraseSlots: raw.phraseSlots,
    waveform: {
      columns: raw.waveformColumns,
      durationSec: raw.waveformDurationSec,
      bands,
    },
    analysisTimeMs: raw.analysisTimeMs,
    ssmBytes: raw.ssmBytes,
  };
}

function defaultCreateMirWorker(): MirWorkerLike | null {
  if (typeof Worker === 'undefined') return null;
  try {
    return new Worker(new URL('../workers/mirPhrase.worker.ts', import.meta.url), {
      type: 'module',
    }) as unknown as MirWorkerLike;
  } catch {
    return null;
  }
}

export class MirPhraseAnalyzerClient {
  private readonly fileStore: NativeFileStore;
  private readonly memoryManager: AudioMemoryManager;
  private readonly createWorkerFn: () => MirWorkerLike | null;
  private readonly targetSampleRate: number;

  private worker: MirWorkerLike | null = null;
  private workerInitFailed = false;
  private nextJobId = 1;
  private disposed = false;

  private readonly pendingWorkerJobs = new Map<number, PendingWorkerJob>();
  private readonly activeDeckJobs = new Map<DeckId, ActiveDeckJob>();
  private readonly activeJobTransientBytes = new Map<number, number>();

  constructor(options: MirPhraseAnalyzerClientOptions) {
    this.fileStore = options.fileStore;
    this.memoryManager = options.memoryManager;
    this.createWorkerFn = options.createWorker ?? defaultCreateMirWorker;
    this.targetSampleRate = options.targetSampleRate ?? TARGET_ANALYSIS_SR;
  }

  private syncWorkerTransientBytes(): void {
    let total = 0;
    for (const bytes of this.activeJobTransientBytes.values()) {
      total += bytes;
    }
    this.memoryManager.setWorkerTransientBytes(total);
  }

  private setJobTransientBytes(jobId: number, bytes: number): void {
    if (bytes > 0) {
      this.activeJobTransientBytes.set(jobId, bytes);
    } else {
      this.activeJobTransientBytes.delete(jobId);
    }
    this.syncWorkerTransientBytes();
  }

  private ensureWorker(): MirWorkerLike | null {
    if (this.disposed) return null;
    if (this.worker) return this.worker;
    if (this.workerInitFailed) return null;

    const created = this.createWorkerFn();
    if (!created) {
      this.workerInitFailed = true;
      return null;
    }

    created.onmessage = (event: MessageEvent<MirWorkerResponse>): void => {
      const msg = event.data;
      if (!msg) return;
      const pending = this.pendingWorkerJobs.get(msg.jobId);
      if (!pending) return;
      this.pendingWorkerJobs.delete(msg.jobId);
      if (msg.ok) {
        pending.resolve(msg.result);
      } else {
        pending.reject(new Error(msg.error || 'MIR worker failed'));
      }
    };

    created.onerror = (): void => {
      this.workerInitFailed = true;
      this.rejectAllWorkerJobs(new Error('MIR worker terminated unexpectedly'));
      try {
        created.terminate();
      } catch {
        // Ignore termination failure
      }
      this.worker = null;
    };

    this.worker = created;
    return created;
  }

  private rejectAllWorkerJobs(err: Error): void {
    for (const pending of this.pendingWorkerJobs.values()) {
      pending.reject(err);
    }
    this.pendingWorkerJobs.clear();
  }

  /**
   * Cancels any currently active analysis job on the specified deck.
   */
  public cancelDeckJob(deckId: DeckId): void {
    const existing = this.activeDeckJobs.get(deckId);
    if (!existing) return;
    this.activeDeckJobs.delete(deckId);
    existing.controller.abort();
    this.setJobTransientBytes(existing.jobId, 0);

    const pending = this.pendingWorkerJobs.get(existing.jobId);
    if (pending) {
      this.pendingWorkerJobs.delete(existing.jobId);
      pending.reject(new MirAnalysisAbortedError(existing.jobId, `Superseded on deck ${deckId}`));
    }
    if (this.worker) {
      try {
        this.worker.postMessage({ type: 'mir-cancel', jobId: existing.jobId });
      } catch {
        // Ignore cancel post failure
      }
    }
  }

  /**
   * Analyzes an `AudioBufferLike` (or serves instantaneously from `NativeFileStore` disk cache).
   * - Cache hit: returns immediately without allocating Mid/Side PCM or waking the Worker.
   * - Cache miss: downsamples via chunked `copyFromChannel()`, updates `AudioMemoryManager`
   *   transient RAM, executes in Web Worker (or async inline fallback), persists JSON under
   *   `analysis/<key>.json`, and unconditionally resets `workerTransientBytes` in `finally`.
   */
  public async analyzeDeckBuffer(
    params: AnalyzeDeckBufferParams
  ): Promise<AnalyzeDeckBufferOutput> {
    if (this.disposed) {
      throw new Error('MirPhraseAnalyzerClient has been disposed');
    }

    const deckId = params.deckId ?? null;
    const jobId = this.nextJobId++;

    // Supersede any in-flight job on the same deck immediately
    if (deckId !== null) {
      this.cancelDeckJob(deckId);
    }

    const internalController = new AbortController();
    if (deckId !== null) {
      this.activeDeckJobs.set(deckId, { jobId, controller: internalController });
    }

    const onExternalAbort = (): void => {
      internalController.abort();
    };
    if (params.signal) {
      if (params.signal.aborted) {
        internalController.abort();
      } else {
        params.signal.addEventListener('abort', onExternalAbort, { once: true });
      }
    }

    const isAborted = (): boolean => this.disposed || internalController.signal.aborted;
    const throwIfAborted = (): void => {
      if (isAborted()) {
        throw new MirAnalysisAbortedError(jobId);
      }
    };

    const cacheKey = buildMirCacheKey(params.signature);
    let workerTransientBytesPeak = 0;

    try {
      throwIfAborted();

      // 1. Check authoritative NativeFileStore disk cache first (ZERO PCM allocs on hit!)
      const cachedRaw = await this.fileStore.loadAnalysisJson<SerializedMirCacheRecord>(cacheKey);
      throwIfAborted();

      const cached = deserializeMirAnalysis(cachedRaw, params.signature, params.buffer.duration);
      if (cached) {
        return {
          result: cached,
          fromCache: true,
          cachePath: `analysis/${cacheKey}.json`,
          workerTransientBytesPeak: 0,
        };
      }

      // 2. Chunked copyFromChannel() Mid/Side extraction (0 getChannelData())
      const extracted = extractDownsampledMidSide(params.buffer, this.targetSampleRate);
      throwIfAborted();

      let mid: Float32Array<ArrayBuffer> | null = extracted.mid;
      let side: Float32Array<ArrayBuffer> | null = extracted.side;
      workerTransientBytesPeak = extracted.totalBytes;

      // Register transient worker RAM BEFORE dispatching analysis
      this.setJobTransientBytes(jobId, workerTransientBytesPeak);

      // 3. Dispatch to Web Worker (Transferable) or deterministic async inline fallback
      const worker = this.ensureWorker();
      let result: TrackAnalysisResult;

      if (worker) {
        const transfers: Transferable[] = [mid.buffer];
        if (side !== null) transfers.push(side.buffer);

        const req: MirWorkerRequest = {
          type: 'mir-analyze',
          jobId,
          trackId: params.trackId,
          deckId,
          sampleRate: extracted.sampleRate,
          durationSec: extracted.durationSec,
          mid,
          side,
          knownBpm: params.knownBpm,
          knownBeatOffsetSec: params.knownBeatOffsetSec,
        };

        // Release main-thread references immediately before Transferable handoff
        mid = null;
        side = null;

        result = await this.runWorkerJob(worker, req, transfers, internalController.signal);
      } else {
        // Async macrotask yield so AbortSignal superseding & workerTransientBytes > 0 are observable
        await this.yieldMacrotask(internalController.signal, jobId);
        throwIfAborted();

        const localMid = mid;
        const localSide = side;
        mid = null;
        side = null;

        result = analyzeMirPhrases({
          trackId: params.trackId,
          signature: params.signature,
          mid: localMid,
          side: localSide,
          sampleRate: extracted.sampleRate,
          durationSec: extracted.durationSec,
          knownBpm: params.knownBpm,
          knownBeatOffsetSec: params.knownBeatOffsetSec,
        });
      }

      throwIfAborted();

      const stampedResult: TrackAnalysisResult =
        result.signature === params.signature
          ? result
          : { ...result, signature: params.signature };

      // 4. Persist compact JSON (~7–15 KiB) to NativeFileStore (zero IndexedDB)
      const serialized = serializeMirAnalysis(params.signature, stampedResult);
      const cachePath = await this.fileStore.saveAnalysisJson(cacheKey, serialized);
      throwIfAborted();

      return {
        result: stampedResult,
        fromCache: false,
        cachePath,
        workerTransientBytesPeak,
      };
    } finally {
      if (params.signal) {
        params.signal.removeEventListener('abort', onExternalAbort);
      }
      if (deckId !== null) {
        const current = this.activeDeckJobs.get(deckId);
        if (current && current.jobId === jobId) {
          this.activeDeckJobs.delete(deckId);
        }
      }
      this.pendingWorkerJobs.delete(jobId);
      // Unconditionally clear transient RAM on success, error, OR abort
      this.setJobTransientBytes(jobId, 0);
    }
  }

  private runWorkerJob(
    worker: MirWorkerLike,
    req: Extract<MirWorkerRequest, { type: 'mir-analyze' }>,
    transfers: Transferable[],
    signal: AbortSignal
  ): Promise<TrackAnalysisResult> {
    return new Promise<TrackAnalysisResult>((resolve, reject) => {
      if (signal.aborted) {
        reject(new MirAnalysisAbortedError(req.jobId));
        return;
      }

      const onAbort = (): void => {
        this.pendingWorkerJobs.delete(req.jobId);
        try {
          worker.postMessage({ type: 'mir-cancel', jobId: req.jobId });
        } catch {
          // Ignore cancel post failure
        }
        reject(new MirAnalysisAbortedError(req.jobId));
      };

      signal.addEventListener('abort', onAbort, { once: true });

      this.pendingWorkerJobs.set(req.jobId, {
        resolve: (res) => {
          signal.removeEventListener('abort', onAbort);
          resolve(res);
        },
        reject: (err) => {
          signal.removeEventListener('abort', onAbort);
          reject(err);
        },
      });

      try {
        worker.postMessage(req, transfers);
      } catch (err) {
        signal.removeEventListener('abort', onAbort);
        this.pendingWorkerJobs.delete(req.jobId);
        reject(err instanceof Error ? err : new Error('Failed to post message to MIR worker'));
      }
    });
  }

  private yieldMacrotask(signal: AbortSignal, jobId: number): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      if (signal.aborted) {
        reject(new MirAnalysisAbortedError(jobId));
        return;
      }
      const onAbort = (): void => {
        clearTimeout(timer);
        reject(new MirAnalysisAbortedError(jobId));
      };
      const timer = setTimeout(() => {
        signal.removeEventListener('abort', onAbort);
        resolve();
      }, 0);
      signal.addEventListener('abort', onAbort, { once: true });
    });
  }

  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;

    for (const active of this.activeDeckJobs.values()) {
      active.controller.abort();
    }
    this.activeDeckJobs.clear();
    this.rejectAllWorkerJobs(new MirAnalysisAbortedError(0, 'MirPhraseAnalyzerClient disposed'));

    if (this.worker) {
      try {
        this.worker.terminate();
      } catch {
        // Ignore termination failure
      }
      this.worker = null;
    }

    this.activeJobTransientBytes.clear();
    this.memoryManager.setWorkerTransientBytes(0);
  }
}
