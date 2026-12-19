/**
 * ARTSS DJ CREATOR — Layer 2 Dedicated DSP Analysis Web Worker
 *
 * Strictly off-main-thread processing with zero-copy Transferable ArrayBuffers:
 * - Single-pass unified DSP analysis (BPM/Beatgrid, Camelot Key, ITU-R BS.1770-4 LUFS,
 *   4x True Peak, 960-bin 3-band spectral waveform, phrase & structure segments).
 * - Dead full-file WAV decoding was removed in favor of 2 MB streaming decode
 *   (`StreamingWavDecoder.ts`), eliminating 2.5x RAM spikes on mobile browsers.
 */

import {
  runUnifiedTrackAnalysis,
  type UnifiedTrackAnalysis,
} from '../audio/dsp/trackAnalysisCore';

interface WorkerPostMessageScope {
  postMessage(message: unknown, transfer?: Transferable[]): void;
}

export interface AnalyzePcmRequest {
  type: 'analyze-pcm';
  requestId: number;
  ch0: Float32Array;
  ch1: Float32Array | null;
  sampleRate: number;
  durationSec: number;
}

export type AnalysisWorkerRequest = AnalyzePcmRequest;

export interface AnalyzePcmResponse {
  type: 'analyze-pcm-result';
  requestId: number;
  ok: boolean;
  error?: string;
  analysis?: UnifiedTrackAnalysis;
}

export type AnalysisWorkerResponse = AnalyzePcmResponse;

function collectSpectralTransferables(analysis?: UnifiedTrackAnalysis): Transferable[] {
  if (!analysis) return [];
  const s = analysis.spectral;
  const uniqueBuffers = new Set<ArrayBufferLike>([
    s.low.buffer,
    s.mid.buffer,
    s.high.buffer,
    s.peak.buffer,
    analysis.barEnergy.buffer,
    analysis.barBass.buffer,
    analysis.barVocal.buffer,
    analysis.vocalMidDensity.buffer,
    analysis.barCentroid.buffer,
    analysis.barNovelty.buffer,
    analysis.chromaProfile.buffer,
  ]);
  return Array.from(uniqueBuffers) as Transferable[];
}

self.onmessage = (event: MessageEvent<AnalysisWorkerRequest>) => {
  const msg = event.data;
  if (!msg || msg.type !== 'analyze-pcm') return;

  let ch0: Float32Array | null = msg.ch0;
  let ch1: Float32Array | null = msg.ch1 ?? ch0;
  try {
    const analysis = runUnifiedTrackAnalysis(ch0, ch1, msg.sampleRate, msg.durationSec);
    // Explicitly release transferred PCM buffers before posting result back
    ch0 = null;
    ch1 = null;
    const transfers = collectSpectralTransferables(analysis);
    const res: AnalyzePcmResponse = {
      type: 'analyze-pcm-result',
      requestId: msg.requestId,
      ok: true,
      analysis,
    };
    (self as unknown as WorkerPostMessageScope).postMessage(res, transfers);
  } catch (err) {
    ch0 = null;
    ch1 = null;
    const fail: AnalyzePcmResponse = {
      type: 'analyze-pcm-result',
      requestId: msg.requestId,
      ok: false,
      error: err instanceof Error ? err.message : 'PCM analysis failed',
    };
    self.postMessage(fail);
  }
};
