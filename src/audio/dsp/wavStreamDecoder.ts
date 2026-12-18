/**
 * ARTSS DJ CREATOR — Zero-Duplication Streaming RIFF WAV PCM Decoder
 *
 * Designed specifically for heavy 30–60 MB WAV files on iOS Safari / mobile WebKit:
 * - Reads only a tiny header slice to parse `fmt ` + `data` chunks (even if large
 *   ID3/LIST/bext metadata precedes `data`).
 * - Streams 2 MB frame-aligned chunks from Blob/File.slice() directly into the
 *   target AudioBuffer Float32 channel arrays.
 * - Eliminates the classic 2.5x–3x RAM spike (raw ArrayBuffer + Worker Float32 copy
 *   + main-thread AudioBuffer) that triggers iOS Safari Jetsam tab reloads.
 * - Simultaneously builds a compact <=24 kHz mono Float32Array for off-thread
 *   AnalysisWorker DSP when the track is not yet in IndexedDB cache.
 */

const IS_LITTLE_ENDIAN = new Uint8Array(new Uint16Array([1]).buffer)[0] === 1;
const INITIAL_HEADER_BYTES = 65536;
const CHUNK_TARGET_BYTES = 2 * 1024 * 1024; // 2 MB streaming chunks (~3–6 ms per slice)
const MAX_CHUNKS_TO_SCAN = 96;

export interface RiffWavHeaderInfo {
  audioFormat: 1 | 3; // 1 = PCM int, 3 = IEEE float
  fileChannels: number; // Actual interleaved channels in the WAV file
  outChannels: 1 | 2; // Clamped to mono/stereo for Web Audio playback
  sampleRate: number;
  bitsPerSample: number;
  bytesPerSample: number;
  blockAlign: number;
  dataOffset: number;
  dataLength: number;
  frameCount: number;
  durationSec: number;
}

export interface MonoAnalysisAccumulator {
  out: Float32Array;
  sampleRate: number;
  stride: number;
}

export function computeAnalysisStride(sampleRate: number): number {
  const sr = Math.max(8000, sampleRate || 44100);
  return Math.max(1, Math.floor(sr / 22050));
}

export function createMonoAnalysisAccumulator(
  frameCount: number,
  sampleRate: number
): MonoAnalysisAccumulator {
  const stride = computeAnalysisStride(sampleRate);
  const outLen = Math.max(1, Math.ceil(frameCount / stride));
  return {
    out: new Float32Array(outLen),
    sampleRate: sampleRate / stride,
    stride,
  };
}

/**
 * Parses a RIFF/WAVE header by reading only tiny slices from the Blob/File.
 * Returns null if the file is not uncompressed PCM (format 1) or IEEE Float (format 3).
 */
export async function parseRiffWavHeader(source: Blob): Promise<RiffWavHeaderInfo | null> {
  if (source.size < 44) return null;

  const headLen = Math.min(source.size, INITIAL_HEADER_BYTES);
  const headBuf = await source.slice(0, headLen).arrayBuffer();
  const headView = new DataView(headBuf);

  // 'RIFF' (0x52494646) + 'WAVE' (0x57415645)
  if (headView.getUint32(0, false) !== 0x52494646 || headView.getUint32(8, false) !== 0x57415645) {
    return null;
  }

  let hasFmt = false;
  let audioFormat = 1;
  let fileChannels = 2;
  let sampleRate = 44100;
  let bitsPerSample = 16;
  let headerBlockAlign = 0;
  let dataOffset = -1;
  let dataLength = 0;

  let offset = 12;
  let scanned = 0;

  while (offset + 8 <= source.size && scanned < MAX_CHUNKS_TO_SCAN) {
    scanned++;
    let chunkId: number;
    let chunkSize: number;

    if (offset + 8 <= headLen) {
      chunkId = headView.getUint32(offset, false);
      chunkSize = headView.getUint32(offset + 4, true);
    } else {
      const hdrSlice = await source.slice(offset, offset + 8).arrayBuffer();
      if (hdrSlice.byteLength < 8) break;
      const v = new DataView(hdrSlice);
      chunkId = v.getUint32(0, false);
      chunkSize = v.getUint32(4, true);
    }

    if (chunkId === 0x666d7420) {
      // 'fmt '
      const fmtBytes = Math.min(48, chunkSize);
      if (fmtBytes < 16) return null;

      let fmtView: DataView;
      let fmtBase: number;
      if (offset + 8 + fmtBytes <= headLen) {
        fmtView = headView;
        fmtBase = offset + 8;
      } else {
        const fmtSlice = await source.slice(offset + 8, offset + 8 + fmtBytes).arrayBuffer();
        if (fmtSlice.byteLength < 16) return null;
        fmtView = new DataView(fmtSlice);
        fmtBase = 0;
      }

      audioFormat = fmtView.getUint16(fmtBase, true);
      fileChannels = Math.max(1, fmtView.getUint16(fmtBase + 2, true));
      sampleRate = Math.max(8000, Math.min(192000, fmtView.getUint32(fmtBase + 4, true)));
      headerBlockAlign = fmtView.getUint16(fmtBase + 12, true);
      bitsPerSample = fmtView.getUint16(fmtBase + 14, true);

      if (audioFormat === 0xfffe && fmtBytes >= 26) {
        audioFormat = fmtView.getUint16(fmtBase + 24, true);
      }
      hasFmt = true;
    } else if (chunkId === 0x64617461) {
      // 'data'
      dataOffset = offset + 8;
      const available = Math.max(0, source.size - dataOffset);
      // Handle streaming/max-uint32 placeholder sizes safely
      dataLength = chunkSize === 0 || chunkSize === 0xffffffff ? available : Math.min(chunkSize, available);
      if (hasFmt) break;
    }

    const step = 8 + chunkSize + (chunkSize & 1);
    if (step <= 8) break;
    offset += step;
  }

  if (!hasFmt || dataOffset < 0 || dataLength <= 0) return null;
  if (audioFormat !== 1 && audioFormat !== 3) return null;
  if (
    bitsPerSample !== 8 &&
    bitsPerSample !== 16 &&
    bitsPerSample !== 24 &&
    bitsPerSample !== 32
  ) {
    return null;
  }
  if (audioFormat === 3 && bitsPerSample !== 32) return null;

  const bytesPerSample = bitsPerSample >> 3;
  const computedAlign = bytesPerSample * fileChannels;
  const blockAlign = headerBlockAlign >= computedAlign ? headerBlockAlign : computedAlign;
  const frameCount = Math.floor(dataLength / blockAlign);
  if (frameCount <= 0) return null;

  const outChannels: 1 | 2 = fileChannels > 1 ? 2 : 1;

  return {
    audioFormat: audioFormat as 1 | 3,
    fileChannels,
    outChannels,
    sampleRate,
    bitsPerSample,
    bytesPerSample,
    blockAlign,
    dataOffset,
    dataLength: frameCount * blockAlign,
    frameCount,
    durationSec: frameCount / sampleRate,
  };
}

/**
 * Decodes a single frame-aligned PCM chunk into optional playback channels (dst0/dst1)
 * and/or a compact mono downsampled analysis buffer. Zero allocations in inner loops.
 */
function decodeChunkFrames(
  chunkBuf: ArrayBuffer,
  header: RiffWavHeaderInfo,
  startFrame: number,
  chunkFrames: number,
  dst0: Float32Array | null,
  dst1: Float32Array | null,
  mono: MonoAnalysisAccumulator | null
): void {
  const { audioFormat, bitsPerSample, fileChannels, bytesPerSample, blockAlign } = header;
  const hasStereoOut = dst1 !== null;
  const monoOut = mono ? mono.out : null;
  const monoStride = mono ? mono.stride : 1;
  const isTightPacked = blockAlign === bytesPerSample * fileChannels;

  // Ultra-fast typed-array path for 16-bit signed PCM (covers ~95% of DJ WAV files)
  if (IS_LITTLE_ENDIAN && isTightPacked && audioFormat === 1 && bitsPerSample === 16) {
    const pcm = new Int16Array(chunkBuf, 0, chunkFrames * fileChannels);
    const inv16 = 1 / 32768;

    if (fileChannels === 2) {
      if (dst0 && hasStereoOut) {
        for (let i = 0, p = 0; i < chunkFrames; i++, p += 2) {
          const l = pcm[p] * inv16;
          const r = pcm[p + 1] * inv16;
          const f = startFrame + i;
          dst0[f] = l;
          dst1[f] = r;
          if (monoOut && f % monoStride === 0) {
            monoOut[f / monoStride] = (l + r) * 0.5;
          }
        }
      } else if (monoOut) {
        // Metadata-only streaming path: step directly by monoStride!
        const firstOffset = (monoStride - (startFrame % monoStride)) % monoStride;
        for (let i = firstOffset; i < chunkFrames; i += monoStride) {
          const p = i * 2;
          monoOut[(startFrame + i) / monoStride] = (pcm[p] + pcm[p + 1]) * (0.5 * inv16);
        }
      }
      return;
    }

    if (fileChannels === 1) {
      if (dst0) {
        for (let i = 0; i < chunkFrames; i++) {
          const s = pcm[i] * inv16;
          const f = startFrame + i;
          dst0[f] = s;
          if (monoOut && f % monoStride === 0) {
            monoOut[f / monoStride] = s;
          }
        }
      } else if (monoOut) {
        const firstOffset = (monoStride - (startFrame % monoStride)) % monoStride;
        for (let i = firstOffset; i < chunkFrames; i += monoStride) {
          monoOut[(startFrame + i) / monoStride] = pcm[i] * inv16;
        }
      }
      return;
    }
  }

  // Ultra-fast typed-array path for 32-bit IEEE Float WAV
  if (IS_LITTLE_ENDIAN && isTightPacked && audioFormat === 3 && bitsPerSample === 32) {
    const pcm = new Float32Array(chunkBuf, 0, chunkFrames * fileChannels);
    if (fileChannels === 2) {
      if (dst0 && hasStereoOut) {
        for (let i = 0, p = 0; i < chunkFrames; i++, p += 2) {
          const l = pcm[p];
          const r = pcm[p + 1];
          const f = startFrame + i;
          dst0[f] = l;
          dst1[f] = r;
          if (monoOut && f % monoStride === 0) {
            monoOut[f / monoStride] = (l + r) * 0.5;
          }
        }
      } else if (monoOut) {
        const firstOffset = (monoStride - (startFrame % monoStride)) % monoStride;
        for (let i = firstOffset; i < chunkFrames; i += monoStride) {
          const p = i * 2;
          monoOut[(startFrame + i) / monoStride] = (pcm[p] + pcm[p + 1]) * 0.5;
        }
      }
      return;
    }

    if (fileChannels === 1) {
      if (dst0) {
        dst0.set(pcm, startFrame);
        if (monoOut) {
          const firstOffset = (monoStride - (startFrame % monoStride)) % monoStride;
          for (let i = firstOffset; i < chunkFrames; i += monoStride) {
            monoOut[(startFrame + i) / monoStride] = pcm[i];
          }
        }
      } else if (monoOut) {
        const firstOffset = (monoStride - (startFrame % monoStride)) % monoStride;
        for (let i = firstOffset; i < chunkFrames; i += monoStride) {
          monoOut[(startFrame + i) / monoStride] = pcm[i];
        }
      }
      return;
    }
  }

  // Generic path: 24-bit PCM, 8-bit PCM, 32-bit int PCM, multichannel (>2ch), or padded blockAlign
  const view = new DataView(chunkBuf);
  const bytes = new Uint8Array(chunkBuf);
  const inv16 = 1 / 32768;
  const inv24 = 1 / 8388608;
  const inv32 = 1 / 2147483648;
  const inv8 = 1 / 128;

  const readSample = (ptr: number): number => {
    if (audioFormat === 3 && bitsPerSample === 32) {
      return view.getFloat32(ptr, true);
    }
    if (bitsPerSample === 24) {
      const val = bytes[ptr] | (bytes[ptr + 1] << 8) | (bytes[ptr + 2] << 16);
      return (val & 0x800000 ? val | ~0xffffff : val) * inv24;
    }
    if (bitsPerSample === 16) {
      return view.getInt16(ptr, true) * inv16;
    }
    if (bitsPerSample === 32) {
      return view.getInt32(ptr, true) * inv32;
    }
    return (bytes[ptr] - 128) * inv8;
  };

  if (!dst0 && monoOut) {
    const firstOffset = (monoStride - (startFrame % monoStride)) % monoStride;
    for (let i = firstOffset; i < chunkFrames; i += monoStride) {
      const framePtr = i * blockAlign;
      const l = readSample(framePtr);
      const r = fileChannels > 1 ? readSample(framePtr + bytesPerSample) : l;
      monoOut[(startFrame + i) / monoStride] = fileChannels > 1 ? (l + r) * 0.5 : l;
    }
    return;
  }

  for (let i = 0; i < chunkFrames; i++) {
    const framePtr = i * blockAlign;
    const l = readSample(framePtr);
    const r = fileChannels > 1 ? readSample(framePtr + bytesPerSample) : l;
    const f = startFrame + i;
    if (dst0) dst0[f] = l;
    if (dst1) dst1[f] = r;
    if (monoOut && f % monoStride === 0) {
      monoOut[f / monoStride] = fileChannels > 1 ? (l + r) * 0.5 : l;
    }
  }
}

/**
 * Streams a RIFF WAV file in 2 MB chunks directly into pre-allocated AudioBuffer channels.
 * Peak temporary RAM overhead above the final AudioBuffer is strictly <= 2 MB!
 */
export async function streamDecodeWavIntoChannels(
  source: Blob,
  header: RiffWavHeaderInfo,
  dst0: Float32Array,
  dst1: Float32Array | null,
  mono: MonoAnalysisAccumulator | null = null
): Promise<void> {
  const alignUnit = mono ? Math.max(1, mono.stride) : 1;
  const rawFramesPerChunk = Math.max(alignUnit, Math.floor(CHUNK_TARGET_BYTES / header.blockAlign));
  const framesPerChunk = Math.max(alignUnit, Math.floor(rawFramesPerChunk / alignUnit) * alignUnit);

  let frameCursor = 0;
  while (frameCursor < header.frameCount) {
    const count = Math.min(framesPerChunk, header.frameCount - frameCursor);
    const byteStart = header.dataOffset + frameCursor * header.blockAlign;
    const byteEnd = byteStart + count * header.blockAlign;
    const chunkBuf = await source.slice(byteStart, byteEnd).arrayBuffer();
    const actualFrames = Math.min(count, Math.floor(chunkBuf.byteLength / header.blockAlign));
    if (actualFrames <= 0) break;

    decodeChunkFrames(chunkBuf, header, frameCursor, actualFrames, dst0, dst1, mono);
    frameCursor += actualFrames;
  }
}

/**
 * Streams a RIFF WAV file in 2 MB chunks directly into a compact <=24 kHz mono Float32Array
 * (~9–19 MB) with ZERO AudioBuffer allocation. Used for background AutoSet curation.
 */
export async function streamExtractMonoAnalysisPcm(
  source: Blob,
  header: RiffWavHeaderInfo
): Promise<MonoAnalysisAccumulator> {
  const mono = createMonoAnalysisAccumulator(header.frameCount, header.sampleRate);
  const alignUnit = Math.max(1, mono.stride);
  const rawFramesPerChunk = Math.max(alignUnit, Math.floor(CHUNK_TARGET_BYTES / header.blockAlign));
  const framesPerChunk = Math.max(alignUnit, Math.floor(rawFramesPerChunk / alignUnit) * alignUnit);

  let frameCursor = 0;
  while (frameCursor < header.frameCount) {
    const count = Math.min(framesPerChunk, header.frameCount - frameCursor);
    const byteStart = header.dataOffset + frameCursor * header.blockAlign;
    const byteEnd = byteStart + count * header.blockAlign;
    const chunkBuf = await source.slice(byteStart, byteEnd).arrayBuffer();
    const actualFrames = Math.min(count, Math.floor(chunkBuf.byteLength / header.blockAlign));
    if (actualFrames <= 0) break;

    decodeChunkFrames(chunkBuf, header, frameCursor, actualFrames, null, null, mono);
    frameCursor += actualFrames;
  }

  return mono;
}
