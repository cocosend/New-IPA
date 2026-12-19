/**
 * ARTSS DJ CREATOR — Step 9 Invariants Verification Suite
 * (Bundle Cleanup, Zero-OOM Streaming RIFF-WAV Decoder, 11,025 Hz Mono Analysis & Capacitor Guard)
 *
 * Verifies:
 * 1. Bit-exact streaming decode accuracy for 16-bit PCM, 24-bit PCM, 32-bit IEEE Float,
 *    and WAVE_FORMAT_EXTENSIBLE (both Blob chunked path and unaligned ReadableStream path),
 *    allocating target AudioBuffer ONCE and writing exclusively via `copyToChannel`.
 * 2. Hard peak scratch buffer budget <= 4.5 MB on multi-chunk (>9 MB) WAV streams.
 * 3. `isLocalAssetResponseOk({ ok: false, status: 0 }) === true` (Capacitor iOS WebViewAssetHandler guard).
 * 4. Exact 11,025 Hz anti-aliased mono downsampling (48 kHz & 44.1 kHz -> 11,025 Hz,
 *    memory footprint 8.83–17.66 MiB for 3.5–7 min tracks, accurate BPM & harmonic analysis).
 * 5. Zero Firebase / Google Drive dependencies in package.json, src/, and production dist/ bundle.
 * 6. Single AudioContext singleton enforcement at native hardware sample rate (no forced resampling).
 */

import fs from 'node:fs';
import path from 'node:path';
import {
  ANALYSIS_TARGET_SAMPLE_RATE,
  MAX_PEAK_SCRATCH_BYTES,
  StreamingWavDecoder,
  isLocalAssetResponseOk,
  type AudioBufferFactoryLike,
  type CopyToChannelTarget,
} from '../src/audio/dsp/StreamingWavDecoder';
import { runUnifiedTrackAnalysis } from '../src/audio/dsp/trackAnalysisCore';

function assert(cond: boolean, message: string): void {
  if (!cond) {
    throw new Error(`STEP9 INVARIANT FAILED: ${message}`);
  }
}

interface FakeAudioBuffer extends CopyToChannelTarget {
  readonly channels: Float32Array[];
  copyCalls: number;
}

function createFakeBufferFactory(): {
  factory: AudioBufferFactoryLike<FakeAudioBuffer>;
  getCreateCount: () => number;
} {
  let createCount = 0;
  return {
    factory: {
      createBuffer(numberOfChannels: number, length: number, sampleRate: number): FakeAudioBuffer {
        createCount += 1;
        const channels: Float32Array[] = [];
        for (let c = 0; c < numberOfChannels; c++) {
          channels.push(new Float32Array(length));
        }
        return {
          length,
          numberOfChannels,
          sampleRate,
          channels,
          copyCalls: 0,
          copyToChannel(source: Float32Array, channelNumber: number, bufferOffset = 0): void {
            this.copyCalls += 1;
            channels[channelNumber].set(source, bufferOffset);
          },
        };
      },
    },
    getCreateCount: () => createCount,
  };
}

/**
 * Builds a standards-compliant stereo RIFF WAV Blob with an optional odd-length JUNK chunk
 * preceding `fmt ` and `data` to stress-test chunk alignment & header walking.
 */
function buildSyntheticStereoWav(options: {
  sampleRate: number;
  frameCount: number;
  bitsPerSample: 16 | 24 | 32;
  audioFormat: 1 | 3;
  extensible?: boolean;
  includeJunkChunk?: boolean;
  sampleGen: (frame: number) => [number, number];
}): {
  blob: Blob;
  bytes: Uint8Array;
  refL: Float32Array;
  refR: Float32Array;
} {
  const { sampleRate, frameCount, bitsPerSample, audioFormat, extensible, includeJunkChunk, sampleGen } =
    options;
  const channels = 2;
  const bytesPerSample = bitsPerSample >> 3;
  const blockAlign = channels * bytesPerSample;
  const dataBytes = frameCount * blockAlign;

  // Odd-length JUNK chunk (13 bytes + 1 pad byte = 14 payload bytes + 8 header = 22 bytes)
  const junkChunkSize = includeJunkChunk ? 13 : 0;
  const junkTotalBytes = includeJunkChunk ? 8 + junkChunkSize + (junkChunkSize & 1) : 0;
  const fmtPayloadSize = extensible ? 40 : 16;
  const fmtTotalBytes = 8 + fmtPayloadSize;
  const totalBytes = 12 + junkTotalBytes + fmtTotalBytes + 8 + dataBytes;

  const buf = new ArrayBuffer(totalBytes);
  const view = new DataView(buf);
  const bytes = new Uint8Array(buf);
  const writeFourCC = (off: number, str: string): void => {
    for (let i = 0; i < 4; i++) bytes[off + i] = str.charCodeAt(i);
  };

  writeFourCC(0, 'RIFF');
  view.setUint32(4, totalBytes - 8, true);
  writeFourCC(8, 'WAVE');

  let pos = 12;
  if (includeJunkChunk) {
    writeFourCC(pos, 'JUNK');
    view.setUint32(pos + 4, junkChunkSize, true);
    pos += junkTotalBytes;
  }

  writeFourCC(pos, 'fmt ');
  view.setUint32(pos + 4, fmtPayloadSize, true);
  const fmtBase = pos + 8;
  view.setUint16(fmtBase, extensible ? 0xfffe : audioFormat, true);
  view.setUint16(fmtBase + 2, channels, true);
  view.setUint32(fmtBase + 4, sampleRate, true);
  view.setUint32(fmtBase + 8, sampleRate * blockAlign, true);
  view.setUint16(fmtBase + 12, blockAlign, true);
  view.setUint16(fmtBase + 14, bitsPerSample, true);

  if (extensible) {
    view.setUint16(fmtBase + 16, 22, true); // cbSize
    view.setUint16(fmtBase + 18, bitsPerSample, true); // wValidBitsPerSample
    view.setUint32(fmtBase + 20, 3, true); // dwChannelMask (L+R)
    view.setUint16(fmtBase + 24, audioFormat, true); // SubFormat tag
    // KSDATAFORMAT_SUBTYPE tail: 0000-0010-8000-00AA00389B71
    const tail = [0x00, 0x00, 0x00, 0x00, 0x10, 0x00, 0x80, 0x00, 0x00, 0xaa, 0x00, 0x38, 0x9b, 0x71];
    for (let i = 0; i < tail.length; i++) {
      bytes[fmtBase + 26 + i] = tail[i];
    }
  }

  pos += fmtTotalBytes;
  writeFourCC(pos, 'data');
  view.setUint32(pos + 4, dataBytes, true);
  const dataStart = pos + 8;

  const refL = new Float32Array(frameCount);
  const refR = new Float32Array(frameCount);

  for (let f = 0; f < frameCount; f++) {
    const [rawL, rawR] = sampleGen(f);
    const l = Math.max(-1, Math.min(0.999999, rawL));
    const r = Math.max(-1, Math.min(0.999999, rawR));
    const ptr = dataStart + f * blockAlign;

    if (audioFormat === 3 && bitsPerSample === 32) {
      view.setFloat32(ptr, l, true);
      view.setFloat32(ptr + 4, r, true);
      refL[f] = Math.fround(l);
      refR[f] = Math.fround(r);
    } else if (bitsPerSample === 16) {
      const iL = Math.max(-32768, Math.min(32767, Math.round(l * 32767)));
      const iR = Math.max(-32768, Math.min(32767, Math.round(r * 32767)));
      view.setInt16(ptr, iL, true);
      view.setInt16(ptr + 2, iR, true);
      refL[f] = iL / 32768;
      refR[f] = iR / 32768;
    } else if (bitsPerSample === 24) {
      const iL = Math.max(-8388608, Math.min(8388607, Math.round(l * 8388607)));
      const iR = Math.max(-8388608, Math.min(8388607, Math.round(r * 8388607)));
      bytes[ptr] = iL & 0xff;
      bytes[ptr + 1] = (iL >> 8) & 0xff;
      bytes[ptr + 2] = (iL >> 16) & 0xff;
      bytes[ptr + 3] = iR & 0xff;
      bytes[ptr + 4] = (iR >> 8) & 0xff;
      bytes[ptr + 5] = (iR >> 16) & 0xff;
      refL[f] = iL / 8388608;
      refR[f] = iR / 8388608;
    }
  }

  return {
    blob: new Blob([bytes], { type: 'audio/wav' }),
    bytes,
    refL,
    refR,
  };
}

function makeUnalignedReadableStream(bytes: Uint8Array): ReadableStream<Uint8Array> {
  // Adversarial prime chunk sizes that intentionally split RIFF header and multi-byte PCM frames
  const pattern = [19, 37, 137, 4099, 16381, 65521];
  let offset = 0;
  let step = 0;
  return new ReadableStream<Uint8Array>({
    pull(controller) {
      if (offset >= bytes.byteLength) {
        controller.close();
        return;
      }
      const len = Math.min(pattern[step++ % pattern.length], bytes.byteLength - offset);
      controller.enqueue(bytes.subarray(offset, offset + len));
      offset += len;
    },
  });
}

// ============================================================================
// TEST 1: Bit-exact 16-bit PCM, 24-bit PCM, Float32 & WAVE_FORMAT_EXTENSIBLE
// ============================================================================
async function testBitExactStreamingWavDecode(): Promise<void> {
  const decoder = new StreamingWavDecoder();
  const sampleGen = (f: number): [number, number] => [
    Math.sin((2 * Math.PI * 220 * f) / 48000) * 0.85,
    Math.cos((2 * Math.PI * 330 * f) / 48000) * 0.72,
  ];

  // 1A: 16-bit PCM stereo (48 kHz) via Blob streaming + copyToChannel
  {
    const wav16 = buildSyntheticStereoWav({
      sampleRate: 48000,
      frameCount: 48000,
      bitsPerSample: 16,
      audioFormat: 1,
      includeJunkChunk: true,
      sampleGen,
    });
    const { factory, getCreateCount } = createFakeBufferFactory();
    const res = await decoder.decodeBlob(wav16.blob, factory, { extractAnalysisMono: true });
    assert(res !== null, '16-bit WAV decodeBlob must return a result');
    assert(getCreateCount() === 1, `AudioBuffer must be allocated exactly ONCE, got ${getCreateCount()}`);
    assert(res!.buffer.copyCalls >= 2, `copyToChannel must be invoked, got ${res!.buffer.copyCalls}`);

    let maxErr = 0;
    for (let i = 0; i < wav16.refL.length; i++) {
      maxErr = Math.max(
        maxErr,
        Math.abs(res!.buffer.channels[0][i] - wav16.refL[i]),
        Math.abs(res!.buffer.channels[1][i] - wav16.refR[i])
      );
    }
    assert(maxErr <= 1e-7, `16-bit PCM streaming decode must be bit-exact (<=1e-7), got ${maxErr}`);
  }

  // 1B: 24-bit PCM stereo (48 kHz) via BOTH Blob and unaligned ReadableStream
  {
    const wav24 = buildSyntheticStereoWav({
      sampleRate: 48000,
      frameCount: 40000,
      bitsPerSample: 24,
      audioFormat: 1,
      includeJunkChunk: true,
      sampleGen,
    });
    const { factory: fBlob, getCreateCount: cBlob } = createFakeBufferFactory();
    const resBlob = await decoder.decodeBlob(wav24.blob, fBlob, { extractAnalysisMono: true });
    assert(resBlob !== null && cBlob() === 1, '24-bit Blob decode must succeed with 1 createBuffer');

    let maxErrBlob = 0;
    for (let i = 0; i < wav24.refL.length; i++) {
      maxErrBlob = Math.max(
        maxErrBlob,
        Math.abs(resBlob!.buffer.channels[0][i] - wav24.refL[i]),
        Math.abs(resBlob!.buffer.channels[1][i] - wav24.refR[i])
      );
    }
    assert(maxErrBlob <= 1e-7, `24-bit PCM Blob decode must be bit-exact (<=1e-7), got ${maxErrBlob}`);

    // Unaligned ReadableStream (splits frames mid-sample!)
    const { factory: fStream, getCreateCount: cStream } = createFakeBufferFactory();
    const resStream = await decoder.decodeReadableStream(
      makeUnalignedReadableStream(wav24.bytes),
      fStream,
      { totalBytes: wav24.bytes.byteLength, extractAnalysisMono: true }
    );
    assert(resStream !== null && cStream() === 1, '24-bit ReadableStream decode must succeed with 1 createBuffer');
    assert(resStream!.stats.totalFrames === 40000, `Expected 40000 frames, got ${resStream!.stats.totalFrames}`);

    let maxErrStream = 0;
    for (let i = 0; i < wav24.refL.length; i++) {
      maxErrStream = Math.max(
        maxErrStream,
        Math.abs(resStream!.buffer.channels[0][i] - wav24.refL[i]),
        Math.abs(resStream!.buffer.channels[1][i] - wav24.refR[i])
      );
    }
    assert(
      maxErrStream <= 1e-7,
      `24-bit PCM unaligned ReadableStream decode must be bit-exact (<=1e-7), got ${maxErrStream}`
    );
  }

  // 1C: WAVE_FORMAT_EXTENSIBLE 24-bit PCM + 32-bit IEEE Float
  {
    const wavExt = buildSyntheticStereoWav({
      sampleRate: 44100,
      frameCount: 16384,
      bitsPerSample: 24,
      audioFormat: 1,
      extensible: true,
      sampleGen,
    });
    const { factory } = createFakeBufferFactory();
    const res = await decoder.decodeBlob(wavExt.blob, factory, { extractAnalysisMono: false });
    assert(res !== null && res.header.wasExtensible, 'WAVE_FORMAT_EXTENSIBLE 24-bit PCM must be decoded');
    let maxErr = 0;
    for (let i = 0; i < wavExt.refL.length; i++) {
      maxErr = Math.max(
        maxErr,
        Math.abs(res!.buffer.channels[0][i] - wavExt.refL[i]),
        Math.abs(res!.buffer.channels[1][i] - wavExt.refR[i])
      );
    }
    assert(maxErr <= 1e-7, `WAVE_FORMAT_EXTENSIBLE 24-bit decode must be bit-exact, got ${maxErr}`);

    const wavF32 = buildSyntheticStereoWav({
      sampleRate: 48000,
      frameCount: 8192,
      bitsPerSample: 32,
      audioFormat: 3,
      extensible: true,
      sampleGen,
    });
    const { factory: f32 } = createFakeBufferFactory();
    const res32 = await decoder.decodeBlob(wavF32.blob, f32, { extractAnalysisMono: false });
    assert(res32 !== null && res32.header.audioFormat === 3, 'WAVE_FORMAT_EXTENSIBLE Float32 must be decoded');
    for (let i = 0; i < wavF32.refL.length; i++) {
      assert(
        Math.abs(res32!.buffer.channels[0][i] - wavF32.refL[i]) <= 1e-7,
        'Float32 streaming decode mismatch'
      );
    }
  }
}

// ============================================================================
// TEST 2: Peak scratch RAM budget <= 4.5 MB on multi-chunk (> 9 MB) WAV
// ============================================================================
async function testPeakScratchMemoryBudget(): Promise<void> {
  // 50 seconds @ 48 kHz 16-bit stereo = 9.6 MB raw PCM -> forces >= 3 streaming chunks
  const frameCount = 48000 * 50;
  const blockAlign = 4;
  const dataBytes = frameCount * blockAlign;
  const buf = new ArrayBuffer(44 + dataBytes);
  const view = new DataView(buf);
  const bytes = new Uint8Array(buf);
  const writeFourCC = (off: number, str: string): void => {
    for (let i = 0; i < 4; i++) bytes[off + i] = str.charCodeAt(i);
  };
  writeFourCC(0, 'RIFF');
  view.setUint32(4, 36 + dataBytes, true);
  writeFourCC(8, 'WAVE');
  writeFourCC(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 2, true);
  view.setUint32(24, 48000, true);
  view.setUint32(28, 48000 * blockAlign, true);
  view.setUint16(32, blockAlign, true);
  view.setUint16(34, 16, true);
  writeFourCC(36, 'data');
  view.setUint32(40, dataBytes, true);

  const blob = new Blob([bytes], { type: 'audio/wav' });
  const decoder = new StreamingWavDecoder();
  const { factory, getCreateCount } = createFakeBufferFactory();
  const res = await decoder.decodeBlob(blob, factory, { extractAnalysisMono: true });
  assert(res !== null, 'Multi-chunk 9.6 MB WAV decode must succeed');
  assert(getCreateCount() === 1, 'Multi-chunk WAV must allocate AudioBuffer exactly once');
  assert(res!.stats.chunksProcessed >= 3, `Expected >= 3 chunks for 9.6 MB WAV, got ${res!.stats.chunksProcessed}`);
  assert(
    res!.stats.peakTotalScratchBytes <= MAX_PEAK_SCRATCH_BYTES,
    `Peak scratch bytes (${res!.stats.peakTotalScratchBytes}) exceeded 4.5 MB (${MAX_PEAK_SCRATCH_BYTES})`
  );
  assert(
    res!.stats.analysisSampleRate === ANALYSIS_TARGET_SAMPLE_RATE,
    `Expected 11025 Hz mono analysis sampleRate, got ${res!.stats.analysisSampleRate}`
  );
  // 50s @ 11025 Hz mono Float32 = 2,205,000 bytes (~2.10 MiB) vs 19.2 MB full 48kHz stereo Float32 (~9x smaller!)
  const expectedAnalysisBytes = 50 * ANALYSIS_TARGET_SAMPLE_RATE * 4;
  assert(
    Math.abs(res!.stats.analysisBytes - expectedAnalysisBytes) <= 16,
    `Expected ~${expectedAnalysisBytes} analysis bytes for 50s @ 11025 Hz mono, got ${res!.stats.analysisBytes}`
  );
}

// ============================================================================
// TEST 3: Capacitor iOS status === 0 response guard
// ============================================================================
function testCapacitorLocalAssetResponseOk(): void {
  assert(
    isLocalAssetResponseOk({ ok: false, status: 0 }) === true,
    'isLocalAssetResponseOk({ ok: false, status: 0 }) must return true for Capacitor iOS URLResponse'
  );
  assert(
    isLocalAssetResponseOk({ ok: true, status: 200 }) === true,
    'isLocalAssetResponseOk({ ok: true, status: 200 }) must return true'
  );
  assert(
    isLocalAssetResponseOk({ ok: false, status: 404 }) === false,
    'isLocalAssetResponseOk({ ok: false, status: 404 }) must return false'
  );
  assert(
    isLocalAssetResponseOk({ ok: false, status: 500 }) === false,
    'isLocalAssetResponseOk({ ok: false, status: 500 }) must return false'
  );
}

// ============================================================================
// TEST 4: 11,025 Hz Anti-Aliased Downsample Preserves BPM & Harmonic Accuracy
// ============================================================================
async function test11kHzAnalysisIntegrity(): Promise<void> {
  // Synthesize a 24-second 124 BPM club loop in A minor @ 48 kHz stereo
  const sr = 48000;
  const durationSec = 24;
  const frames = sr * durationSec;
  const beatSec = 60 / 124;

  const wav = buildSyntheticStereoWav({
    sampleRate: sr,
    frameCount: frames,
    bitsPerSample: 16,
    audioFormat: 1,
    sampleGen: (f) => {
      const t = f / sr;
      const inBeat = t % beatSec;
      // Punchy 55 Hz kick drum transient
      const kick = inBeat < 0.14 ? Math.sin(2 * Math.PI * (55 + 95 * Math.exp(-inBeat * 28)) * inBeat) * Math.exp(-inBeat * 18) * 0.72 : 0;
      // A minor chord (A3=220, C4=261.63, E4=329.63, A4=440)
      const pad =
        (Math.sin(2 * Math.PI * 220 * t) * 0.16 +
          Math.sin(2 * Math.PI * 261.6256 * t) * 0.12 +
          Math.sin(2 * Math.PI * 329.6276 * t) * 0.12 +
          Math.sin(2 * Math.PI * 440 * t) * 0.08);
      const s = Math.max(-0.95, Math.min(0.95, kick + pad));
      return [s, s];
    },
  });

  const decoder = new StreamingWavDecoder();
  const mono = await decoder.extractMonoAnalysis11k(wav.blob);
  assert(mono !== null, 'extractMonoAnalysis11k must return 11,025 Hz mono buffer');
  assert(mono!.sampleRate === 11025, `Expected exact 11025 Hz sampleRate, got ${mono!.sampleRate}`);
  assert(
    mono!.peakScratchBytes <= MAX_PEAK_SCRATCH_BYTES,
    `Metadata-only peak scratch (${mono!.peakScratchBytes}) must stay <= 4.5 MB`
  );

  // Run full Wave-2 UnifiedTrackAnalysis directly on the 11,025 Hz mono buffer!
  const analysis = runUnifiedTrackAnalysis(mono!.out, mono!.out, mono!.sampleRate, durationSec);
  assert(
    Math.abs(analysis.bpm - 124) <= 1.2,
    `11,025 Hz mono analysis must detect 124 BPM accurately, got ${analysis.bpm}`
  );
  // Pitch class A (index 9) must be dominant in chromaProfile
  const aStrength = analysis.chromaProfile[9];
  const maxChroma = Math.max(...Array.from(analysis.chromaProfile));
  assert(
    aStrength >= maxChroma * 0.75,
    `11,025 Hz chromagram must preserve A pitch class peak (A=${aStrength.toFixed(3)}, max=${maxChroma.toFixed(3)})`
  );
}

// ============================================================================
// TEST 5: Zero Firebase / Google Drive in package.json, src/, and dist/ bundle
// ============================================================================
function testZeroFirebaseAndDriveInBundle(): void {
  const root = process.cwd();
  const pkgRaw = fs.readFileSync(path.join(root, 'package.json'), 'utf8');
  const pkg = JSON.parse(pkgRaw) as {
    dependencies?: Record<string, string>;
    devDependencies?: Record<string, string>;
  };
  const allDeps = [
    ...Object.keys(pkg.dependencies ?? {}),
    ...Object.keys(pkg.devDependencies ?? {}),
  ];
  for (const dep of allDeps) {
    assert(
      !/firebase|googleapis|gdrive|google-drive/i.test(dep),
      `Dead dependency '${dep}' must be removed from package.json`
    );
  }

  // Scan src/ for any Firebase / Google Drive imports
  const scanDir = (dir: string, exts: readonly string[], forbidden: RegExp, label: string): void => {
    if (!fs.existsSync(dir)) return;
    const entries = fs.readdirSync(dir, { withFileTypes: true });
    for (const ent of entries) {
      const full = path.join(dir, ent.name);
      if (ent.isDirectory()) {
        scanDir(full, exts, forbidden, label);
      } else if (ent.isFile() && exts.some((e) => ent.name.endsWith(e))) {
        const text = fs.readFileSync(full, 'utf8');
        const match = text.match(forbidden);
        assert(
          !match,
          `Forbidden ${label} token '${match?.[0]}' found in ${path.relative(root, full)}`
        );
      }
    }
  };

  scanDir(
    path.join(root, 'src'),
    ['.ts'],
    /\b(firebase\/|@firebase\/|firestore|googleapis\.com\/drive|google\.accounts|gapi\.client\.drive)/i,
    'Firebase/Drive source'
  );

  // Scan built production bundle (dist/) when present
  const distDir = path.join(root, 'dist');
  if (fs.existsSync(distDir)) {
    scanDir(
      distDir,
      ['.js', '.mjs'],
      /(firebasejs|firestore\.googleapis\.com|identitytoolkit\.googleapis\.com|googleapis\.com\/drive|firebase\/app)/i,
      'Firebase/Drive production bundle'
    );
  }

  // Verify single AudioContext singleton contract in AudioCore.ts (no hardcoded sampleRate resampling)
  const audioCoreSrc = fs.readFileSync(path.join(root, 'src/audio/AudioCore.ts'), 'utf8');
  assert(
    audioCoreSrc.includes('acquireSingletonAudioContext') &&
      audioCoreSrc.includes('getActiveAudioContextCount'),
    'AudioCore must enforce a single AudioContext singleton registry'
  );
  assert(
    !/new\s+Ctor\(\s*\{[^}]*sampleRate\s*:/m.test(audioCoreSrc),
    'AudioCore must NOT force a hardcoded sampleRate on AudioContext (avoid forced 44.1 -> 48 kHz resampling)'
  );
}

async function main(): Promise<void> {
  await testBitExactStreamingWavDecode();
  await testPeakScratchMemoryBudget();
  testCapacitorLocalAssetResponseOk();
  await test11kHzAnalysisIntegrity();
  testZeroFirebaseAndDriveInBundle();
  console.log('ALL_STEP9_INVARIANTS_PASSED');
}

void main().catch((err) => {
  console.error(err);
  process.exit(1);
});
