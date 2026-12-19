/**
 * ARTSS DJ CREATOR — Step 12 Invariant Verification Suite
 *
 * Verifies Wave 3 Step 12 (Lossless Live Set Recorder: 16/24-bit PCM WAV via
 * AudioWorklet + MessageChannel + RecorderWorker + OPFS):
 * 1. Bit-exact 16-bit & 24-bit LE PCM packing/unpacking with hard clamping
 *    ([-1.2, -1.0, -0.5, 0, +0.5, +1.0, +1.2], 000080 / ffff7f, zero wrap-around, NaN/Inf -> 0).
 * 2. Quantum-aligned chunk math & 44-byte RIFF/WAVE validity across 40+ chunks
 *    for both 16-bit & 24-bit at both 44.1 kHz & 48 kHz.
 * 3. Crash-recovery checkpoint test: simulate abrupt reload after 16 chunks without stop() ->
 *    OPFS file already has a valid RIFF header matching checkpointed bytes, probe detects it,
 *    and removeEntry() cleans it up.
 * 4. 8-buffer cyclic Transferable pool invariant across 100 chunks:
 *    - Exact same 8 ArrayBuffer references recycled (0 steady-state allocations),
 *    - poolMemoryKb <= 570 (376 KB 16-bit / 564 KB 24-bit @ 48 kHz),
 *    - droppedChunks === 0 normally, safe increment under simulated disk stall (> 2 s).
 * 5. 4 GiB RIFF ceiling guard (`MAX_RIFF_DATA_BYTES = 0xFFFFFFFF - 44`) with frame-aligned auto-finalize.
 * 6. Guaranteed `try/finally` close on write error & `QuotaExceededError`, plus automatic
 *    `ChunkedBlobRecorderSink` fallback (and RAM-limit protection).
 * 7. Active recording survives simulated iOS Screen-Lock Watchdog AudioContext rebuild
 *    (`hasForeignContextNodes() === false`, seamless `rebind-port`, old nodes disconnected).
 * 8. Static bundle & diagnostics contract: standalone `setRecorder.worklet-*.js` and
 *    `recorder.worker-*.js` in `dist/assets/`, 0 `data:` URLs, all 9 diagnostics fields present.
 */

import fs from 'node:fs';
import path from 'node:path';
import {
  MAX_RIFF_DATA_BYTES,
  RECORDER_POOL_SIZE,
  WAV_HEADER_BYTES,
  buildWavHeader,
  computeRecorderBlockAlign,
  computeRecorderChunkBytes,
  computeRecorderChunkDurationMs,
  computeRecorderChunkFrames,
  computeRecorderChunkQuanta,
  computeRecorderPoolMemoryBytes,
  packSampleToInt16LE,
  packSampleToInt24LE,
  parseWavHeader,
  unpackPcmLEToFloat32,
  type RecorderBitDepth,
} from '../src/audio/dsp/wavRecorderFormat';
import {
  ArtssSetRecorderProcessor,
  type SetRecorderChunkPacket,
} from '../src/audio/worklets/setRecorder.worklet';
import {
  ChunkedBlobRecorderSink,
  OpfsRecorderSink,
  RecorderSessionController,
  deleteOpfsEntrySafe,
  probeRecoveredOpfsRecording,
  type OpfsDirectoryHandleLike,
  type OpfsFileHandleLike,
  type OpfsStorageProvider,
  type OpfsSyncAccessHandleLike,
  type RecorderWorkerOutboundMsg,
} from '../src/workers/recorder.worker';
import {
  AudioCore,
  getActiveAudioContextCount,
} from '../src/audio/AudioCore';

function assert(cond: boolean, msg: string): void {
  if (!cond) {
    throw new Error(`STEP12 INVARIANT FAILED: ${msg}`);
  }
}

function assertApprox(actual: number, expected: number, eps: number, msg: string): void {
  if (!Number.isFinite(actual) || Math.abs(actual - expected) > eps) {
    throw new Error(
      `STEP12 INVARIANT FAILED: ${msg} (actual=${actual}, expected=${expected} ± ${eps})`
    );
  }
}

function toHex(bytes: Uint8Array): string {
  return Array.from(bytes)
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

// ============================================================================
// Deterministic In-Memory OPFS Mock (supports locks, errors, crash inspection)
// ============================================================================

interface MockOpfsEntry {
  data: Uint8Array;
  openHandles: number;
  flushCount: number;
  closeCount: number;
}

interface MockOpfsOptions {
  failWriteAfterBytes?: number;
  failWriteErrorName?: string;
}

function createMockOpfs(opts?: MockOpfsOptions): {
  provider: OpfsStorageProvider;
  files: Map<string, MockOpfsEntry>;
  removedNames: string[];
  getFileCallDuringOpenCount: () => number;
} {
  const files = new Map<string, MockOpfsEntry>();
  const removedNames: string[] = [];
  let getFileWhileOpen = 0;

  const ensureEntry = (name: string): MockOpfsEntry => {
    let e = files.get(name);
    if (!e) {
      e = { data: new Uint8Array(0), openHandles: 0, flushCount: 0, closeCount: 0 };
      files.set(name, e);
    }
    return e;
  };

  const makeFileHandle = (name: string): OpfsFileHandleLike => ({
    name,
    createSyncAccessHandle: async (): Promise<OpfsSyncAccessHandleLike> => {
      const entry = ensureEntry(name);
      if (entry.openHandles > 0) {
        const err = new Error('NoModificationAllowedError: handle already open');
        err.name = 'NoModificationAllowedError';
        throw err;
      }
      entry.openHandles++;
      let closed = false;
      let totalWrittenBytes = 0;

      return {
        write(buffer: BufferSource, options?: { at?: number }): number {
          if (closed) throw new Error('Handle already closed');
          const src =
            buffer instanceof ArrayBuffer
              ? new Uint8Array(buffer)
              : new Uint8Array(buffer.buffer, buffer.byteOffset, buffer.byteLength);
          if (
            opts?.failWriteAfterBytes !== undefined &&
            totalWrittenBytes + src.byteLength > opts.failWriteAfterBytes
          ) {
            const err = new Error(opts.failWriteErrorName ?? 'QuotaExceededError');
            err.name = opts.failWriteErrorName ?? 'QuotaExceededError';
            throw err;
          }
          const at = options?.at ?? entry.data.byteLength;
          const end = at + src.byteLength;
          if (end > entry.data.byteLength) {
            const grown = new Uint8Array(end);
            grown.set(entry.data);
            entry.data = grown;
          }
          entry.data.set(src, at);
          totalWrittenBytes += src.byteLength;
          return src.byteLength;
        },
        flush(): void {
          if (closed) throw new Error('Handle already closed');
          entry.flushCount++;
        },
        close(): void {
          if (!closed) {
            closed = true;
            entry.openHandles = Math.max(0, entry.openHandles - 1);
            entry.closeCount++;
          }
        },
        getSize(): number {
          return entry.data.byteLength;
        },
      };
    },
    getFile: async (): Promise<File> => {
      const entry = files.get(name);
      if (!entry) throw new Error(`File not found: ${name}`);
      if (entry.openHandles > 0) {
        getFileWhileOpen++;
        throw new Error('Cannot call getFile() while SyncAccessHandle is still open!');
      }
      const copy = new Uint8Array(entry.data.byteLength);
      copy.set(entry.data);
      return new File([copy], name, { type: 'audio/wav' });
    },
  });

  const dir: OpfsDirectoryHandleLike = {
    getFileHandle: async (name: string, options?: { create?: boolean }) => {
      if (!files.has(name)) {
        if (!options?.create) throw new Error(`NotFoundError: ${name}`);
        ensureEntry(name);
      }
      return makeFileHandle(name);
    },
    removeEntry: async (name: string) => {
      if (files.delete(name)) {
        removedNames.push(name);
      }
    },
    async *entries() {
      for (const name of files.keys()) {
        yield [name, { kind: 'file' as const, name }];
      }
    },
  };

  return {
    provider: {
      getDirectory: async () => dir,
    },
    files,
    removedNames,
    getFileCallDuringOpenCount: () => getFileWhileOpen,
  };
}

// ============================================================================
// Test 1: Bit-Exact 16-bit & 24-bit LE PCM Packing & Clamping
// ============================================================================

function testPcmPackingAndClamping(): void {
  const testVals = [-1.2, -1.0, -0.5, 0, 0.5, 1.0, 1.2];
  const expect16 = ['0080', '0080', '00c0', '0000', '0040', 'ff7f', 'ff7f'];
  const expect24 = ['000080', '000080', '0000c0', '000000', '000040', 'ffff7f', 'ffff7f'];

  const tmp16 = new Uint8Array(2);
  const tmp24 = new Uint8Array(3);
  for (let i = 0; i < testVals.length; i++) {
    const v = testVals[i];
    packSampleToInt16LE(v, tmp16, 0);
    assert(
      toHex(tmp16) === expect16[i],
      `16-bit sample ${v} must encode to ${expect16[i]}, got ${toHex(tmp16)}`
    );

    packSampleToInt24LE(v, tmp24, 0);
    assert(
      toHex(tmp24) === expect24[i],
      `24-bit sample ${v} must encode to ${expect24[i]}, got ${toHex(tmp24)}`
    );
  }

  // Non-finite samples must safely clamp to exact 0
  for (const bad of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
    packSampleToInt16LE(bad, tmp16, 0);
    packSampleToInt24LE(bad, tmp24, 0);
    assert(toHex(tmp16) === '0000', `Non-finite ${bad} in 16-bit must be 0000`);
    assert(toHex(tmp24) === '000000', `Non-finite ${bad} in 24-bit must be 000000`);
  }

  // Round-trip unpack check for 16-bit and 24-bit
  const inL = new Float32Array([-1.0, -0.5, 0, 0.25, 0.75, 1.0]);
  const inR = new Float32Array([1.0, 0.5, -0.25, 0, -0.75, -1.0]);
  const outL = new Float32Array(inL.length);
  const outR = new Float32Array(inR.length);

  for (const bits of [16, 24] as const) {
    const buf = new Uint8Array(inL.length * computeRecorderBlockAlign(bits));
    for (let i = 0; i < inL.length; i++) {
      if (bits === 16) {
        packSampleToInt16LE(inL[i], buf, i * 4);
        packSampleToInt16LE(inR[i], buf, i * 4 + 2);
      } else {
        packSampleToInt24LE(inL[i], buf, i * 6);
        packSampleToInt24LE(inR[i], buf, i * 6 + 3);
      }
    }
    unpackPcmLEToFloat32(buf, inL.length, bits, outL, outR);
    const tol = bits === 24 ? 1e-6 : 1e-4;
    for (let i = 0; i < inL.length; i++) {
      assertApprox(outL[i], inL[i], tol, `${bits}-bit L round-trip mismatch at idx ${i}`);
      assertApprox(outR[i], inR[i], tol, `${bits}-bit R round-trip mismatch at idx ${i}`);
    }
  }
  console.log('  [REC] PCM 16-bit/24-bit clamp & round-trip verified (000080 / ffff7f, 0 wrap)');
}

// ============================================================================
// Test 2: Quantum-Aligned Chunk Sizes & 40+ Chunk WAV Integrity (44.1 / 48 kHz)
// ============================================================================

async function testChunkMathAndHeaderIntegrity(): Promise<void> {
  assert(computeRecorderChunkQuanta(48000) === 94, '48 kHz must use 94 quanta');
  assert(computeRecorderChunkFrames(48000) === 12032, '48 kHz chunk must be 12,032 frames');
  assertApprox(computeRecorderChunkDurationMs(48000), 250.67, 0.02, '48 kHz chunk ~250.67 ms');
  assert(computeRecorderPoolMemoryBytes(48000, 16) === 376 * 1024, '48 kHz 16-bit pool must be 376 KB');
  assert(computeRecorderPoolMemoryBytes(48000, 24) === 564 * 1024, '48 kHz 24-bit pool must be 564 KB');

  assert(computeRecorderChunkQuanta(44100) === 86, '44.1 kHz must use 86 quanta');
  assert(computeRecorderChunkFrames(44100) === 11008, '44.1 kHz chunk must be 11,008 frames');
  assertApprox(computeRecorderChunkDurationMs(44100), 249.61, 0.02, '44.1 kHz chunk ~249.61 ms');
  assert(computeRecorderPoolMemoryBytes(44100, 16) === 344 * 1024, '44.1 kHz 16-bit pool must be 344 KB');
  assert(computeRecorderPoolMemoryBytes(44100, 24) === 516 * 1024, '44.1 kHz 24-bit pool must be 516 KB');

  assert(MAX_RIFF_DATA_BYTES === 0xffffffff - 44, 'MAX_RIFF_DATA_BYTES must equal 0xFFFFFFFF - 44');

  for (const sr of [44100, 48000]) {
    for (const bits of [16, 24] as RecorderBitDepth[]) {
      const mock = createMockOpfs();
      const ctrl = new RecorderSessionController({ opfsProvider: mock.provider });
      const backend = await ctrl.start(sr, bits, null);
      assert(backend === 'opfs', 'Expected opfs backend');

      const chunkBytes = computeRecorderChunkBytes(sr, bits);
      const chunkFrames = computeRecorderChunkFrames(sr);
      const chunks = 42; // > 40 chunks (~10.5 seconds)

      for (let i = 0; i < chunks; i++) {
        const buf = new ArrayBuffer(chunkBytes);
        new Uint8Array(buf).fill((i * 17) & 0xff);
        await ctrl.handleChunkPacket({
          type: 'chunk',
          buffer: buf,
          byteLength: chunkBytes,
          frames: chunkFrames,
          seq: i,
          isFinal: i === chunks - 1,
          droppedChunks: 0,
        });
      }

      assert(mock.getFileCallDuringOpenCount() === 0, 'fileHandle.getFile() must run strictly AFTER close()');

      const fileName = mock.files.keys().next().value as string;
      const entry = mock.files.get(fileName)!;
      assert(entry.openHandles === 0, 'OPFS handle must be closed after finalize');
      const expectedDataBytes = chunks * chunkBytes;
      assert(
        entry.data.byteLength === WAV_HEADER_BYTES + expectedDataBytes,
        `Exact WAV file size mismatch (${sr} Hz / ${bits}-bit)`
      );
      const parsed = parseWavHeader(entry.data.subarray(0, WAV_HEADER_BYTES));
      assert(parsed.valid, `RIFF header invalid (${sr} Hz / ${bits}-bit)`);
      assert(parsed.audioFormat === 1, 'AudioFormat must be 1 (PCM)');
      assert(parsed.numChannels === 2, 'NumChannels must be 2 (stereo)');
      assert(parsed.sampleRate === sr, 'SampleRate mismatch');
      assert(parsed.bitsPerSample === bits, 'BitsPerSample mismatch');
      assert(parsed.dataBytes === expectedDataBytes, 'Subchunk2Size mismatch');
      assert(parsed.chunkSize === 36 + expectedDataBytes, 'ChunkSize mismatch');

      // Verify discard triggers immediate removeEntry() quota cleanup
      await ctrl.discardCurrentOrNamed(fileName);
      assert(mock.files.size === 0 && mock.removedNames.includes(fileName), 'discard must call removeEntry()');
    }
  }
  console.log('  [REC] 42-chunk RIFF/WAV verified for 44.1/48 kHz × 16/24-bit + removeEntry cleanup');
}

// ============================================================================
// Test 3: Crash-Recovery Checkpoint (No stop() Called After 16 Chunks)
// ============================================================================

async function testCrashRecoveryCheckpoint(): Promise<void> {
  const mock = createMockOpfs();
  const ctrl = new RecorderSessionController({
    opfsProvider: mock.provider,
    checkpointIntervalChunks: 8,
  });
  await ctrl.start(48000, 24, null);
  const fileName = ctrl.getActiveFileName();
  const chunkBytes = computeRecorderChunkBytes(48000, 24);
  const chunkFrames = computeRecorderChunkFrames(48000);

  // Stream 16 chunks (2 checkpoints at chunk #8 and #16) and DO NOT call stop()!
  for (let i = 0; i < 16; i++) {
    const buf = new ArrayBuffer(chunkBytes);
    new Uint8Array(buf).fill(i + 1);
    await ctrl.handleChunkPacket({
      type: 'chunk',
      buffer: buf,
      byteLength: chunkBytes,
      frames: chunkFrames,
      seq: i,
      isFinal: false,
      droppedChunks: 0,
    });
  }

  // Simulate sudden tab kill / reload (release mock open handle count as OS/browser does on restart)
  const entry = mock.files.get(fileName)!;
  assert(entry.flushCount >= 3, `Expected initial + 2 checkpoint flushes, got ${entry.flushCount}`);
  entry.openHandles = 0;

  const expectedDataBytes = 16 * chunkBytes;
  const parsed = parseWavHeader(entry.data.subarray(0, WAV_HEADER_BYTES));
  assert(parsed.valid, 'Checkpointed file must already have a valid RIFF header without stop()');
  assert(parsed.dataBytes === expectedDataBytes, 'Checkpointed dataBytes must match all 16 chunks');
  assert(parsed.bitsPerSample === 24 && parsed.sampleRate === 48000, 'Checkpointed format mismatch');

  // Startup probe finds the unfinished checkpointed WAV file
  const recovered = await probeRecoveredOpfsRecording(mock.provider);
  assert(recovered !== null && recovered.fileName === fileName, 'Recovery probe must find orphaned WAV');
  assert(recovered!.dataBytes === expectedDataBytes, 'Recovered metadata dataBytes mismatch');

  await deleteOpfsEntrySafe(mock.provider, fileName);
  assert(mock.files.size === 0, 'Recovered file deletion must free OPFS entry');
  console.log('  [REC] Crash-recovery checkpoint after 16 chunks (no stop()) verified');
}

// ============================================================================
// Test 4: 8-Buffer Cyclic Pool Reuse Across 100 Chunks + Disk Stall Drops
// ============================================================================

async function testCyclicPoolZeroAllocAndStallDrop(): Promise<void> {
  const sr = 48000;
  const bits: RecorderBitDepth = 24;
  const chunkFrames = computeRecorderChunkFrames(sr);
  const chunkBytes = computeRecorderChunkBytes(sr, bits);
  const poolBytes = computeRecorderPoolMemoryBytes(sr, bits, RECORDER_POOL_SIZE);
  assert(poolBytes / 1024 <= 570, `Pool RAM must be <= 570 KB, got ${poolBytes / 1024}`);

  const mock = createMockOpfs();
  const proc = new ArtssSetRecorderProcessor();
  const ctrl = new RecorderSessionController({ opfsProvider: mock.provider });

  const initialBuffers: ArrayBuffer[] = [];
  const allowedRefs = new Set<ArrayBuffer>();
  for (let i = 0; i < RECORDER_POOL_SIZE; i++) {
    const ab = new ArrayBuffer(chunkBytes);
    initialBuffers.push(ab);
    allowedRefs.add(ab);
  }

  let stallMode = false;
  let seenPackets = 0;
  const pendingWrites: Promise<void>[] = [];

  // Bidirectional paired mock MessagePorts
  const workletSidePort = {
    onmessage: null as ((ev: MessageEvent) => void) | null,
    postMessage: (msg: unknown) => {
      const pkt = msg as SetRecorderChunkPacket;
      if (pkt.type !== 'chunk') return;
      seenPackets++;
      if (!pkt.isFinal) {
        assert(
          allowedRefs.has(pkt.buffer),
          `Pool violation: chunk #${pkt.seq} used a newly allocated ArrayBuffer!`
        );
      }
      if (!stallMode && !pkt.isFinal) {
        pendingWrites.push(ctrl.handleChunkPacket(pkt));
      } else if (pkt.isFinal) {
        pendingWrites.push(ctrl.handleChunkPacket(pkt));
      }
    },
    start: () => {},
    close: () => {},
  } as unknown as MessagePort;

  const workerSidePort = {
    onmessage: null as ((ev: MessageEvent) => void) | null,
    postMessage: (msg: unknown) => {
      if (!stallMode) {
        workletSidePort.onmessage?.({ data: msg } as MessageEvent);
      }
    },
    start: () => {},
    close: () => {},
  } as unknown as MessagePort;

  await ctrl.start(sr, bits, workerSidePort);
  proc.handleControlMessage({
    type: 'start',
    port: workletSidePort,
    sampleRate: sr,
    bitDepth: bits,
    chunkFrames,
    buffers: initialBuffers,
  });

  const inL = new Float32Array(128);
  const inR = new Float32Array(128);
  inL.fill(0.25);
  inR.fill(-0.25);

  // Run 100 full chunks (9,400 render quanta) — every buffer MUST recycle from the same 8 refs!
  const quantaFor100Chunks = 100 * 94;
  for (let q = 0; q < quantaFor100Chunks; q++) {
    proc.process([[inL, inR]], [], {});
    if ((q + 1) % 94 === 0 && pendingWrites.length > 0) {
      await Promise.all(pendingWrites);
      pendingWrites.length = 0;
    }
  }

  assert(seenPackets === 100, `Expected 100 chunk packets, got ${seenPackets}`);
  assert(proc.getDroppedChunks() === 0, `Expected 0 droppedChunks in normal flow, got ${proc.getDroppedChunks()}`);
  assert(ctrl.getStats().chunksWritten === 100, 'Controller must have written all 100 chunks');

  // Simulate > 2.0 s disk stall (no buffers recycled back from worker)
  stallMode = true;
  for (let q = 0; q < 10 * 94; q++) {
    proc.process([[inL, inR]], [], {});
  }
  assert(
    proc.getDroppedChunks() > 0,
    'Disk stall exhausting all 8 cyclic buffers must safely increment droppedChunks'
  );

  // Clean stop
  proc.handleControlMessage({ type: 'stop' });
  await Promise.all(pendingWrites);
  await ctrl.finalizeSession(null);

  console.log(
    `  [REC] 100-chunk 8-buffer pool reuse verified (0 new allocs, ${(poolBytes / 1024).toFixed(1)} KB, stall drops=${proc.getDroppedChunks()})`
  );
}

// ============================================================================
// Test 5: 4 GiB RIFF Ceiling Auto-Finalization Safety
// ============================================================================

async function testRiff4GbCeilingGuard(): Promise<void> {
  const mock = createMockOpfs();
  const events: RecorderWorkerOutboundMsg[] = [];
  const blockAlign = 6; // 24-bit stereo
  const chunkBytes = 6000; // 1000 frames
  const customCeiling = 14000 + 3; // Intentionally unaligned to verify frame-aligned clamp

  const ctrl = new RecorderSessionController({
    opfsProvider: mock.provider,
    maxRiffDataBytes: customCeiling,
    onEvent: (e) => events.push(e),
  });
  await ctrl.start(48000, 24, null);

  for (let i = 0; i < 4; i++) {
    if (!ctrl.getIsActive()) break;
    await ctrl.handleChunkPacket({
      type: 'chunk',
      buffer: new ArrayBuffer(chunkBytes),
      byteLength: chunkBytes,
      frames: 1000,
      seq: i,
      isFinal: false,
      droppedChunks: 0,
    });
  }

  assert(!ctrl.getIsActive(), 'Session must auto-finalize when reaching RIFF ceiling');
  const fin = events.find((e) => e.type === 'finalized');
  assert(Boolean(fin && fin.type === 'finalized'), 'Must emit finalized event');
  if (fin && fin.type === 'finalized') {
    assert(fin.result.limitReason === 'riff-4gb', `Expected riff-4gb limitReason, got ${fin.result.limitReason}`);
    assert(fin.result.dataBytes % blockAlign === 0, 'Clamped RIFF payload must stay frame-aligned');
    assert(fin.result.dataBytes <= customCeiling, 'Payload must never exceed RIFF ceiling');
  }
  console.log('  [REC] 4 GiB RIFF ceiling guard & frame-aligned auto-finalize verified');
}

// ============================================================================
// Test 6: Guaranteed try/finally Close (QuotaExceededError & Error) + Blob Fallback
// ============================================================================

async function testErrorCloseAndBlobFallback(): Promise<void> {
  // 6A. QuotaExceededError must close OPFS handle and auto-finalize valid already-written bytes
  const quotaMock = createMockOpfs({
    failWriteAfterBytes: WAV_HEADER_BYTES + 2 * 4000,
    failWriteErrorName: 'QuotaExceededError',
  });
  const qEvents: RecorderWorkerOutboundMsg[] = [];
  const qCtrl = new RecorderSessionController({
    opfsProvider: quotaMock.provider,
    onEvent: (e) => qEvents.push(e),
  });
  await qCtrl.start(48000, 16, null);
  for (let i = 0; i < 4; i++) {
    if (!qCtrl.getIsActive()) break;
    await qCtrl.handleChunkPacket({
      type: 'chunk',
      buffer: new ArrayBuffer(4000),
      byteLength: 4000,
      frames: 1000,
      seq: i,
      isFinal: false,
      droppedChunks: 0,
    });
  }
  const qFile = quotaMock.files.keys().next().value as string;
  assert(quotaMock.files.get(qFile)!.openHandles === 0, 'QuotaExceededError MUST close SyncAccessHandle');
  assert(qEvents.some((e) => e.type === 'error' && e.isQuota), 'Must emit quota error event');

  // 6B. Generic OpfsRecorderSink write error must always close handle in try/finally
  const errMock = createMockOpfs({
    failWriteAfterBytes: WAV_HEADER_BYTES + 100,
    failWriteErrorName: 'InvalidStateError',
  });
  const sink = new OpfsRecorderSink(errMock.provider);
  await sink.open({ sampleRate: 48000, bitDepth: 16, fileName: 'artss_live_rec_err.wav' });
  let threw = false;
  try {
    await sink.writeChunk(new Uint8Array(500), 125);
  } catch {
    threw = true;
  }
  assert(threw, 'Expected write error');
  await sink.abort();
  assert(errMock.files.size === 0, 'abort() must close handle and remove temp file');

  // 6C. Safari Private Mode fallback (opfsProvider = null) -> ChunkedBlobRecorderSink
  const fallbackEvents: RecorderWorkerOutboundMsg[] = [];
  const fbCtrl = new RecorderSessionController({
    opfsProvider: null,
    fallbackMaxRamBytes: 12000,
    onEvent: (e) => fallbackEvents.push(e),
  });
  const fbBackend = await fbCtrl.start(48000, 16, null);
  assert(fbBackend === 'blob-fallback', 'Missing OPFS must automatically select blob-fallback');
  for (let i = 0; i < 4; i++) {
    if (!fbCtrl.getIsActive()) break;
    await fbCtrl.handleChunkPacket({
      type: 'chunk',
      buffer: new ArrayBuffer(4000),
      byteLength: 4000,
      frames: 1000,
      seq: i,
      isFinal: false,
      droppedChunks: 0,
    });
  }
  const fbFin = fallbackEvents.find((e) => e.type === 'finalized');
  assert(Boolean(fbFin && fbFin.type === 'finalized'), 'Blob fallback must auto-finalize at RAM limit');
  if (fbFin && fbFin.type === 'finalized') {
    assert(fbFin.result.limitReason === 'ram-limit', 'Expected ram-limit on fallback ceiling');
    assert(fbFin.result.file !== null && fbFin.result.file.size === WAV_HEADER_BYTES + 12000, 'Fallback WAV Blob size mismatch');
    const head = new Uint8Array(await fbFin.result.file.slice(0, WAV_HEADER_BYTES).arrayBuffer());
    assert(parseWavHeader(head).valid, 'Fallback Blob must contain valid RIFF header');
  }

  // Quick check direct ChunkedBlobRecorderSink getter
  const blobSink = new ChunkedBlobRecorderSink(64 * 1024);
  assert(blobSink.getMaxRamBytes() === 64 * 1024, 'ChunkedBlobRecorderSink maxRamBytes mismatch');
  console.log('  [REC] QuotaExceededError close, abort cleanup & ChunkedBlobRecorderSink fallback verified');
}

// ============================================================================
// Test 7: Active Recording Survives iOS Screen-Lock Watchdog Rebuild
// ============================================================================

interface MockAudioParam {
  value: number;
  setValueAtTime: (v: number, t: number) => MockAudioParam;
  linearRampToValueAtTime: (v: number, t: number) => MockAudioParam;
  exponentialRampToValueAtTime: (v: number, t: number) => MockAudioParam;
  setTargetAtTime: (v: number, t: number, tc: number) => MockAudioParam;
  cancelScheduledValues: (t: number) => MockAudioParam;
  cancelAndHoldAtTime: (t: number) => MockAudioParam;
}

function makeParam(initial = 0): MockAudioParam {
  const p: MockAudioParam = {
    value: initial,
    setValueAtTime(v: number) { p.value = v; return p; },
    linearRampToValueAtTime(v: number) { p.value = v; return p; },
    exponentialRampToValueAtTime(v: number) { p.value = v; return p; },
    setTargetAtTime(v: number) { p.value = v; return p; },
    cancelScheduledValues() { return p; },
    cancelAndHoldAtTime() { return p; },
  };
  return p;
}

async function testWatchdogSurvivalDuringActiveRecording(): Promise<void> {
  const g = globalThis as unknown as {
    AudioContext?: unknown;
    AudioWorkletNode?: unknown;
    Worker?: unknown;
    MessageChannel?: unknown;
    window?: unknown;
    document?: unknown;
  };
  const prevAudioCtx = g.AudioContext;
  const prevWorkletNode = g.AudioWorkletNode;
  const prevWorker = g.Worker;
  const prevMC = g.MessageChannel;
  const prevWindow = g.window;
  const prevDoc = g.document;

  const recNodes: MockWorkletNode[] = [];
  const workerCmds: string[] = [];
  let nextCtxId = 1;

  class MockAudioNode {
    public readonly context: MockAudioContext;
    public disconnected = false;
    constructor(ctx: MockAudioContext) {
      this.context = ctx;
    }
    public connect(dest: unknown): unknown { return dest; }
    public disconnect(): void { this.disconnected = true; }
  }
  class MockWorkletNode extends MockAudioNode {
    public readonly name: string;
    public readonly port = {
      onmessage: null as ((ev: unknown) => void) | null,
      postMessage: () => {},
    };
    public readonly parameters = new Map<string, MockAudioParam>();
    constructor(ctx: MockAudioContext, name: string) {
      super(ctx);
      this.name = name;
      this.parameters.set('tempoRatio', makeParam(1.0));
      this.parameters.set('wetMix', makeParam(0.0));
      this.parameters.set('latencyMix', makeParam(1.0));
      if (name === 'artss-set-recorder-processor') {
        recNodes.push(this);
      }
    }
  }
  class MockGainNode extends MockAudioNode { public readonly gain = makeParam(1); }
  class MockBiquadFilterNode extends MockAudioNode {
    public type: BiquadFilterType = 'lowpass';
    public readonly frequency = makeParam(350);
    public readonly Q = makeParam(1);
    public readonly gain = makeParam(0);
  }
  class MockDynamicsCompressorNode extends MockAudioNode {
    public readonly threshold = makeParam(-24);
    public readonly knee = makeParam(30);
    public readonly ratio = makeParam(12);
    public readonly attack = makeParam(0.003);
    public readonly release = makeParam(0.25);
    public readonly reduction = 0;
  }
  class MockWaveShaperNode extends MockAudioNode {
    public curve: Float32Array | null = null;
    public oversample: OverSampleType = 'none';
  }
  class MockDelayNode extends MockAudioNode { public readonly delayTime = makeParam(0); }
  class MockConvolverNode extends MockAudioNode { public buffer: AudioBuffer | null = null; }
  class MockOscillatorNode extends MockAudioNode {
    public type: OscillatorType = 'sine';
    public readonly frequency = makeParam(440);
    public start(): void {}
    public stop(): void {}
  }
  class MockAnalyserNode extends MockAudioNode {
    public fftSize = 256;
    public smoothingTimeConstant = 0.8;
    public get frequencyBinCount(): number { return this.fftSize / 2; }
    public getFloatTimeDomainData(arr: Float32Array): void { arr.fill(0); }
    public getByteFrequencyData(arr: Uint8Array): void { arr.fill(0); }
  }
  class MockBufferSourceNode extends MockAudioNode {
    public buffer: AudioBuffer | null = null;
    public loop = false;
    public loopStart = 0;
    public loopEnd = 0;
    public readonly playbackRate = makeParam(1);
    public onended: (() => void) | null = null;
    public start(): void {}
    public stop(): void {}
  }
  class MockAudioBuffer {
    public readonly numberOfChannels: number;
    public readonly length: number;
    public readonly sampleRate: number;
    public readonly duration: number;
    constructor(ch: number, len: number, sr: number) {
      this.numberOfChannels = ch;
      this.length = len;
      this.sampleRate = sr;
      this.duration = len / sr;
    }
    public getChannelData(): Float32Array { return new Float32Array(this.length); }
  }
  class MockAudioContext {
    public readonly id: number;
    public readonly sampleRate = 48000;
    public state: AudioContextState = 'running';
    public currentTime = 0;
    public onstatechange: (() => void) | null = null;
    public readonly destination: MockAudioNode;
    public readonly audioWorklet = { addModule: async () => {} };
    constructor() {
      this.id = nextCtxId++;
      this.destination = new MockAudioNode(this);
    }
    public createGain() { return new MockGainNode(this); }
    public createBiquadFilter() { return new MockBiquadFilterNode(this); }
    public createDynamicsCompressor() { return new MockDynamicsCompressorNode(this); }
    public createWaveShaper() { return new MockWaveShaperNode(this); }
    public createChannelSplitter() { return new MockAudioNode(this); }
    public createChannelMerger() { return new MockAudioNode(this); }
    public createAnalyser() { return new MockAnalyserNode(this); }
    public createDelay() { return new MockDelayNode(this); }
    public createConvolver() { return new MockConvolverNode(this); }
    public createOscillator() { return new MockOscillatorNode(this); }
    public createBufferSource() { return new MockBufferSourceNode(this); }
    public createBuffer(ch: number, len: number, sr: number) { return new MockAudioBuffer(ch, len, sr); }
    public resume(): Promise<void> {
      if (this.state !== 'closed') {
        this.state = 'running';
        this.onstatechange?.();
      }
      return Promise.resolve();
    }
    public close(): Promise<void> {
      this.state = 'closed';
      return Promise.resolve();
    }
  }
  class MockWorker {
    public onmessage: ((ev: { data: unknown }) => void) | null = null;
    public onerror: ((ev: { message: string }) => void) | null = null;
    private readonly isRecorder: boolean;
    constructor(url: string | URL) {
      this.isRecorder = String(url).includes('recorder.worker');
    }
    public postMessage(msg: { type: string }): void {
      if (!this.isRecorder) return;
      workerCmds.push(msg.type);
      if (msg.type === 'start') {
        this.onmessage?.({
          data: { type: 'started', backend: 'opfs', fileName: 'artss_live_rec_mock.wav' },
        });
      }
    }
    public terminate(): void {
      if (!this.isRecorder) return;
      workerCmds.push('terminate');
    }
  }
  class MockMessageChannel {
    public readonly port1 = { postMessage: () => {}, close: () => {}, start: () => {}, onmessage: null };
    public readonly port2 = { postMessage: () => {}, close: () => {}, start: () => {}, onmessage: null };
  }

  const docListeners = new Map<string, Set<() => void>>();
  g.AudioContext = MockAudioContext;
  g.AudioWorkletNode = MockWorkletNode;
  g.Worker = MockWorker;
  g.MessageChannel = MockMessageChannel;
  g.window = { addEventListener() {}, removeEventListener() {} };
  g.document = {
    hidden: false,
    visibilityState: 'visible',
    addEventListener(type: string, cb: () => void) {
      if (!docListeners.has(type)) docListeners.set(type, new Set());
      docListeners.get(type)!.add(cb);
    },
    removeEventListener(type: string, cb: () => void) {
      docListeners.get(type)?.delete(cb);
    },
    dispatch(type: string) {
      for (const cb of Array.from(docListeners.get(type) ?? [])) cb();
    },
  };

  try {
    // Allow Worker mock inside this test (do NOT pass disableWebWorker)
    const core = new AudioCore({
      watchdogProbeMs: 35,
      resumeTimeoutMs: 40,
    });
    const ctx1 = (await core.init()) as unknown as MockAudioContext;
    assert(recNodes.length === 1 && recNodes[0].context === ctx1, 'Initial SetRecorderWorkletNode must belong to ctx1');

    // Start playing Deck A + start lossless 24-bit recording
    core.setRecorderBitDepth(24);
    const bufA = ctx1.createBuffer(2, 48000 * 30, 48000) as unknown as AudioBuffer;
    core.bindBufferToDeck('A', 'sig:A', bufA);
    core.getDeckChannel('A')!.startPlayback(0, 1.0, false, 0, 30, 0);

    const started = core.startMasterRecording();
    assert(started === true, 'startMasterRecording() must succeed with SetRecorderWorkletNode');
    assert(core.liveRecorder.isRecording() === true, 'LiveSetRecorder must be recording');
    assert(workerCmds[0] === 'start', 'Worker must receive start command');

    // Simulate iOS Screen-Lock freeze -> Watchdog recreates AudioContext!
    const mockDoc = g.document as { hidden: boolean; visibilityState: string; dispatch: (t: string) => void };
    mockDoc.hidden = true;
    mockDoc.visibilityState = 'hidden';
    mockDoc.dispatch('visibilitychange');
    mockDoc.hidden = false;
    mockDoc.visibilityState = 'visible';
    mockDoc.dispatch('visibilitychange');

    await new Promise((r) => setTimeout(r, 110));

    const ctx2 = core.getContext() as unknown as MockAudioContext;
    assert(ctx2 !== ctx1, 'Watchdog must recreate ctx2');
    assert(core.hasForeignContextNodes() === false, 'Zero foreign-context nodes allowed after Watchdog rebuild');
    assert(recNodes.length === 2 && recNodes[1].context === ctx2, 'SetRecorderWorkletNode must rebuild on ctx2');
    assert(recNodes[0].disconnected === true, 'Old SetRecorderWorkletNode must be disconnected');
    assert(core.liveRecorder.isRecording() === true, 'Recording must stay active across Watchdog rebuild');
    assert(
      workerCmds.includes('rebind-port'),
      'LiveSetRecorder must seamlessly send rebind-port to live RecorderWorker'
    );

    const diag = core.getDiagnostics().recorder;
    assert(diag.state === 'recording' && diag.bitDepth === 24 && diag.backend === 'opfs', 'Diagnostics mismatch after rebuild');
    assert(diag.poolMemoryKb === 564, `Expected 564 KB pool for 24-bit @ 48 kHz, got ${diag.poolMemoryKb}`);

    core.dispose();
    assert(getActiveAudioContextCount() === 0, 'dispose() must release singleton context');
    assert(recNodes[1].disconnected === true, 'dispose() must disconnect rebuilt SetRecorderWorkletNode');
    assert(workerCmds.includes('terminate'), 'dispose() must terminate RecorderWorker');
    console.log('  [REC] Watchdog rebuild survival & seamless rebind-port verified');
  } finally {
    g.AudioContext = prevAudioCtx;
    g.AudioWorkletNode = prevWorkletNode;
    g.Worker = prevWorker;
    g.MessageChannel = prevMC;
    g.window = prevWindow;
    g.document = prevDoc;
  }
}

// ============================================================================
// Test 8: Static Bundle, Diagnostics & Minimal UI Audit
// ============================================================================

function testStaticBundleAndDiagnostics(): void {
  const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');

  const distAssetsDir = path.join(root, 'dist/assets');
  if (fs.existsSync(distAssetsDir)) {
    const files = fs.readdirSync(distAssetsDir);
    const workletFile = files.find((f) => f.startsWith('setRecorder.worklet-') && f.endsWith('.js'));
    assert(Boolean(workletFile), 'Production dist/assets must contain standalone setRecorder.worklet-*.js');
    const workletCode = fs.readFileSync(path.join(distAssetsDir, workletFile!), 'utf8');
    assert(
      workletCode.includes('artss-set-recorder-processor'),
      'setRecorder.worklet bundle must register artss-set-recorder-processor'
    );

    const workerFile = files.find((f) => f.startsWith('recorder.worker-') && f.endsWith('.js'));
    assert(Boolean(workerFile), 'Production dist/assets must contain standalone recorder.worker-*.js');

    const indexFile = files.find((f) => f.startsWith('index-') && f.endsWith('.js'));
    assert(Boolean(indexFile), 'Production dist/assets must contain index-*.js');
    const indexCode = fs.readFileSync(path.join(distAssetsDir, indexFile!), 'utf8');
    assert(
      !indexCode.includes('data:application/javascript') && !indexCode.includes('data:text/javascript'),
      'Production index bundle must contain ZERO data: URL worklet/worker modules'
    );
  }

  // Verify buildWavHeader smoke sanity
  const h = buildWavHeader(new Uint8Array(44), 48000, 24, 0);
  assert(parseWavHeader(h).valid, 'buildWavHeader(0) must be valid');

  // Verify DjReleaseEngine.ts exposes recorder diagnostics fields
  const engineSrc = fs.readFileSync(path.join(root, 'src/audio/DjReleaseEngine.ts'), 'utf8');
  assert(engineSrc.includes('readonly recorder: RecorderDiagnostics;'), 'EngineDiagnostics must expose recorder');

  const recSrc = fs.readFileSync(path.join(root, 'src/audio/LiveSetRecorder.ts'), 'utf8');
  for (const f of [
    'state:',
    'bitDepth:',
    'backend:',
    'chunksWritten:',
    'droppedChunks:',
    'bytesWritten:',
    'durationSec:',
    'poolMemoryKb:',
    'hasRecoveredFile:',
  ]) {
    assert(recSrc.includes(f), `RecorderDiagnostics must expose ${f}`);
  }

  const uiSrc = fs.readFileSync(path.join(root, 'src/ui/DjReleaseUI.ts'), 'utf8');
  const i18nSrc = fs.readFileSync(path.join(root, 'src/ui/i18n/translations.ts'), 'utf8');
  assert(
    uiSrc.includes('LIVE RECORDER') ||
      (uiSrc.includes("this.tr('recTitle')") && i18nSrc.includes('recTitle:')),
    'Pro drawer must contain LIVE RECORDER section'
  );
  assert(uiSrc.includes('data-action="select-rec-bits"'), 'Pro drawer must contain 16/24-bit toggle');
  assert(uiSrc.includes('data-action="rec-save"'), 'Pro drawer must contain SAVE WAV button');
  assert(uiSrc.includes('data-action="rec-discard"'), 'Pro drawer must contain DISCARD button');
  console.log('  [REC] Static bundle (setRecorder.worklet + recorder.worker, 0 data: URLs) & UI contract verified');
}

async function main(): Promise<void> {
  testPcmPackingAndClamping();
  await testChunkMathAndHeaderIntegrity();
  await testCrashRecoveryCheckpoint();
  await testCyclicPoolZeroAllocAndStallDrop();
  await testRiff4GbCeilingGuard();
  await testErrorCloseAndBlobFallback();
  await testWatchdogSurvivalDuringActiveRecording();
  testStaticBundleAndDiagnostics();
  console.log('ALL_STEP12_INVARIANTS_PASSED');
}

void main().catch((err) => {
  console.error(err);
  process.exit(1);
});
