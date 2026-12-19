/**
 * ARTSS DJ CREATOR — Pure RIFF/WAVE & PCM Streaming Format Core (Step 12)
 *
 * Strictly ZERO DOM / ZERO Web Audio dependencies.
 * Shared across:
 * - `src/audio/worklets/setRecorder.worklet.ts` (zero-alloc realtime PCM packing)
 * - `src/workers/recorder.worker.ts` (OPFS / Blob / Native sink header & checkpointing)
 * - `src/audio/LiveSetRecorder.ts` (chunk/pool sizing & diagnostics)
 * - `tests/step12.invariants.ts` (deterministic bit-exact verification)
 */

export type RecorderBitDepth = 16 | 24;
export type RecorderBackendKind = 'opfs' | 'blob-fallback' | 'native';
export type RecorderStateKind = 'idle' | 'recording' | 'stopping' | 'ready' | 'error';
export type RecorderLimitReason = 'riff-4gb' | 'ram-limit' | 'quota' | null;

export const AUDIO_RENDER_QUANTUM_FRAMES = 128;
export const RECORDER_CHANNELS = 2;
export const RECORDER_POOL_SIZE = 8; // 8 cyclic ArrayBuffers = ~2.0 s safety cushion
export const RECORDER_CHECKPOINT_INTERVAL_CHUNKS = 8; // ~2.0 s header patch + flush()
export const WAV_HEADER_BYTES = 44;

/** Maximum payload bytes representable in a standard 32-bit RIFF/WAVE header (4 GiB - 44). */
export const MAX_RIFF_DATA_BYTES = 0xffffffff - WAV_HEADER_BYTES;

/** Safe RAM cap for ChunkedBlobRecorderSink fallback when OPFS is unavailable (Safari Private Mode). */
export const RECORDER_FALLBACK_MAX_RAM_BYTES = 128 * 1024 * 1024;

export const RECORDER_TEMP_FILE_PREFIX = 'artss_live_rec_';
export const RECORDER_TEMP_FILE_SUFFIX = '.wav';

/**
 * Returns quantum-aligned chunk count targeting ~250 ms:
 * - >= 46 kHz (48 kHz): 94 quanta = 12,032 frames = 250.67 ms
 * -  < 46 kHz (44.1 kHz): 86 quanta = 11,008 frames = 249.61 ms
 */
export function computeRecorderChunkQuanta(sampleRate: number): number {
  const sr = Number.isFinite(sampleRate) && sampleRate > 0 ? sampleRate : 48000;
  return sr >= 46000 ? 94 : 86;
}

export function computeRecorderChunkFrames(sampleRate: number): number {
  return computeRecorderChunkQuanta(sampleRate) * AUDIO_RENDER_QUANTUM_FRAMES;
}

export function computeRecorderChunkDurationMs(sampleRate: number): number {
  const sr = Number.isFinite(sampleRate) && sampleRate > 0 ? sampleRate : 48000;
  return (computeRecorderChunkFrames(sr) * 1000) / sr;
}

export function computeRecorderBytesPerSample(bitDepth: RecorderBitDepth): number {
  return bitDepth === 24 ? 3 : 2;
}

export function computeRecorderBlockAlign(bitDepth: RecorderBitDepth): number {
  return RECORDER_CHANNELS * computeRecorderBytesPerSample(bitDepth);
}

export function computeRecorderChunkBytes(
  sampleRate: number,
  bitDepth: RecorderBitDepth
): number {
  return computeRecorderChunkFrames(sampleRate) * computeRecorderBlockAlign(bitDepth);
}

/**
 * Total RAM used by the cyclic 8-buffer Transferable pool:
 * - 48 kHz 16-bit: 376 KB
 * - 48 kHz 24-bit: 564 KB
 * - 44.1 kHz 16-bit: 344 KB
 * - 44.1 kHz 24-bit: 516 KB
 */
export function computeRecorderPoolMemoryBytes(
  sampleRate: number,
  bitDepth: RecorderBitDepth,
  poolSize = RECORDER_POOL_SIZE
): number {
  return computeRecorderChunkBytes(sampleRate, bitDepth) * poolSize;
}

export function computeRecorderDurationSec(
  dataBytes: number,
  sampleRate: number,
  bitDepth: RecorderBitDepth
): number {
  const sr = Number.isFinite(sampleRate) && sampleRate > 0 ? sampleRate : 48000;
  const byteRate = sr * computeRecorderBlockAlign(bitDepth);
  if (byteRate <= 0 || !Number.isFinite(dataBytes) || dataBytes <= 0) return 0;
  return dataBytes / byteRate;
}

function writeAscii4(out: Uint8Array, offset: number, str: string): void {
  out[offset] = str.charCodeAt(0);
  out[offset + 1] = str.charCodeAt(1);
  out[offset + 2] = str.charCodeAt(2);
  out[offset + 3] = str.charCodeAt(3);
}

function writeUint16LE(out: Uint8Array, offset: number, value: number): void {
  const v = value & 0xffff;
  out[offset] = v & 0xff;
  out[offset + 1] = (v >>> 8) & 0xff;
}

function writeUint32LE(out: Uint8Array, offset: number, value: number): void {
  const v = value >>> 0;
  out[offset] = v & 0xff;
  out[offset + 1] = (v >>> 8) & 0xff;
  out[offset + 2] = (v >>> 16) & 0xff;
  out[offset + 3] = (v >>> 24) & 0xff;
}

function readAscii4(bytes: Uint8Array, offset: number): string {
  return String.fromCharCode(
    bytes[offset],
    bytes[offset + 1],
    bytes[offset + 2],
    bytes[offset + 3]
  );
}

function readUint16LE(bytes: Uint8Array, offset: number): number {
  return bytes[offset] | (bytes[offset + 1] << 8);
}

function readUint32LE(bytes: Uint8Array, offset: number): number {
  return (
    (bytes[offset] |
      (bytes[offset + 1] << 8) |
      (bytes[offset + 2] << 16) |
      (bytes[offset + 3] << 24)) >>>
    0
  );
}

/**
 * Writes a canonical 44-byte RIFF/WAVE PCM header into `out44` (zero allocations).
 */
export function buildWavHeader(
  out44: Uint8Array,
  sampleRate: number,
  bitDepth: RecorderBitDepth,
  dataBytes = 0
): Uint8Array {
  const sr = Math.max(8000, Math.round(Number.isFinite(sampleRate) ? sampleRate : 48000));
  const blockAlign = computeRecorderBlockAlign(bitDepth);
  const byteRate = sr * blockAlign;
  const safeDataBytes = Math.min(
    MAX_RIFF_DATA_BYTES,
    Math.max(0, Math.floor(Number.isFinite(dataBytes) ? dataBytes : 0))
  );

  writeAscii4(out44, 0, 'RIFF');
  writeUint32LE(out44, 4, 36 + safeDataBytes);
  writeAscii4(out44, 8, 'WAVE');
  writeAscii4(out44, 12, 'fmt ');
  writeUint32LE(out44, 16, 16); // PCM fmt chunk size
  writeUint16LE(out44, 20, 1); // AudioFormat = 1 (uncompressed linear PCM)
  writeUint16LE(out44, 22, RECORDER_CHANNELS);
  writeUint32LE(out44, 24, sr);
  writeUint32LE(out44, 28, byteRate);
  writeUint16LE(out44, 32, blockAlign);
  writeUint16LE(out44, 34, bitDepth);
  writeAscii4(out44, 36, 'data');
  writeUint32LE(out44, 40, safeDataBytes);
  return out44;
}

/**
 * Patches ChunkSize (bytes 4..7) and Subchunk2Size (bytes 40..43) in place for checkpoints & finalize.
 */
export function patchWavHeaderSizes(header44: Uint8Array, dataBytes: number): void {
  const safeDataBytes = Math.min(
    MAX_RIFF_DATA_BYTES,
    Math.max(0, Math.floor(Number.isFinite(dataBytes) ? dataBytes : 0))
  );
  writeUint32LE(header44, 4, 36 + safeDataBytes);
  writeUint32LE(header44, 40, safeDataBytes);
}

export interface ParsedWavHeader {
  readonly valid: boolean;
  readonly audioFormat: number;
  readonly numChannels: number;
  readonly sampleRate: number;
  readonly byteRate: number;
  readonly blockAlign: number;
  readonly bitsPerSample: number;
  readonly chunkSize: number;
  readonly dataBytes: number;
}

export function parseWavHeader(bytes: Uint8Array): ParsedWavHeader {
  if (bytes.byteLength < WAV_HEADER_BYTES) {
    return {
      valid: false,
      audioFormat: 0,
      numChannels: 0,
      sampleRate: 0,
      byteRate: 0,
      blockAlign: 0,
      bitsPerSample: 0,
      chunkSize: 0,
      dataBytes: 0,
    };
  }
  const riff = readAscii4(bytes, 0);
  const chunkSize = readUint32LE(bytes, 4);
  const wave = readAscii4(bytes, 8);
  const fmt = readAscii4(bytes, 12);
  const fmtSize = readUint32LE(bytes, 16);
  const audioFormat = readUint16LE(bytes, 20);
  const numChannels = readUint16LE(bytes, 22);
  const sampleRate = readUint32LE(bytes, 24);
  const byteRate = readUint32LE(bytes, 28);
  const blockAlign = readUint16LE(bytes, 32);
  const bitsPerSample = readUint16LE(bytes, 34);
  const dataId = readAscii4(bytes, 36);
  const dataBytes = readUint32LE(bytes, 40);

  const valid =
    riff === 'RIFF' &&
    wave === 'WAVE' &&
    fmt === 'fmt ' &&
    fmtSize === 16 &&
    audioFormat === 1 &&
    numChannels === RECORDER_CHANNELS &&
    (bitsPerSample === 16 || bitsPerSample === 24) &&
    dataId === 'data' &&
    blockAlign === numChannels * (bitsPerSample >> 3) &&
    byteRate === sampleRate * blockAlign &&
    chunkSize === ((36 + dataBytes) >>> 0);

  return {
    valid,
    audioFormat,
    numChannels,
    sampleRate,
    byteRate,
    blockAlign,
    bitsPerSample,
    chunkSize,
    dataBytes,
  };
}

/**
 * Hard-clamps a float sample into [-1, 1] and guards NaN / Infinity -> 0 (zero wrap-around).
 */
export function clampPcmSample(sample: number): number {
  if (!Number.isFinite(sample)) return 0;
  return sample < -1 ? -1 : sample > 1 ? 1 : sample;
}

/**
 * Packs a single Float32 sample into signed 16-bit Little-Endian PCM [-32768, 32767].
 * Strictly: -1.0/-1.2 -> 0x00 0x80, +1.0/+1.2 -> 0xFF 0x7F.
 */
export function packSampleToInt16LE(sample: number, out: Uint8Array, byteOffset: number): void {
  const s = clampPcmSample(sample);
  const scaled = s < 0 ? s * 32768 : s * 32767;
  let v = Math.round(scaled);
  if (v < -32768) v = -32768;
  else if (v > 32767) v = 32767;
  out[byteOffset] = v & 0xff;
  out[byteOffset + 1] = (v >>> 8) & 0xff;
}

/**
 * Packs a single Float32 sample into signed 24-bit Little-Endian PCM [-8388608, 8388607].
 * Strictly: -1.0/-1.2 -> 0x00 0x00 0x80, +1.0/+1.2 -> 0xFF 0xFF 0x7F.
 */
export function packSampleToInt24LE(sample: number, out: Uint8Array, byteOffset: number): void {
  const s = clampPcmSample(sample);
  const scaled = s < 0 ? s * 8388608 : s * 8388607;
  let v = Math.round(scaled);
  if (v < -8388608) v = -8388608;
  else if (v > 8388607) v = 8388607;
  out[byteOffset] = v & 0xff;
  out[byteOffset + 1] = (v >>> 8) & 0xff;
  out[byteOffset + 2] = (v >>> 16) & 0xff;
}

/**
 * Packs `frameCount` interleaved stereo frames into `out` starting at `outByteOffset`.
 * Zero heap allocations — safe for realtime AudioWorklet.process().
 * Returns number of bytes written.
 */
export function packStereoBlockToPcmLE(
  inL: Float32Array,
  inR: Float32Array,
  frameOffset: number,
  frameCount: number,
  bitDepth: RecorderBitDepth,
  out: Uint8Array,
  outByteOffset: number
): number {
  let cursor = outByteOffset;
  if (bitDepth === 24) {
    for (let i = 0; i < frameCount; i++) {
      const idx = frameOffset + i;
      const sL = clampPcmSample(inL[idx]);
      let vL = Math.round(sL < 0 ? sL * 8388608 : sL * 8388607);
      if (vL < -8388608) vL = -8388608;
      else if (vL > 8388607) vL = 8388607;
      out[cursor++] = vL & 0xff;
      out[cursor++] = (vL >>> 8) & 0xff;
      out[cursor++] = (vL >>> 16) & 0xff;

      const sR = clampPcmSample(inR[idx]);
      let vR = Math.round(sR < 0 ? sR * 8388608 : sR * 8388607);
      if (vR < -8388608) vR = -8388608;
      else if (vR > 8388607) vR = 8388607;
      out[cursor++] = vR & 0xff;
      out[cursor++] = (vR >>> 8) & 0xff;
      out[cursor++] = (vR >>> 16) & 0xff;
    }
  } else {
    for (let i = 0; i < frameCount; i++) {
      const idx = frameOffset + i;
      const sL = clampPcmSample(inL[idx]);
      let vL = Math.round(sL < 0 ? sL * 32768 : sL * 32767);
      if (vL < -32768) vL = -32768;
      else if (vL > 32767) vL = 32767;
      out[cursor++] = vL & 0xff;
      out[cursor++] = (vL >>> 8) & 0xff;

      const sR = clampPcmSample(inR[idx]);
      let vR = Math.round(sR < 0 ? sR * 32768 : sR * 32767);
      if (vR < -32768) vR = -32768;
      else if (vR > 32767) vR = 32767;
      out[cursor++] = vR & 0xff;
      out[cursor++] = (vR >>> 8) & 0xff;
    }
  }
  return cursor - outByteOffset;
}

/**
 * Unpacks interleaved 16/24-bit Little-Endian stereo PCM into planar Float32 arrays.
 */
export function unpackPcmLEToFloat32(
  bytes: Uint8Array,
  frameCount: number,
  bitDepth: RecorderBitDepth,
  outL: Float32Array,
  outR: Float32Array
): void {
  let cursor = 0;
  if (bitDepth === 24) {
    for (let i = 0; i < frameCount; i++) {
      let vL = bytes[cursor] | (bytes[cursor + 1] << 8) | (bytes[cursor + 2] << 16);
      if (vL & 0x800000) vL |= ~0xffffff;
      cursor += 3;
      let vR = bytes[cursor] | (bytes[cursor + 1] << 8) | (bytes[cursor + 2] << 16);
      if (vR & 0x800000) vR |= ~0xffffff;
      cursor += 3;
      outL[i] = vL < 0 ? vL / 8388608 : vL / 8388607;
      outR[i] = vR < 0 ? vR / 8388608 : vR / 8388607;
    }
  } else {
    for (let i = 0; i < frameCount; i++) {
      let vL = bytes[cursor] | (bytes[cursor + 1] << 8);
      if (vL & 0x8000) vL |= ~0xffff;
      cursor += 2;
      let vR = bytes[cursor] | (bytes[cursor + 1] << 8);
      if (vR & 0x8000) vR |= ~0xffff;
      cursor += 2;
      outL[i] = vL < 0 ? vL / 32768 : vL / 32767;
      outR[i] = vR < 0 ? vR / 32768 : vR / 32767;
    }
  }
}

export function formatRecorderTempFilename(
  bitDepth: RecorderBitDepth,
  sampleRate: number,
  timestampMs = Date.now()
): string {
  const srTag = Math.round(sampleRate / 1000);
  return `${RECORDER_TEMP_FILE_PREFIX}${timestampMs}_${bitDepth}b_${srTag}k${RECORDER_TEMP_FILE_SUFFIX}`;
}

export function formatRecorderExportFilename(
  bitDepth: RecorderBitDepth,
  now = new Date()
): string {
  const stamp = now.toISOString().slice(11, 19).replace(/:/g, '-');
  return `ARTSS_Mix_${bitDepth}bit_${stamp}.wav`;
}
