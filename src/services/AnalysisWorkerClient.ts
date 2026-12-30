/**
 * ARTSS DJ CREATOR — Layer 2 Async Analysis & Decoding Client
 *
 * Coordinates:
 * 1. Fast file content signature (head/tail 16KB FNV-1a hash)
 * 2. Persistent IndexedDB cache (AnalysisCacheDB)
 * 3. Off-main-thread Web Worker (analysis.worker.ts) with Transferable ArrayBuffers
 * 4. LRU WavBufferPool hit reuse so identical tracks are never decoded twice
 * 5. Zero main-thread UI freeze on heavy 30–60 MB WAV files & background AutoSet curation
 */

import type { AudioCore } from '../audio/AudioCore';
import {
  runUnifiedTrackAnalysis,
  type UnifiedTrackAnalysis,
} from '../audio/dsp/trackAnalysisCore';
import {
  downsampleAudioBufferTo11kMono,
  fetchLocalAssetResponse,
  isLocalAssetResponseOk,
  parseRiffWavHeader,
  streamingWavDecoder,
} from '../audio/dsp/StreamingWavDecoder';
import { AnalysisCacheDB, computeFileSignature } from '../storage/AnalysisCacheDB';
import type {
  AnalysisWorkerRequest,
  AnalysisWorkerResponse,
  AnalyzePcmResponse,
} from '../workers/analysis.worker';

export { isLocalAssetResponseOk };

export interface LoadedTrackPayload {
  signature: string;
  buffer: AudioBuffer;
  analysis: UnifiedTrackAnalysis;
  fromAnalysisCache: boolean;
  fromBufferPool: boolean;
}

interface PendingJob {
  resolve: (res: AnalysisWorkerResponse) => void;
  reject: (err: Error) => void;
}

function stripId3Header(arr: ArrayBuffer): ArrayBuffer | null {
  const bytes = new Uint8Array(arr);
  if (bytes.length > 10 && bytes[0] === 0x49 && bytes[1] === 0x44 && bytes[2] === 0x33) {
    const id3Size =
      ((bytes[6] & 0x7f) << 21) |
      ((bytes[7] & 0x7f) << 14) |
      ((bytes[8] & 0x7f) << 7) |
      (bytes[9] & 0x7f);
    const start = Math.min(bytes.length - 4, 10 + id3Size);
    return start > 0 ? arr.slice(start) : null;
  }
  return null;
}

function decodeAudioNative(ctx: AudioContext, arr: ArrayBuffer): Promise<AudioBuffer> {
  return new Promise((resolve, reject) => {
    try {
      const p = ctx.decodeAudioData(
        arr,
        (decoded) => resolve(decoded),
        (err) => reject(err ?? new Error('decodeAudioData failed'))
      );
      if (p && typeof p.catch === 'function') p.catch(() => {});
    } catch (err) {
      reject(err instanceof Error ? err : new Error('decodeAudioData threw'));
    }
  });
}

function isMobileMemoryConstrained(): boolean {
  if (typeof navigator === 'undefined') return false;
  const ua = navigator.userAgent || '';
  const isIos =
    /iPad|iPhone|iPod/i.test(ua) ||
    (navigator.platform === 'MacIntel' && (navigator.maxTouchPoints ?? 0) > 1);
  return isIos || /Android|Mobile/i.test(ua);
}

const MOBILE_IDLE_WORKER_TERMINATE_MS = 2000;

export class AnalysisWorkerClient {
  public readonly cache = new AnalysisCacheDB();

  private worker: Worker | null = null;
  private workerFailed = false;
  private idleTerminateTimer: ReturnType<typeof setTimeout> | null = null;
  private nextRequestId = 1;
  private readonly pending = new Map<number, PendingJob>();

  private clearIdleTerminateTimer(): void {
    if (this.idleTerminateTimer !== null) {
      clearTimeout(this.idleTerminateTimer);
      this.idleTerminateTimer = null;
    }
  }

  private scheduleIdleWorkerReclaim(): void {
    if (!isMobileMemoryConstrained()) return;
    if (!this.worker || this.pending.size > 0) return;
    this.clearIdleTerminateTimer();
    this.idleTerminateTimer = setTimeout(() => {
      this.idleTerminateTimer = null;
      if (this.pending.size === 0 && this.worker) {
        try {
          this.worker.terminate();
        } catch {
          // ignore
        }
        this.worker = null;
      }
    }, MOBILE_IDLE_WORKER_TERMINATE_MS);
  }

  private ensureWorker(): Worker | null {
    this.clearIdleTerminateTimer();
    if (this.worker) return this.worker;
    if (this.workerFailed || typeof Worker === 'undefined') return null;
    try {
      const w = new Worker(new URL('../workers/analysis.worker.ts', import.meta.url), {
        type: 'module',
      });
      w.onmessage = (event: MessageEvent<AnalysisWorkerResponse>) => {
        const res = event.data;
        if (!res) return;
        const job = this.pending.get(res.requestId);
        if (!job) return;
        this.pending.delete(res.requestId);
        job.resolve(res);
        if (this.pending.size === 0) {
          this.scheduleIdleWorkerReclaim();
        }
      };
      w.onerror = () => {
        this.clearIdleTerminateTimer();
        this.workerFailed = true;
        this.rejectAll(new Error('AnalysisWorker terminated unexpectedly'));
        try {
          w.terminate();
        } catch {
          // ignore
        }
        this.worker = null;
      };
      this.worker = w;
      return w;
    } catch {
      this.workerFailed = true;
      return null;
    }
  }

  private rejectAll(err: Error): void {
    for (const job of this.pending.values()) {
      job.reject(err);
    }
    this.pending.clear();
  }

  private postToWorker<T extends AnalysisWorkerResponse>(
    req: AnalysisWorkerRequest,
    transfers: Transferable[]
  ): Promise<T> {
    this.clearIdleTerminateTimer();
    const w = this.ensureWorker();
    if (!w) {
      return Promise.reject(new Error('AnalysisWorker unavailable'));
    }
    return new Promise<T>((resolve, reject) => {
      this.pending.set(req.requestId, {
        resolve: (res) => resolve(res as T),
        reject,
      });
      w.postMessage(req, transfers);
    });
  }

  /**
   * Loads a local or Capacitor WebViewAssetHandler URL (respecting `status === 0` via
   * `isLocalAssetResponseOk`), streaming uncompressed WAV directly via `ReadableStream`
   * when possible or falling back to Blob/File decoding for compressed formats.
   */
  public async loadLocalAssetUrl(
    url: string,
    fileName: string,
    audioCore: AudioCore,
    targetDeckId?: import('../types').DeckId,
    targetIsIdle = false
  ): Promise<LoadedTrackPayload> {
    const res = await fetchLocalAssetResponse(url);
    const contentType = (res.headers?.get('content-type') ?? '').toLowerCase();
    const isLikelyWav = /\.wav(?:$|\?)/i.test(fileName) || /\.wav(?:$|\?)/i.test(url) || contentType.includes('wav');
    const contentLenHeader = res.headers?.get('content-length');
    const totalBytes = contentLenHeader ? Number.parseInt(contentLenHeader, 10) : undefined;

    if (isLikelyWav && res.body) {
      const ctx = await audioCore.init();
      const signature = `url:${url}:${Number.isFinite(totalBytes) ? totalBytes : 0}`;
      const cachedAnalysis = await this.cache.get(signature);
      const pooledBuffer = audioCore.wavPool.get(signature);
      if (pooledBuffer && cachedAnalysis) {
        try {
          await res.body.cancel();
        } catch {
          // ignore
        }
        return {
          signature,
          buffer: pooledBuffer,
          analysis: cachedAnalysis,
          fromAnalysisCache: true,
          fromBufferPool: true,
        };
      }
      if (targetDeckId) {
        audioCore.prepareMemoryForIncomingWav(targetDeckId, targetIsIdle);
      }
      let streamed = await streamingWavDecoder.decodeReadableStream(res.body, ctx, {
        totalBytes: Number.isFinite(totalBytes) ? totalBytes : undefined,
        extractAnalysisMono: !cachedAnalysis,
      });
      if (streamed) {
        const buffer = streamed.buffer;
        const durationSec = streamed.header.durationSec;
        let monoBuf: Float32Array | null = streamed.analysisMono;
        const monoSr = streamed.analysisSampleRate;
        streamed = null;

        let analysis: UnifiedTrackAnalysis;
        if (cachedAnalysis) {
          monoBuf = null;
          analysis = cachedAnalysis;
        } else if (monoBuf) {
          analysis = await this.analyzeMonoPcmOffThread(monoBuf, monoSr, durationSec);
          monoBuf = null;
          await this.cache.set(signature, analysis);
        } else {
          analysis = await this.analyzeAudioBufferOffThread(buffer);
          await this.cache.set(signature, analysis);
        }

        return {
          signature,
          buffer,
          analysis,
          fromAnalysisCache: Boolean(cachedAnalysis),
          fromBufferPool: false,
        };
      }
    }

    const blob = await res.blob();
    const file = new File([blob], fileName, { type: blob.type || 'audio/wav' });
    return this.loadAndAnalyzeTrack(file, audioCore, targetDeckId, targetIsIdle);
  }

  /**
   * Decodes + analyzes a track for active playback on Deck A/B without freezing main thread.
   * Uses IndexedDB analysis cache + LRU WavBufferPool + Zero-OOM StreamingWavDecoder (4 MB chunks
   * + `copyToChannel`) + 11,025 Hz anti-aliased mono Transferable AnalysisWorker.
   */
  public async loadAndAnalyzeTrack(
    file: File,
    audioCore: AudioCore,
    targetDeckId?: import('../types').DeckId,
    targetIsIdle = false
  ): Promise<LoadedTrackPayload> {
    const ctx = await audioCore.init();
    const signature = await computeFileSignature(file);
    const cachedAnalysis = await this.cache.get(signature);
    const pooledBuffer = audioCore.wavPool.get(signature);

    // Fast path: both AudioBuffer (LRU pool) and Analysis (IndexedDB/mem) already ready
    if (pooledBuffer && cachedAnalysis) {
      return {
        signature,
        buffer: pooledBuffer,
        analysis: cachedAnalysis,
        fromAnalysisCache: true,
        fromBufferPool: true,
      };
    }

    // If AudioBuffer is pooled but analysis missing, run worker analysis only (11 kHz mono)
    if (pooledBuffer && !cachedAnalysis) {
      const analysis = await this.analyzeAudioBufferOffThread(pooledBuffer);
      await this.cache.set(signature, analysis);
      return {
        signature,
        buffer: pooledBuffer,
        analysis,
        fromAnalysisCache: false,
        fromBufferPool: true,
      };
    }

    // Pool miss: proactively evict unpinned reserve buffers (and idle outgoing deck buffer)
    // BEFORE allocating a heavy 30–80 MB WAV so peak RAM stays safely below iOS Jetsam limits.
    if (targetDeckId) {
      audioCore.prepareMemoryForIncomingWav(targetDeckId, targetIsIdle);
    }

    // Zero-duplication streaming RIFF-WAV path (Step 9):
    // Allocates target AudioBuffer ONCE, streams <= 4 MB chunks into reusable 256 KB Float32 scratch,
    // writes via AudioBuffer.copyToChannel(), and produces an 11,025 Hz mono buffer in one pass.
    const wavHeader = await parseRiffWavHeader(file);
    if (wavHeader) {
      let streamed = await streamingWavDecoder.decodeBlob(file, ctx, {
        extractAnalysisMono: !cachedAnalysis,
        preParsedHeader: wavHeader,
      });

      if (streamed) {
        const buffer = streamed.buffer;
        let monoPcm: Float32Array | null = streamed.analysisMono;
        const monoSr = streamed.analysisSampleRate;
        const durationSec = streamed.header.durationSec;
        // Release StreamingWavDecodeResult wrapper immediately
        streamed = null;

        let analysis: UnifiedTrackAnalysis;
        if (cachedAnalysis) {
          monoPcm = null;
          analysis = cachedAnalysis;
        } else if (monoPcm) {
          analysis = await this.analyzeMonoPcmOffThread(monoPcm, monoSr, durationSec);
          // Explicitly drop reference right after Transferable send & IndexedDB persistence
          monoPcm = null;
          await this.cache.set(signature, analysis);
        } else {
          analysis = await this.analyzeAudioBufferOffThread(buffer);
          await this.cache.set(signature, analysis);
        }

        return {
          signature,
          buffer,
          analysis,
          fromAnalysisCache: Boolean(cachedAnalysis),
          fromBufferPool: false,
        };
      }
    }

    // Compressed audio fallback (MP3 / FLAC / M4A / OGG / AAC) or non-PCM WAV codec (e.g. ADPCM)
    // Avoid upfront backupForId3 RAM doubling: only re-read from `file` if primary decode fails on ID3!
    let rawBuffer: ArrayBuffer | null = await file.arrayBuffer();
    const hadId3 =
      rawBuffer.byteLength > 10 &&
      rawBuffer.byteLength <= 24 * 1024 * 1024 &&
      new Uint8Array(rawBuffer, 0, 3).every((b, i) => b === (i === 0 ? 0x49 : i === 1 ? 0x44 : 0x33));
    let decoded: AudioBuffer;
    try {
      try {
        decoded = await decodeAudioNative(ctx, rawBuffer);
      } catch (err) {
        rawBuffer = null;
        if (hadId3) {
          const retryRaw = await file.arrayBuffer();
          const stripped = stripId3Header(retryRaw);
          if (stripped && stripped.byteLength > 64) {
            decoded = await decodeAudioNative(ctx, stripped);
          } else {
            throw err;
          }
        } else {
          throw err;
        }
      }
    } catch {
      throw new Error(`Unable to decode audio file: ${file.name}`);
    } finally {
      rawBuffer = null;
    }

    const analysis = cachedAnalysis ?? (await this.analyzeAudioBufferOffThread(decoded));
    if (!cachedAnalysis) {
      await this.cache.set(signature, analysis);
    }

    return {
      signature,
      buffer: decoded,
      analysis,
      fromAnalysisCache: Boolean(cachedAnalysis),
      fromBufferPool: false,
    };
  }

  /**
   * Lightweight metadata/analysis scan for background AutoSet queue curation.
   * - Hits IndexedDB first (instant, 0 decode).
   * - For WAV files: streams <= 4 MB chunks directly into a compact 11,025 Hz mono buffer
   *   (8.83–17.66 MB for 3.5–7 min tracks) and transfers it to AnalysisWorker (ZERO AudioBuffer).
   * - For compressed files: decodes temporarily, extracts 11,025 Hz mono PCM to Worker, releases immediately.
   */
  public async analyzeMetadataOnly(
    file: File,
    audioCore: AudioCore
  ): Promise<{ signature: string; analysis: UnifiedTrackAnalysis }> {
    const signature = await computeFileSignature(file);
    const cached = await this.cache.get(signature);
    if (cached) {
      return { signature, analysis: cached };
    }

    const wavHeader = await parseRiffWavHeader(file);
    if (wavHeader) {
      let extracted = await streamingWavDecoder.extractMonoAnalysis11k(file, wavHeader);
      if (extracted) {
        let monoOut: Float32Array | null = extracted.out;
        const monoSr = extracted.sampleRate;
        extracted = null;
        const analysis = await this.analyzeMonoPcmOffThread(monoOut, monoSr, wavHeader.durationSec);
        monoOut = null;
        await this.cache.set(signature, analysis);
        return { signature, analysis };
      }
    }

    const ctx = await audioCore.init();
    let rawBuffer: ArrayBuffer | null = await file.arrayBuffer();
    let decoded: AudioBuffer | null = null;
    try {
      decoded = await decodeAudioNative(ctx, rawBuffer);
    } finally {
      rawBuffer = null;
    }
    const analysis = await this.analyzeAudioBufferOffThread(decoded);
    decoded = null;
    await this.cache.set(signature, analysis);
    return { signature, analysis };
  }

  private async analyzeMonoPcmOffThread(
    ch0: Float32Array,
    sampleRate: number,
    durationSec: number
  ): Promise<UnifiedTrackAnalysis> {
    const worker = this.ensureWorker();
    if (worker) {
      try {
        const res = await this.postToWorker<AnalyzePcmResponse>(
          {
            type: 'analyze-pcm',
            requestId: this.nextRequestId++,
            ch0,
            ch1: null,
            sampleRate,
            durationSec,
          },
          [ch0.buffer]
        );
        if (res.ok && res.analysis) {
          return res.analysis;
        }
      } catch {
        // Fallback below if worker errored
      }
    }
    return runUnifiedTrackAnalysis(ch0, ch0, sampleRate, durationSec);
  }

  private async analyzeAudioBufferOffThread(buffer: AudioBuffer): Promise<UnifiedTrackAnalysis> {
    let downsampled: { ch0: Float32Array; sampleRate: number } | null =
      downsampleAudioBufferTo11kMono(buffer);
    const ch0 = downsampled.ch0;
    const sr = downsampled.sampleRate;
    downsampled = null;
    return this.analyzeMonoPcmOffThread(ch0, sr, buffer.duration);
  }

  public dispose(): void {
    this.clearIdleTerminateTimer();
    if (this.worker) {
      try {
        this.worker.terminate();
      } catch {
        // ignore
      }
      this.worker = null;
    }
    this.rejectAll(new Error('AnalysisWorkerClient disposed'));
    this.cache.clearMemory();
  }
}
