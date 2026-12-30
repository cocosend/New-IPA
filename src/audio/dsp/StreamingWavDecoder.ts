/**
 * ARTSS DJ CREATOR — Layer 1/2 Zero-OOM Streaming RIFF-WAV Decoder (Step 9)
 *
 * Engineered for heavy 40–100 MB uncompressed WAV files on iOS WebKit / Capacitor:
 * - Parses RIFF/WAVE headers (`fmt ` + `data`) supporting 8/16/24/32-bit PCM,
 *   32-bit IEEE Float (`format 3`), and `WAVE_FORMAT_EXTENSIBLE` (`0xFFFE`).
 * - Allocates the destination `AudioBuffer` ONCE (`createBuffer`), then streams
 *   the file body via `ReadableStream` or 4 MB frame-aligned chunks into a small
 *   reusable Float32 scratch pair (`2 × 128 KB = 256 KB`) and commits directly via
 *   `audioBuffer.copyToChannel(chunk, ch, frameOffset)`.
 *   Total peak scratch memory (raw chunk + Float32 scratch) stays strictly <= 4.5 MB!
 * - Simultaneously builds an anti-aliased 11,025 Hz mono Float32Array (8.83–17.66 MB
 *   for 3.5–7 min tracks vs 77–154 MB full stereo) for zero-copy Transferable analysis.
 * - Includes `isLocalAssetResponseOk(res)` guarding against `status === 0` responses
 *   returned by Capacitor iOS `WebViewAssetHandler` / local `URLResponse` loads.
 */

const IS_LITTLE_ENDIAN = new Uint8Array(new Uint16Array([1]).buffer)[0] === 1;

/** Target analysis sample rate (Nyquist 5,512.5 Hz covers Sub-Bass, Vocals 300–3500 Hz, Chroma <= 2 kHz). */
export const ANALYSIS_TARGET_SAMPLE_RATE = 11025;

/** Streaming read window (exact 4 MB ceiling). */
export const STREAM_CHUNK_BYTES = 4 * 1024 * 1024;

/** Reusable per-channel Float32 scratch length: 32,768 frames = 128 KB/ch (256 KB stereo). */
export const SCRATCH_BLOCK_FRAMES = 32768;

/** Combined peak scratch ceiling guaranteed by Step 9 invariants (4.0 MB raw + 0.25 MB scratch <= 4.5 MB). */
export const MAX_PEAK_SCRATCH_BYTES = Math.floor(4.5 * 1024 * 1024);

const INITIAL_HEADER_BYTES = 65536;
const MAX_CHUNKS_TO_SCAN = 128;

// Standard WAVE_FORMAT_EXTENSIBLE SubFormat GUID tail: 0000-0010-8000-00AA00389B71
const EXTENSIBLE_GUID_TAIL = new Uint8Array([
  0x00, 0x00, 0x00, 0x00, 0x10, 0x00, 0x80, 0x00, 0x00, 0xaa, 0x00, 0x38, 0x9b, 0x71,
]);

/**
 * Capacitor iOS `WebViewAssetHandler` / local `file://` URLResponse guard:
 * Local native asset fetches can return `ok: false, status: 0` even when the body succeeded.
 */
export function isLocalAssetResponseOk(res: Pick<Response, 'ok' | 'status'>): boolean {
  return Boolean(res.ok || res.status === 0);
}

/**
 * Safe local/remote asset fetch helper respecting Capacitor iOS `status === 0`.
 */
export async function fetchLocalAssetResponse(url: string, init?: RequestInit): Promise<Response> {
  const res = await fetch(url, init);
  if (!isLocalAssetResponseOk(res)) {
    throw new Error(`Asset fetch failed (${res.status}): ${url}`);
  }
  return res;
}

export async function fetchLocalAssetBlob(url: string, init?: RequestInit): Promise<Blob> {
  const res = await fetchLocalAssetResponse(url, init);
  return res.blob();
}

export interface RiffWavHeaderInfo {
  audioFormat: 1 | 3; // 1 = integer PCM, 3 = IEEE float32
  wasExtensible: boolean;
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

/**
 * Minimal AudioBuffer-compatible target interface so StreamingWavDecoder works identically
 * with Web Audio `AudioBuffer` AND zero-DOM headless test buffers.
 */
export interface CopyToChannelTarget {
  readonly length: number;
  readonly numberOfChannels: number;
  readonly sampleRate: number;
  copyToChannel(source: Float32Array<ArrayBuffer>, channelNumber: number, bufferOffset?: number): void;
}

export interface AudioBufferFactoryLike<T extends CopyToChannelTarget = AudioBuffer> {
  createBuffer(numberOfChannels: number, length: number, sampleRate: number): T;
}

export interface MonoAnalysisAccumulator {
  out: Float32Array;
  sampleRate: number;
  stride: number;
}

export interface StreamingWavDecodeStats {
  readonly peakRawChunkBytes: number;
  readonly scratchChannelBytes: number;
  readonly peakTotalScratchBytes: number;
  readonly chunksProcessed: number;
  readonly copyToChannelCalls: number;
  readonly totalFrames: number;
  readonly analysisSampleRate: number;
  readonly analysisBytes: number;
}

export interface StreamingWavDecodeResult<T extends CopyToChannelTarget = AudioBuffer> {
  readonly header: RiffWavHeaderInfo;
  readonly buffer: T;
  readonly analysisMono: Float32Array | null;
  readonly analysisSampleRate: number;
  readonly stats: StreamingWavDecodeStats;
}

/**
 * Anti-aliased streaming boxcar downsampler targeting exact 11,025 Hz mono.
 * Handles arbitrary source rates (44.1 kHz -> exact 4:1, 48 kHz -> exact 48000/11025,
 * 96 kHz -> 96000/11025, <= 11025 Hz -> 1:1 passthrough) with zero heap allocations per frame.
 */
export class Mono11kDownsampler {
  public readonly sourceSampleRate: number;
  public readonly targetSampleRate: number;
  public readonly out: Float32Array;

  private readonly ratio: number;
  private outIndex = 0;
  private sourceCursor = 0;
  private nextBoundary: number;
  private accSum = 0;
  private accCount = 0;

  constructor(sourceFrameCount: number, sourceSampleRate: number) {
    const sr = Math.max(8000, sourceSampleRate || 48000);
    this.sourceSampleRate = sr;
    this.targetSampleRate = sr > ANALYSIS_TARGET_SAMPLE_RATE ? ANALYSIS_TARGET_SAMPLE_RATE : sr;
    this.ratio = sr / this.targetSampleRate;
    const outLen = Math.max(1, Math.floor((Math.max(1, sourceFrameCount) * this.targetSampleRate) / sr));
    this.out = new Float32Array(outLen);
    this.nextBoundary = this.ratio;
  }

  public pushSample(monoSample: number): void {
    this.accSum += monoSample;
    this.accCount += 1;
    this.sourceCursor += 1;

    if (this.sourceCursor + 1e-9 >= this.nextBoundary) {
      if (this.outIndex < this.out.length) {
        this.out[this.outIndex++] = this.accCount > 0 ? this.accSum / this.accCount : monoSample;
      }
      this.accSum = 0;
      this.accCount = 0;
      this.nextBoundary += this.ratio;
    }
  }

  public pushMonoBlock(block: Float32Array, count: number): void {
    const out = this.out;
    const outMax = out.length;
    const ratio = this.ratio;

    if (ratio === 1) {
      const copyLen = Math.min(count, outMax - this.outIndex);
      if (copyLen > 0) {
        out.set(block.subarray(0, copyLen), this.outIndex);
        this.outIndex += copyLen;
        this.sourceCursor += copyLen;
        this.nextBoundary += copyLen;
      }
      return;
    }

    let sum = this.accSum;
    let cnt = this.accCount;
    let cursor = this.sourceCursor;
    let boundary = this.nextBoundary;
    let oIdx = this.outIndex;

    for (let i = 0; i < count; i++) {
      sum += block[i];
      cnt += 1;
      cursor += 1;
      if (cursor + 1e-9 >= boundary) {
        if (oIdx < outMax) {
          out[oIdx++] = sum / cnt;
        }
        sum = 0;
        cnt = 0;
        boundary += ratio;
      }
    }

    this.accSum = sum;
    this.accCount = cnt;
    this.sourceCursor = cursor;
    this.nextBoundary = boundary;
    this.outIndex = oIdx;
  }

  public pushStereoBlock(ch0: Float32Array, ch1: Float32Array, count: number): void {
    const out = this.out;
    const outMax = out.length;
    const ratio = this.ratio;

    let sum = this.accSum;
    let cnt = this.accCount;
    let cursor = this.sourceCursor;
    let boundary = this.nextBoundary;
    let oIdx = this.outIndex;

    for (let i = 0; i < count; i++) {
      sum += (ch0[i] + ch1[i]) * 0.5;
      cnt += 1;
      cursor += 1;
      if (cursor + 1e-9 >= boundary) {
        if (oIdx < outMax) {
          out[oIdx++] = sum / cnt;
        }
        sum = 0;
        cnt = 0;
        boundary += ratio;
      }
    }

    this.accSum = sum;
    this.accCount = cnt;
    this.sourceCursor = cursor;
    this.nextBoundary = boundary;
    this.outIndex = oIdx;
  }

  public finalize(): Float32Array {
    if (this.accCount > 0 && this.outIndex < this.out.length) {
      this.out[this.outIndex++] = this.accSum / this.accCount;
      this.accSum = 0;
      this.accCount = 0;
    }
    return this.outIndex === this.out.length ? this.out : this.out.slice(0, Math.max(1, this.outIndex));
  }
}

export function computeAnalysisStride(sampleRate: number): number {
  const sr = Math.max(8000, sampleRate || 48000);
  return Math.max(1, Math.round(sr / ANALYSIS_TARGET_SAMPLE_RATE));
}

/**
 * Downsamples an already-decoded AudioBuffer (e.g. compressed MP3/FLAC/AAC fallback)
 * into a single anti-aliased 11,025 Hz mono Float32Array for Transferable worker analysis.
 */
export function downsampleAudioBufferTo11kMono(buffer: AudioBuffer): {
  ch0: Float32Array;
  sampleRate: number;
} {
  const srcSr = Math.max(8000, buffer.sampleRate || 48000);
  const totalFrames = buffer.length;
  const ds = new Mono11kDownsampler(totalFrames, srcSr);
  const isStereo = buffer.numberOfChannels > 1;

  // Use bounded 32,768-frame copyFromChannel() chunks (256 KB peak) instead of getChannelData(),
  // which materializes full-length Float32Array shadow copies in iOS WebKit JSC heap and doubles RAM.
  if (typeof buffer.copyFromChannel === 'function' && totalFrames > 0) {
    const CHUNK = Math.min(32768, totalFrames);
    const scratch0 = new Float32Array(CHUNK);
    const scratch1 = isStereo ? new Float32Array(CHUNK) : null;
    for (let offset = 0; offset < totalFrames; offset += CHUNK) {
      const count = Math.min(CHUNK, totalFrames - offset);
      const view0 = count === CHUNK ? scratch0 : scratch0.subarray(0, count);
      buffer.copyFromChannel(view0, 0, offset);
      if (scratch1) {
        const view1 = count === CHUNK ? scratch1 : scratch1.subarray(0, count);
        buffer.copyFromChannel(view1, 1, offset);
        ds.pushStereoBlock(view0, view1, count);
      } else {
        ds.pushMonoBlock(view0, count);
      }
    }
  } else {
    const src0 = buffer.getChannelData(0);
    if (isStereo) {
      ds.pushStereoBlock(src0, buffer.getChannelData(1), src0.length);
    } else {
      ds.pushMonoBlock(src0, src0.length);
    }
  }

  return {
    ch0: ds.finalize(),
    sampleRate: ds.targetSampleRate,
  };
}

function resolveExtensibleSubFormat(fmtView: DataView, fmtBase: number, fmtBytes: number): number {
  if (fmtBytes < 26) return 0;
  const subTag = fmtView.getUint16(fmtBase + 24, true);
  if (subTag !== 1 && subTag !== 3) return 0;
  // When full 40-byte extensible header is present, verify standard Microsoft KSDATAFORMAT GUID tail
  if (fmtBytes >= 40) {
    for (let i = 0; i < EXTENSIBLE_GUID_TAIL.length; i++) {
      if (fmtView.getUint8(fmtBase + 26 + i) !== EXTENSIBLE_GUID_TAIL[i]) {
        return 0;
      }
    }
  }
  return subTag;
}

/**
 * Synchronous RIFF/WAVE header parser operating on an in-memory prefix buffer (e.g. first 64 KB
 * read from a ReadableStream or Uint8Array). Returns `null` if not an uncompressed WAV.
 */
export function parseRiffWavHeaderFromBytes(
  headBytes: Uint8Array,
  totalStreamBytes?: number
): RiffWavHeaderInfo | null {
  if (headBytes.byteLength < 44) return null;
  const headView = new DataView(headBytes.buffer, headBytes.byteOffset, headBytes.byteLength);

  // 'RIFF' (0x52494646) + 'WAVE' (0x57415645)
  if (headView.getUint32(0, false) !== 0x52494646 || headView.getUint32(8, false) !== 0x57415645) {
    return null;
  }

  let hasFmt = false;
  let audioFormat = 1;
  let wasExtensible = false;
  let fileChannels = 2;
  let sampleRate = 48000;
  let bitsPerSample = 16;
  let headerBlockAlign = 0;
  let dataOffset = -1;
  let dataLength = 0;

  let offset = 12;
  let scanned = 0;
  const knownTotal = totalStreamBytes ?? headBytes.byteLength;

  while (offset + 8 <= headBytes.byteLength && scanned < MAX_CHUNKS_TO_SCAN) {
    scanned++;
    const chunkId = headView.getUint32(offset, false);
    const chunkSize = headView.getUint32(offset + 4, true);

    if (chunkId === 0x666d7420) {
      // 'fmt '
      const fmtBytes = Math.min(48, chunkSize);
      if (fmtBytes < 16 || offset + 8 + fmtBytes > headBytes.byteLength) return null;
      const fmtBase = offset + 8;
      audioFormat = headView.getUint16(fmtBase, true);
      fileChannels = Math.max(1, headView.getUint16(fmtBase + 2, true));
      sampleRate = Math.max(8000, Math.min(192000, headView.getUint32(fmtBase + 4, true)));
      headerBlockAlign = headView.getUint16(fmtBase + 12, true);
      bitsPerSample = headView.getUint16(fmtBase + 14, true);

      if (audioFormat === 0xfffe) {
        wasExtensible = true;
        audioFormat = resolveExtensibleSubFormat(headView, fmtBase, fmtBytes);
      }
      hasFmt = true;
    } else if (chunkId === 0x64617461) {
      // 'data'
      dataOffset = offset + 8;
      const available = Math.max(0, knownTotal - dataOffset);
      if (chunkSize === 0 || chunkSize === 0xffffffff) {
        dataLength = available;
      } else {
        dataLength = totalStreamBytes !== undefined ? Math.min(chunkSize, available) : chunkSize;
      }
      if (hasFmt) break;
    }

    const step = 8 + chunkSize + (chunkSize & 1);
    if (step <= 8) break;
    offset += step;
  }

  return finalizeHeader(
    hasFmt,
    audioFormat,
    wasExtensible,
    fileChannels,
    sampleRate,
    bitsPerSample,
    headerBlockAlign,
    dataOffset,
    dataLength
  );
}

/**
 * Parses a RIFF/WAVE header by reading only tiny slices from a Blob/File
 * (handles files where large ID3/LIST/bext chunks precede `data`).
 */
export async function parseRiffWavHeader(source: Blob): Promise<RiffWavHeaderInfo | null> {
  if (source.size < 44) return null;

  const headLen = Math.min(source.size, INITIAL_HEADER_BYTES);
  const headBuf = await source.slice(0, headLen).arrayBuffer();
  const headView = new DataView(headBuf);

  if (headView.getUint32(0, false) !== 0x52494646 || headView.getUint32(8, false) !== 0x57415645) {
    return null;
  }

  let hasFmt = false;
  let audioFormat = 1;
  let wasExtensible = false;
  let fileChannels = 2;
  let sampleRate = 48000;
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

      if (audioFormat === 0xfffe) {
        wasExtensible = true;
        audioFormat = resolveExtensibleSubFormat(fmtView, fmtBase, fmtBytes);
      }
      hasFmt = true;
    } else if (chunkId === 0x64617461) {
      dataOffset = offset + 8;
      const available = Math.max(0, source.size - dataOffset);
      dataLength = chunkSize === 0 || chunkSize === 0xffffffff ? available : Math.min(chunkSize, available);
      if (hasFmt) break;
    }

    const step = 8 + chunkSize + (chunkSize & 1);
    if (step <= 8) break;
    offset += step;
  }

  return finalizeHeader(
    hasFmt,
    audioFormat,
    wasExtensible,
    fileChannels,
    sampleRate,
    bitsPerSample,
    headerBlockAlign,
    dataOffset,
    dataLength
  );
}

function finalizeHeader(
  hasFmt: boolean,
  audioFormat: number,
  wasExtensible: boolean,
  fileChannels: number,
  sampleRate: number,
  bitsPerSample: number,
  headerBlockAlign: number,
  dataOffset: number,
  dataLength: number
): RiffWavHeaderInfo | null {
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
    wasExtensible,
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
 * Decodes `blockFrames` starting at byte offset `byteOffset` inside `rawBytes`
 * into reusable scratch Float32Array buffers `scratch0` (and optional `scratch1`).
 * Zero heap allocations inside inner loops.
 */
function decodeFramesIntoScratch(
  rawBytes: Uint8Array,
  byteOffset: number,
  blockFrames: number,
  header: RiffWavHeaderInfo,
  scratch0: Float32Array,
  scratch1: Float32Array | null
): void {
  const { audioFormat, bitsPerSample, fileChannels, bytesPerSample, blockAlign } = header;
  const isTightPacked = blockAlign === bytesPerSample * fileChannels;
  const absByteOffset = rawBytes.byteOffset + byteOffset;

  // Ultra-fast path: 16-bit signed little-endian PCM (aligned)
  if (
    IS_LITTLE_ENDIAN &&
    isTightPacked &&
    audioFormat === 1 &&
    bitsPerSample === 16 &&
    (absByteOffset & 1) === 0
  ) {
    const pcm = new Int16Array(rawBytes.buffer, absByteOffset, blockFrames * fileChannels);
    const inv16 = 1 / 32768;
    if (fileChannels === 2 && scratch1) {
      for (let i = 0, p = 0; i < blockFrames; i++, p += 2) {
        scratch0[i] = pcm[p] * inv16;
        scratch1[i] = pcm[p + 1] * inv16;
      }
      return;
    }
    if (fileChannels === 1) {
      for (let i = 0; i < blockFrames; i++) {
        scratch0[i] = pcm[i] * inv16;
      }
      return;
    }
  }

  // Ultra-fast path: 32-bit IEEE float (aligned)
  if (
    IS_LITTLE_ENDIAN &&
    isTightPacked &&
    audioFormat === 3 &&
    bitsPerSample === 32 &&
    (absByteOffset & 3) === 0
  ) {
    const pcm = new Float32Array(rawBytes.buffer, absByteOffset, blockFrames * fileChannels);
    if (fileChannels === 2 && scratch1) {
      for (let i = 0, p = 0; i < blockFrames; i++, p += 2) {
        scratch0[i] = pcm[p];
        scratch1[i] = pcm[p + 1];
      }
      return;
    }
    if (fileChannels === 1) {
      scratch0.set(pcm);
      return;
    }
  }

  // Fast 24-bit signed little-endian PCM path (tightly packed stereo or mono — very common in pro WAV masters)
  if (audioFormat === 1 && bitsPerSample === 24) {
    const inv24 = 1 / 8388608;
    if (fileChannels === 2 && isTightPacked && scratch1) {
      for (let i = 0, ptr = byteOffset; i < blockFrames; i++, ptr += 6) {
        const vL = rawBytes[ptr] | (rawBytes[ptr + 1] << 8) | (rawBytes[ptr + 2] << 16);
        const vR = rawBytes[ptr + 3] | (rawBytes[ptr + 4] << 8) | (rawBytes[ptr + 5] << 16);
        scratch0[i] = (vL & 0x800000 ? vL | ~0xffffff : vL) * inv24;
        scratch1[i] = (vR & 0x800000 ? vR | ~0xffffff : vR) * inv24;
      }
      return;
    }
    if (fileChannels === 1 && isTightPacked) {
      for (let i = 0, ptr = byteOffset; i < blockFrames; i++, ptr += 3) {
        const v = rawBytes[ptr] | (rawBytes[ptr + 1] << 8) | (rawBytes[ptr + 2] << 16);
        scratch0[i] = (v & 0x800000 ? v | ~0xffffff : v) * inv24;
      }
      return;
    }
  }

  // Generic path: 8-bit unsigned PCM, 32-bit int PCM, unaligned buffers, padded blockAlign, or >2ch
  const view = new DataView(rawBytes.buffer, rawBytes.byteOffset, rawBytes.byteLength);
  const inv8 = 1 / 128;
  const inv16 = 1 / 32768;
  const inv24 = 1 / 8388608;
  const inv32 = 1 / 2147483648;

  const readSample = (ptr: number): number => {
    if (audioFormat === 3 && bitsPerSample === 32) {
      return view.getFloat32(ptr, true);
    }
    if (bitsPerSample === 24) {
      const val = rawBytes[ptr] | (rawBytes[ptr + 1] << 8) | (rawBytes[ptr + 2] << 16);
      return (val & 0x800000 ? val | ~0xffffff : val) * inv24;
    }
    if (bitsPerSample === 16) {
      return view.getInt16(ptr, true) * inv16;
    }
    if (bitsPerSample === 32) {
      return view.getInt32(ptr, true) * inv32;
    }
    return (rawBytes[ptr] - 128) * inv8;
  };

  for (let i = 0; i < blockFrames; i++) {
    const framePtr = byteOffset + i * blockAlign;
    const l = readSample(framePtr);
    scratch0[i] = l;
    if (scratch1) {
      scratch1[i] = fileChannels > 1 ? readSample(framePtr + bytesPerSample) : l;
    }
  }
}

/**
 * Step 9 Zero-OOM Streaming RIFF-WAV Decoder.
 *
 * Streams PCM data in chunks (<= 4 MB) from either a `Blob`/`File` OR a `ReadableStream<Uint8Array>`,
 * decodes into a compact reusable Float32 scratch pair (256 KB stereo), writes directly into the
 * pre-allocated destination `AudioBuffer` via `audioBuffer.copyToChannel(...)`, and optionally
 * produces an exact 11,025 Hz anti-aliased mono Float32Array in the exact same single pass.
 */
export class StreamingWavDecoder {
  private readonly chunkBytes: number;
  private readonly scratchFrames: number;

  constructor(chunkBytes = STREAM_CHUNK_BYTES, scratchFrames = SCRATCH_BLOCK_FRAMES) {
    // Enforce hard Step 9 peak scratch budget (raw chunk + stereo Float32 scratch <= 4.5 MB)
    const clampedScratchFrames = Math.max(4096, Math.min(65536, scratchFrames | 0));
    const maxRawAllowed = MAX_PEAK_SCRATCH_BYTES - clampedScratchFrames * 4 * 2;
    this.scratchFrames = clampedScratchFrames;
    this.chunkBytes = Math.max(65536, Math.min(chunkBytes | 0, maxRawAllowed));
  }

  /**
   * Streams a Blob/File WAV directly into a single pre-allocated AudioBuffer using `copyToChannel`.
   */
  public async decodeBlob<T extends CopyToChannelTarget = AudioBuffer>(
    source: Blob,
    factory: AudioBufferFactoryLike<T>,
    options: {
      extractAnalysisMono?: boolean;
      preParsedHeader?: RiffWavHeaderInfo;
    } = {}
  ): Promise<StreamingWavDecodeResult<T> | null> {
    const header = options.preParsedHeader ?? (await parseRiffWavHeader(source));
    if (!header) return null;

    const buffer = factory.createBuffer(header.outChannels, header.frameCount, header.sampleRate);
    const scratch0 = new Float32Array(this.scratchFrames);
    const scratch1 = header.outChannels > 1 ? new Float32Array(this.scratchFrames) : null;
    const scratchChannelBytes = scratch0.byteLength + (scratch1 ? scratch1.byteLength : 0);
    const downsampler = options.extractAnalysisMono
      ? new Mono11kDownsampler(header.frameCount, header.sampleRate)
      : null;

    const framesPerChunk = Math.max(1, Math.floor(this.chunkBytes / header.blockAlign));
    let frameCursor = 0;
    let peakRawChunkBytes = 0;
    let chunksProcessed = 0;
    let copyToChannelCalls = 0;

    while (frameCursor < header.frameCount) {
      const count = Math.min(framesPerChunk, header.frameCount - frameCursor);
      const byteStart = header.dataOffset + frameCursor * header.blockAlign;
      const byteEnd = byteStart + count * header.blockAlign;
      const chunkBuf = await source.slice(byteStart, byteEnd).arrayBuffer();
      const rawBytes = new Uint8Array(chunkBuf);
      if (rawBytes.byteLength > peakRawChunkBytes) {
        peakRawChunkBytes = rawBytes.byteLength;
      }

      const actualFrames = Math.min(count, Math.floor(rawBytes.byteLength / header.blockAlign));
      if (actualFrames <= 0) break;
      chunksProcessed += 1;

      let localFrame = 0;
      while (localFrame < actualFrames) {
        const blockFrames = Math.min(this.scratchFrames, actualFrames - localFrame);
        const blockByteOffset = localFrame * header.blockAlign;
        decodeFramesIntoScratch(rawBytes, blockByteOffset, blockFrames, header, scratch0, scratch1);

        const sub0 = blockFrames === this.scratchFrames ? scratch0 : scratch0.subarray(0, blockFrames);
        buffer.copyToChannel(sub0, 0, frameCursor + localFrame);
        copyToChannelCalls += 1;

        if (scratch1) {
          const sub1 = blockFrames === this.scratchFrames ? scratch1 : scratch1.subarray(0, blockFrames);
          buffer.copyToChannel(sub1, 1, frameCursor + localFrame);
          copyToChannelCalls += 1;
          downsampler?.pushStereoBlock(sub0, sub1, blockFrames);
        } else {
          downsampler?.pushMonoBlock(sub0, blockFrames);
        }

        localFrame += blockFrames;
      }

      frameCursor += actualFrames;
    }

    const analysisMono = downsampler ? downsampler.finalize() : null;
    const analysisSampleRate = downsampler ? downsampler.targetSampleRate : ANALYSIS_TARGET_SAMPLE_RATE;

    return {
      header,
      buffer,
      analysisMono,
      analysisSampleRate,
      stats: {
        peakRawChunkBytes,
        scratchChannelBytes,
        peakTotalScratchBytes: peakRawChunkBytes + scratchChannelBytes,
        chunksProcessed,
        copyToChannelCalls,
        totalFrames: frameCursor,
        analysisSampleRate,
        analysisBytes: analysisMono ? analysisMono.byteLength : 0,
      },
    };
  }

  /**
   * Streams a WAV directly from a `ReadableStream<Uint8Array>` (e.g. `Response.body`
   * from a local Capacitor asset or `file.stream()`) into a single pre-allocated AudioBuffer.
   * Handles arbitrary unaligned network/FS chunk boundaries cleanly with a tiny residual tail buffer.
   */
  public async decodeReadableStream<T extends CopyToChannelTarget = AudioBuffer>(
    stream: ReadableStream<Uint8Array>,
    factory: AudioBufferFactoryLike<T>,
    options: {
      totalBytes?: number;
      extractAnalysisMono?: boolean;
    } = {}
  ): Promise<StreamingWavDecodeResult<T> | null> {
    const reader = stream.getReader();
    let headerAcc = new Uint8Array(0);
    let header: RiffWavHeaderInfo | null = null;
    let peakRawChunkBytes = 0;

    try {
      // Phase 1: Accumulate minimal prefix until RIFF `fmt ` + `data` header is complete
      while (!header) {
        const { done, value } = await reader.read();
        if (done || !value) {
          header = parseRiffWavHeaderFromBytes(headerAcc, options.totalBytes ?? headerAcc.byteLength);
          break;
        }
        if (value.byteLength > peakRawChunkBytes) {
          peakRawChunkBytes = value.byteLength;
        }
        const merged = new Uint8Array(headerAcc.byteLength + value.byteLength);
        merged.set(headerAcc, 0);
        merged.set(value, headerAcc.byteLength);
        headerAcc = merged;

        if (headerAcc.byteLength >= 44) {
          header = parseRiffWavHeaderFromBytes(headerAcc, options.totalBytes);
        }
        if (!header && headerAcc.byteLength > 256 * 1024) {
          return null;
        }
      }

      if (!header) return null;

      const buffer = factory.createBuffer(header.outChannels, header.frameCount, header.sampleRate);
      const scratch0 = new Float32Array(this.scratchFrames);
      const scratch1 = header.outChannels > 1 ? new Float32Array(this.scratchFrames) : null;
      const scratchChannelBytes = scratch0.byteLength + (scratch1 ? scratch1.byteLength : 0);
      const downsampler = options.extractAnalysisMono
        ? new Mono11kDownsampler(header.frameCount, header.sampleRate)
        : null;

      let frameCursor = 0;
      let chunksProcessed = 0;
      let copyToChannelCalls = 0;
      // Tiny frame-carry buffer (<= blockAlign bytes) for stream chunks split mid-frame
      const carry = new Uint8Array(header.blockAlign);
      let carryLen = 0;

      const consumePcmBytes = (bytes: Uint8Array): void => {
        if (bytes.byteLength === 0 || frameCursor >= header!.frameCount) return;
        let offset = 0;

        // Complete a partial frame split across the previous chunk boundary
        if (carryLen > 0) {
          const need = header!.blockAlign - carryLen;
          if (bytes.byteLength < need) {
            carry.set(bytes, carryLen);
            carryLen += bytes.byteLength;
            return;
          }
          carry.set(bytes.subarray(0, need), carryLen);
          decodeFramesIntoScratch(carry, 0, 1, header!, scratch0, scratch1);
          const sub0 = scratch0.subarray(0, 1);
          buffer.copyToChannel(sub0, 0, frameCursor);
          copyToChannelCalls += 1;
          if (scratch1) {
            const sub1 = scratch1.subarray(0, 1);
            buffer.copyToChannel(sub1, 1, frameCursor);
            copyToChannelCalls += 1;
            downsampler?.pushStereoBlock(sub0, sub1, 1);
          } else {
            downsampler?.pushMonoBlock(sub0, 1);
          }
          frameCursor += 1;
          carryLen = 0;
          offset = need;
        }

        const remainingBytes = bytes.byteLength - offset;
        const availFrames = Math.min(
          header!.frameCount - frameCursor,
          Math.floor(remainingBytes / header!.blockAlign)
        );
        let localFrame = 0;
        while (localFrame < availFrames) {
          const blockFrames = Math.min(this.scratchFrames, availFrames - localFrame);
          decodeFramesIntoScratch(
            bytes,
            offset + localFrame * header!.blockAlign,
            blockFrames,
            header!,
            scratch0,
            scratch1
          );
          const sub0 = blockFrames === this.scratchFrames ? scratch0 : scratch0.subarray(0, blockFrames);
          buffer.copyToChannel(sub0, 0, frameCursor + localFrame);
          copyToChannelCalls += 1;
          if (scratch1) {
            const sub1 = blockFrames === this.scratchFrames ? scratch1 : scratch1.subarray(0, blockFrames);
            buffer.copyToChannel(sub1, 1, frameCursor + localFrame);
            copyToChannelCalls += 1;
            downsampler?.pushStereoBlock(sub0, sub1, blockFrames);
          } else {
            downsampler?.pushMonoBlock(sub0, blockFrames);
          }
          localFrame += blockFrames;
        }

        frameCursor += availFrames;
        const consumedBytes = offset + availFrames * header!.blockAlign;
        const tailBytes = bytes.byteLength - consumedBytes;
        if (tailBytes > 0 && frameCursor < header!.frameCount) {
          carry.set(bytes.subarray(consumedBytes), 0);
          carryLen = tailBytes;
        }
      };

      // Consume any PCM bytes already buffered right after `dataOffset`
      if (headerAcc.byteLength > header.dataOffset) {
        chunksProcessed += 1;
        consumePcmBytes(headerAcc.subarray(header.dataOffset));
      }
      // Drop header prefix reference immediately so GC can reclaim it
      headerAcc = new Uint8Array(0);

      // Phase 2: Stream remaining PCM body chunks until EOF or all frames decoded
      while (frameCursor < header.frameCount) {
        const { done, value } = await reader.read();
        if (done || !value) break;
        if (value.byteLength > peakRawChunkBytes) {
          peakRawChunkBytes = value.byteLength;
        }
        chunksProcessed += 1;
        consumePcmBytes(value);
      }

      const analysisMono = downsampler ? downsampler.finalize() : null;
      const analysisSampleRate = downsampler ? downsampler.targetSampleRate : ANALYSIS_TARGET_SAMPLE_RATE;

      return {
        header,
        buffer,
        analysisMono,
        analysisSampleRate,
        stats: {
          peakRawChunkBytes,
          scratchChannelBytes,
          peakTotalScratchBytes: peakRawChunkBytes + scratchChannelBytes,
          chunksProcessed,
          copyToChannelCalls,
          totalFrames: frameCursor,
          analysisSampleRate,
          analysisBytes: analysisMono ? analysisMono.byteLength : 0,
        },
      };
    } finally {
      reader.releaseLock();
    }
  }

  /**
   * Streams ONLY the compact 11,025 Hz mono analysis buffer from a WAV Blob/File
   * with ZERO AudioBuffer allocation (used for background AutoSet queue curation).
   */
  public async extractMonoAnalysis11k(
    source: Blob,
    preParsedHeader?: RiffWavHeaderInfo
  ): Promise<{ out: Float32Array; sampleRate: number; header: RiffWavHeaderInfo; peakScratchBytes: number } | null> {
    const header = preParsedHeader ?? (await parseRiffWavHeader(source));
    if (!header) return null;

    const scratch0 = new Float32Array(this.scratchFrames);
    const scratch1 = header.outChannels > 1 ? new Float32Array(this.scratchFrames) : null;
    const scratchBytes = scratch0.byteLength + (scratch1 ? scratch1.byteLength : 0);
    const downsampler = new Mono11kDownsampler(header.frameCount, header.sampleRate);

    const framesPerChunk = Math.max(1, Math.floor(this.chunkBytes / header.blockAlign));
    let frameCursor = 0;
    let peakRaw = 0;

    while (frameCursor < header.frameCount) {
      const count = Math.min(framesPerChunk, header.frameCount - frameCursor);
      const byteStart = header.dataOffset + frameCursor * header.blockAlign;
      const byteEnd = byteStart + count * header.blockAlign;
      const chunkBuf = await source.slice(byteStart, byteEnd).arrayBuffer();
      const rawBytes = new Uint8Array(chunkBuf);
      if (rawBytes.byteLength > peakRaw) peakRaw = rawBytes.byteLength;

      const actualFrames = Math.min(count, Math.floor(rawBytes.byteLength / header.blockAlign));
      if (actualFrames <= 0) break;

      let localFrame = 0;
      while (localFrame < actualFrames) {
        const blockFrames = Math.min(this.scratchFrames, actualFrames - localFrame);
        decodeFramesIntoScratch(rawBytes, localFrame * header.blockAlign, blockFrames, header, scratch0, scratch1);
        if (scratch1) {
          downsampler.pushStereoBlock(scratch0, scratch1, blockFrames);
        } else {
          downsampler.pushMonoBlock(scratch0, blockFrames);
        }
        localFrame += blockFrames;
      }

      frameCursor += actualFrames;
    }

    return {
      out: downsampler.finalize(),
      sampleRate: downsampler.targetSampleRate,
      header,
      peakScratchBytes: peakRaw + scratchBytes,
    };
  }
}

export const streamingWavDecoder = new StreamingWavDecoder();
