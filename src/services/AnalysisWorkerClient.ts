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
import { AnalysisCacheDB, computeFileSignature } from '../storage/AnalysisCacheDB';
import type {
  AnalysisWorkerRequest,
  AnalysisWorkerResponse,
  AnalyzePcmResponse,
  DecodeWavResponse,
} from '../workers/analysis.worker';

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

function hasRiffWavMagic(header: ArrayBuffer): boolean {
  if (header.byteLength < 12) return false;
  const view = new DataView(header);
  return view.getUint32(0, false) === 0x52494646 && view.getUint32(8, false) === 0x57415645;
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

/**
 * Downsamples an AudioBuffer into lightweight <=22050 Hz planar Float32Arrays (~2–4 MB)
 * for zero-copy Transferable analysis in AnalysisWorker without detaching the AudioBuffer.
 */
function extractAnalysisPcmCopy(buffer: AudioBuffer): {
  ch0: Float32Array;
  ch1: Float32Array | null;
  sampleRate: number;
} {
  const srcSr = Math.max(8000, buffer.sampleRate || 44100);
  const stride = srcSr > 28000 ? 2 : 1;
  const outSr = srcSr / stride;
  const src0 = buffer.getChannelData(0);
  const outLen = Math.ceil(src0.length / stride);
  const ch0 = new Float32Array(outLen);
  if (stride === 1) {
    ch0.set(src0);
  } else {
    for (let i = 0, o = 0; i < src0.length; i += stride, o++) {
      ch0[o] = src0[i];
    }
  }

  let ch1: Float32Array | null = null;
  if (buffer.numberOfChannels > 1) {
    const src1 = buffer.getChannelData(1);
    ch1 = new Float32Array(outLen);
    if (stride === 1) {
      ch1.set(src1);
    } else {
      for (let i = 0, o = 0; i < src1.length; i += stride, o++) {
        ch1[o] = src1[i];
      }
    }
  }

  return { ch0, ch1, sampleRate: outSr };
}

export class AnalysisWorkerClient {
  public readonly cache = new AnalysisCacheDB();

  private worker: Worker | null = null;
  private workerFailed = false;
  private nextRequestId = 1;
  private readonly pending = new Map<number, PendingJob>();

  private ensureWorker(): Worker | null {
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
      };
      w.onerror = () => {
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
   * Decodes + analyzes a track for active playback on Deck A/B without freezing main thread.
   * Uses IndexedDB analysis cache + LRU WavBufferPool + Transferable AnalysisWorker.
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

    // If AudioBuffer is pooled but analysis missing, run worker analysis only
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
    // BEFORE allocating a heavy 30–60 MB WAV so peak RAM never spikes past iOS Safari limits.
    if (targetDeckId) {
      audioCore.prepareMemoryForIncomingWav(targetDeckId, targetIsIdle);
    }

    // Check first 12 bytes to detect RIFF WAV without reading whole file twice
    const magicBuf = await file.slice(0, 12).arrayBuffer();
    const isWav = hasRiffWavMagic(magicBuf);

    if (isWav) {
      const rawBuffer = await file.arrayBuffer();
      const worker = this.ensureWorker();
      if (worker) {
        const res = await this.postToWorker<DecodeWavResponse>(
          {
            type: 'decode-wav',
            requestId: this.nextRequestId++,
            rawBuffer,
            needAnalysis: !cachedAnalysis,
            returnPcm: true,
          },
          [rawBuffer]
        );

        if (res.ok && res.ch0) {
          const channels = res.ch1 ? [res.ch0, res.ch1] : [res.ch0];
          const buffer = audioCore.createAudioBufferFromChannels(channels, res.sampleRate);
          const analysis =
            cachedAnalysis ??
            res.analysis ??
            (await this.analyzeAudioBufferOffThread(buffer));

          if (!cachedAnalysis) {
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
        // Fallback if WAV had non-PCM codec (e.g. ADPCM): re-read and decode natively
        const retryBuf = await file.arrayBuffer();
        const decoded = await decodeAudioNative(ctx, retryBuf);
        const analysis = cachedAnalysis ?? (await this.analyzeAudioBufferOffThread(decoded));
        if (!cachedAnalysis) await this.cache.set(signature, analysis);
        return {
          signature,
          buffer: decoded,
          analysis,
          fromAnalysisCache: Boolean(cachedAnalysis),
          fromBufferPool: false,
        };
      }
    }

    // Compressed audio path (MP3 / FLAC / M4A / OGG / AAC) or Worker fallback
    const rawBuffer = await file.arrayBuffer();
    let decoded: AudioBuffer;
    let backupForId3: ArrayBuffer | null = null;
    try {
      // Keep a lightweight copy only if ID3 header exists so we avoid doubling RAM unnecessarily
      const hasId3 =
        rawBuffer.byteLength > 10 &&
        rawBuffer.byteLength <= 24 * 1024 * 1024 &&
        new Uint8Array(rawBuffer, 0, 3).every((b, i) => b === (i === 0 ? 0x49 : i === 1 ? 0x44 : 0x33));
      backupForId3 = hasId3 ? rawBuffer.slice(0) : null;
      try {
        decoded = await decodeAudioNative(ctx, rawBuffer);
      } catch (err) {
        if (backupForId3) {
          const stripped = stripId3Header(backupForId3);
          backupForId3 = null;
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
      backupForId3 = null;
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
   * - For WAV files: runs entirely in AnalysisWorker with returnPcm=false (NEVER allocates AudioBuffer on main thread!).
   * - For compressed files: decodes temporarily, extracts downsampled PCM to Worker, releases immediately.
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

    const magicBuf = await file.slice(0, 12).arrayBuffer();
    if (hasRiffWavMagic(magicBuf) && this.ensureWorker()) {
      const rawBuffer = await file.arrayBuffer();
      const res = await this.postToWorker<DecodeWavResponse>(
        {
          type: 'decode-wav',
          requestId: this.nextRequestId++,
          rawBuffer,
          needAnalysis: true,
          returnPcm: false,
        },
        [rawBuffer]
      );
      if (res.ok && res.analysis) {
        await this.cache.set(signature, res.analysis);
        return { signature, analysis: res.analysis };
      }
    }

    const ctx = await audioCore.init();
    const rawBuffer = await file.arrayBuffer();
    const decoded = await decodeAudioNative(ctx, rawBuffer);
    const analysis = await this.analyzeAudioBufferOffThread(decoded);
    await this.cache.set(signature, analysis);
    return { signature, analysis };
  }

  private async analyzeAudioBufferOffThread(buffer: AudioBuffer): Promise<UnifiedTrackAnalysis> {
    const { ch0, ch1, sampleRate } = extractAnalysisPcmCopy(buffer);
    const worker = this.ensureWorker();
    if (worker) {
      try {
        const transfers: Transferable[] = [ch0.buffer];
        if (ch1) transfers.push(ch1.buffer);
        const res = await this.postToWorker<AnalyzePcmResponse>(
          {
            type: 'analyze-pcm',
            requestId: this.nextRequestId++,
            ch0,
            ch1,
            sampleRate,
            durationSec: buffer.duration,
          },
          transfers
        );
        if (res.ok && res.analysis) {
          return res.analysis;
        }
      } catch {
        // Fallback below if worker errored
      }
    }
    return runUnifiedTrackAnalysis(ch0, ch1 ?? ch0, sampleRate, buffer.duration);
  }

  public dispose(): void {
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
