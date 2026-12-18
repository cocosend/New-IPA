/**
 * ARTSS DJ CREATOR — Layer 2 Dedicated Analysis & WAV Decoding Web Worker
 *
 * Strictly off-main-thread processing with Transferable ArrayBuffers:
 * 1. Direct RIFF WAV PCM decoding (8/16/24/32-bit int + 32-bit float + Extensible)
 * 2. Unified single-pass DSP analysis (BPM/Beatgrid, Camelot Key, ITU-R BS.1770-4 LUFS,
 *    4x True Peak, 960-bin 3-band spectral waveform, phrase markers)
 * 3. Zero-copy Transferable responses (transfers decoded Float32 channels & spectral peaks)
 */

import {
  runUnifiedTrackAnalysis,
  type UnifiedTrackAnalysis,
} from '../audio/dsp/trackAnalysisCore';

interface WorkerPostMessageScope {
  postMessage(message: unknown, transfer?: Transferable[]): void;
}

export interface DecodeWavRequest {
  type: 'decode-wav';
  requestId: number;
  rawBuffer: ArrayBuffer;
  needAnalysis: boolean;
  returnPcm: boolean;
}

export interface AnalyzePcmRequest {
  type: 'analyze-pcm';
  requestId: number;
  ch0: Float32Array;
  ch1: Float32Array | null;
  sampleRate: number;
  durationSec: number;
}

export type AnalysisWorkerRequest = DecodeWavRequest | AnalyzePcmRequest;

export interface DecodeWavResponse {
  type: 'decode-wav-result';
  requestId: number;
  ok: boolean;
  error?: string;
  sampleRate: number;
  durationSec: number;
  numChannels: number;
  ch0?: Float32Array;
  ch1?: Float32Array;
  analysis?: UnifiedTrackAnalysis;
}

export interface AnalyzePcmResponse {
  type: 'analyze-pcm-result';
  requestId: number;
  ok: boolean;
  error?: string;
  analysis?: UnifiedTrackAnalysis;
}

export type AnalysisWorkerResponse = DecodeWavResponse | AnalyzePcmResponse;

interface DecodedWavPcm {
  sampleRate: number;
  numChannels: number;
  durationSec: number;
  ch0: Float32Array;
  ch1: Float32Array;
}

function parseRiffWavInWorker(arr: ArrayBuffer): DecodedWavPcm | null {
  if (arr.byteLength < 44) return null;
  const view = new DataView(arr);
  if (view.getUint32(0, false) !== 0x52494646 || view.getUint32(8, false) !== 0x57415645) {
    return null;
  }

  let audioFormat = 1;
  let numChannels = 2;
  let sampleRate = 44100;
  let bitsPerSample = 16;
  let dataOffset = -1;
  let dataLength = 0;

  let offset = 12;
  while (offset + 8 <= arr.byteLength) {
    const chunkId = view.getUint32(offset, false);
    const chunkSize = view.getUint32(offset + 4, true);
    if (chunkId === 0x666d7420) {
      audioFormat = view.getUint16(offset + 8, true);
      numChannels = Math.max(1, Math.min(2, view.getUint16(offset + 10, true)));
      sampleRate = Math.max(8000, Math.min(192000, view.getUint32(offset + 12, true)));
      bitsPerSample = view.getUint16(offset + 22, true);
      if (audioFormat === 0xfffe && chunkSize >= 40 && offset + 32 <= arr.byteLength) {
        audioFormat = view.getUint16(offset + 32, true);
      }
    } else if (chunkId === 0x64617461) {
      dataOffset = offset + 8;
      dataLength = Math.min(chunkSize, arr.byteLength - dataOffset);
      break;
    }
    offset += 8 + chunkSize + (chunkSize % 2);
  }

  if (dataOffset < 0 || dataLength <= 0 || (audioFormat !== 1 && audioFormat !== 3)) {
    return null;
  }

  const bytesPerSample = Math.max(1, bitsPerSample >> 3);
  const frameCount = Math.floor(dataLength / (bytesPerSample * numChannels));
  if (frameCount <= 0) return null;

  const ch0 = new Float32Array(frameCount);
  const ch1 = numChannels > 1 ? new Float32Array(frameCount) : ch0;

  if (audioFormat === 1 && bitsPerSample === 16 && dataOffset % 2 === 0) {
    const pcm = new Int16Array(arr, dataOffset, frameCount * numChannels);
    const inv16 = 1 / 32768;
    if (numChannels === 1) {
      for (let i = 0; i < frameCount; i++) ch0[i] = pcm[i] * inv16;
    } else {
      for (let i = 0, p = 0; i < frameCount; i++, p += 2) {
        ch0[i] = pcm[p] * inv16;
        ch1[i] = pcm[p + 1] * inv16;
      }
    }
    return {
      sampleRate,
      numChannels,
      durationSec: frameCount / sampleRate,
      ch0,
      ch1,
    };
  }

  if (audioFormat === 3 && bitsPerSample === 32 && dataOffset % 4 === 0) {
    const pcm = new Float32Array(arr, dataOffset, frameCount * numChannels);
    if (numChannels === 1) {
      ch0.set(pcm);
    } else {
      for (let i = 0, p = 0; i < frameCount; i++, p += 2) {
        ch0[i] = pcm[p];
        ch1[i] = pcm[p + 1];
      }
    }
    return {
      sampleRate,
      numChannels,
      durationSec: frameCount / sampleRate,
      ch0,
      ch1,
    };
  }

  let ptr = dataOffset;
  for (let i = 0; i < frameCount; i++) {
    for (let c = 0; c < numChannels; c++) {
      let sample = 0;
      if (audioFormat === 3 && bitsPerSample === 32) {
        sample = view.getFloat32(ptr, true);
      } else if (bitsPerSample === 16) {
        sample = view.getInt16(ptr, true) / 32768;
      } else if (bitsPerSample === 24) {
        const val =
          view.getUint8(ptr) | (view.getUint8(ptr + 1) << 8) | (view.getUint8(ptr + 2) << 16);
        sample = (val & 0x800000 ? val | ~0xffffff : val) / 8388608;
      } else if (bitsPerSample === 8) {
        sample = (view.getUint8(ptr) - 128) / 128;
      } else if (bitsPerSample === 32) {
        sample = view.getInt32(ptr, true) / 2147483648;
      }
      ptr += bytesPerSample;
      if (c === 0) ch0[i] = sample;
      else ch1[i] = sample;
    }
  }

  return {
    sampleRate,
    numChannels,
    durationSec: frameCount / sampleRate,
    ch0,
    ch1,
  };
}

function collectSpectralTransferables(analysis?: UnifiedTrackAnalysis): Transferable[] {
  if (!analysis) return [];
  const s = analysis.spectral;
  return [
    s.low.buffer,
    s.mid.buffer,
    s.high.buffer,
    s.peak.buffer,
    analysis.barEnergy.buffer,
    analysis.barBass.buffer,
    analysis.barVocal.buffer,
  ];
}

self.onmessage = (event: MessageEvent<AnalysisWorkerRequest>) => {
  const msg = event.data;
  if (!msg) return;

  if (msg.type === 'decode-wav') {
    try {
      const parsed = parseRiffWavInWorker(msg.rawBuffer);
      if (!parsed) {
        const fail: DecodeWavResponse = {
          type: 'decode-wav-result',
          requestId: msg.requestId,
          ok: false,
          error: 'Not a supported PCM RIFF WAV',
          sampleRate: 44100,
          durationSec: 0,
          numChannels: 0,
        };
        self.postMessage(fail);
        return;
      }

      const analysis = msg.needAnalysis
        ? runUnifiedTrackAnalysis(parsed.ch0, parsed.ch1, parsed.sampleRate, parsed.durationSec)
        : undefined;

      const transfers: Transferable[] = collectSpectralTransferables(analysis);
      const res: DecodeWavResponse = {
        type: 'decode-wav-result',
        requestId: msg.requestId,
        ok: true,
        sampleRate: parsed.sampleRate,
        durationSec: parsed.durationSec,
        numChannels: parsed.numChannels,
        analysis,
      };

      if (msg.returnPcm) {
        res.ch0 = parsed.ch0;
        transfers.push(parsed.ch0.buffer);
        if (parsed.numChannels > 1 && parsed.ch1 !== parsed.ch0) {
          res.ch1 = parsed.ch1;
          transfers.push(parsed.ch1.buffer);
        }
      }

      (self as unknown as WorkerPostMessageScope).postMessage(res, transfers);
    } catch (err) {
      const fail: DecodeWavResponse = {
        type: 'decode-wav-result',
        requestId: msg.requestId,
        ok: false,
        error: err instanceof Error ? err.message : 'WAV worker decode failed',
        sampleRate: 44100,
        durationSec: 0,
        numChannels: 0,
      };
      self.postMessage(fail);
    }
    return;
  }

  if (msg.type === 'analyze-pcm') {
    try {
      const ch0 = msg.ch0;
      const ch1 = msg.ch1 ?? ch0;
      const analysis = runUnifiedTrackAnalysis(ch0, ch1, msg.sampleRate, msg.durationSec);
      const transfers = collectSpectralTransferables(analysis);
      const res: AnalyzePcmResponse = {
        type: 'analyze-pcm-result',
        requestId: msg.requestId,
        ok: true,
        analysis,
      };
      (self as unknown as WorkerPostMessageScope).postMessage(res, transfers);
    } catch (err) {
      const fail: AnalyzePcmResponse = {
        type: 'analyze-pcm-result',
        requestId: msg.requestId,
        ok: false,
        error: err instanceof Error ? err.message : 'PCM analysis failed',
      };
      self.postMessage(fail);
    }
  }
};
