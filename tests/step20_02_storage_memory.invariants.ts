/**
 * ARTSS DJ CREATOR — Step 20.02 (Modernization Step 2 of 15) Invariant Suite
 *
 * Verifies production iOS memory & native storage invariants:
 * 1. Atomic Release-Before-Decode on 2 x 130 MB WAV (48 kHz / 24-bit -> 173.34 MiB Float32 PCM each).
 * 2. Exclusive FIFO `decodeLock` serialization (zero parallel WAV decode overlap + error recovery).
 * 3. Bit-exact `extractPinnedSlice` strictly via `copyFromChannel`/`copyToChannel` + 32 MiB ceiling.
 * 4. Xcode container UUID rotation resilience, strict `RelativeMediaPath` guards, zero Base64 reads,
 *    orphan pruning, and static code hygiene audit.
 * 5. Jetsam RAM pressure tier classification (`nominal`, `conservative_50`, `strict_65`, `critical_85`).
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import {
  ARCHITECTURE_LIMITS,
  asRelativeMediaPath,
  type AudioMemorySnapshot,
  type RelativeMediaPath,
  type StoredTrackRecord,
} from '../src/contracts';
import {
  AudioMemoryManager,
  DEVICE_MEMORY_BUDGET_BYTES,
  PinnedPoolLimitError,
  computeAudioBufferBytes,
  type AudioBufferLike,
} from '../src/audio/AudioMemoryManager';
import {
  MAX_ANALYSIS_JSON_BYTES,
  NativeFileStore,
  createWebFallbackStorageAdapter,
  validateStoredTrackRecord,
  type BinaryBlobWriter,
  type NativeStorageAdapter,
} from '../src/storage/NativeFileStore';

const ROOT = process.cwd();

/**
 * Lightweight structural mock for huge 173.34 MiB WAV accounting tests without allocating 350 MiB RAM.
 */
function createVirtualAudioBuffer(
  length: number,
  numberOfChannels: number,
  sampleRate = 48_000
): AudioBufferLike {
  return {
    length,
    numberOfChannels,
    sampleRate,
    duration: length / sampleRate,
    copyFromChannel(destination: Float32Array<ArrayBuffer>, _channelNumber: number, _offset = 0): void {
      destination.fill(0);
    },
    copyToChannel(_source: Float32Array<ArrayBuffer>, _channelNumber: number, _offset = 0): void {
      // no-op for virtual memory accounting buffer
    },
  };
}

/**
 * Full sample-backed `AudioBufferLike` with call instrumentation and NO `getChannelData()` method
 * so we prove `extractPinnedSlice` exclusively uses `copyFromChannel` / `copyToChannel`.
 */
interface InstrumentedAudioBuffer extends AudioBufferLike {
  readonly channelsData: readonly Float32Array<ArrayBuffer>[];
  copyFromChannelCalls: number;
  copyToChannelCalls: number;
}

function createSampleBackedAudioBuffer(
  numberOfChannels: number,
  length: number,
  sampleRate: number,
  fillSample?: (channel: number, index: number) => number
): InstrumentedAudioBuffer {
  const channelsData: Float32Array<ArrayBuffer>[] = [];
  for (let ch = 0; ch < numberOfChannels; ch++) {
    const arr = new Float32Array(length);
    if (fillSample) {
      for (let i = 0; i < length; i++) {
        arr[i] = fillSample(ch, i);
      }
    }
    channelsData.push(arr);
  }

  const buf: InstrumentedAudioBuffer = {
    length,
    numberOfChannels,
    sampleRate,
    duration: length / sampleRate,
    channelsData,
    copyFromChannelCalls: 0,
    copyToChannelCalls: 0,
    copyFromChannel(
      destination: Float32Array<ArrayBuffer>,
      channelNumber: number,
      bufferOffset = 0
    ): void {
      buf.copyFromChannelCalls += 1;
      const src = channelsData[channelNumber];
      assert.ok(src, `Invalid channelNumber ${channelNumber}`);
      const end = Math.min(src.length, bufferOffset + destination.length);
      const count = Math.max(0, end - bufferOffset);
      destination.set(src.subarray(bufferOffset, bufferOffset + count), 0);
      if (count < destination.length) {
        destination.fill(0, count);
      }
    },
    copyToChannel(
      source: Float32Array<ArrayBuffer>,
      channelNumber: number,
      bufferOffset = 0
    ): void {
      buf.copyToChannelCalls += 1;
      const dst = channelsData[channelNumber];
      assert.ok(dst, `Invalid channelNumber ${channelNumber}`);
      dst.set(source, bufferOffset);
    },
  };

  return buf;
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function testReleaseBeforeDecodeHeavyWavs(): Promise<void> {
  // 22,720,000 frames * 2 channels * 4 bytes = 181,760,000 bytes (~173.34 MiB per track)
  const WAV_130MB_FRAMES = 22_720_000;
  const deckAInitial = createVirtualAudioBuffer(WAV_130MB_FRAMES, 2, 48_000);
  const deckBInitial = createVirtualAudioBuffer(WAV_130MB_FRAMES, 2, 48_000);
  const deckBNext = createVirtualAudioBuffer(WAV_130MB_FRAMES, 2, 48_000);

  const expectedSingleBytes = computeAudioBufferBytes(deckAInitial);
  assert.equal(expectedSingleBytes, 22_720_000 * 2 * 4);
  const expectedSingleMiB = expectedSingleBytes / (1024 * 1024);
  assert.ok(
    expectedSingleMiB > 173.3 && expectedSingleMiB < 173.4,
    `Expected ~173.34 MiB per heavy WAV, got ${expectedSingleMiB.toFixed(2)} MiB`
  );

  const manager = new AudioMemoryManager({ profile: 'iphone_400mb' });
  const observedSnapshots: AudioMemorySnapshot[] = [];
  const unsubscribe = manager.subscribe((snap) => observedSnapshots.push(snap));

  manager.setDeckBuffer('A', deckAInitial);
  manager.setDeckBuffer('B', deckBInitial);

  const beforeSwap = manager.getSnapshot();
  assert.equal(beforeSwap.deckABytes, expectedSingleBytes);
  assert.equal(beforeSwap.deckBBytes, expectedSingleBytes);
  assert.equal(beforeSwap.totalBytes, expectedSingleBytes * 2);

  let releaseCurrentCalled = false;
  let checkedInsideDecode = false;

  const swapped = await manager.replaceDeckBufferSafely({
    deckId: 'B',
    releaseCurrent: () => {
      releaseCurrentCalled = true;
    },
    decodeNext: async () => {
      checkedInsideDecode = true;
      assert.equal(releaseCurrentCalled, true, 'releaseCurrent must run BEFORE decodeNext');
      assert.equal(manager.getDeckBuffer('B'), null, 'Deck B buffer must be null during decodeNext');
      const midSnap = manager.getSnapshot();
      assert.equal(midSnap.deckBBytes, 0, 'deckBBytes must drop to 0 BEFORE decoding Track 3');
      assert.equal(
        midSnap.totalBytes,
        expectedSingleBytes,
        'totalBytes during decodeNext must equal Deck A only (~173.34 MiB, NOT ~346.68 MiB)'
      );
      assert.equal(midSnap.decodeLockHeld, true, 'decodeLockHeld must be true during decodeNext');
      await delay(5);
      return deckBNext;
    },
  });

  assert.equal(checkedInsideDecode, true);
  assert.equal(swapped, deckBNext);
  assert.equal(manager.getDeckBuffer('B'), deckBNext);

  const afterSwap = manager.getSnapshot();
  assert.equal(afterSwap.deckABytes, expectedSingleBytes);
  assert.equal(afterSwap.deckBBytes, expectedSingleBytes);
  assert.equal(afterSwap.totalBytes, expectedSingleBytes * 2);
  assert.equal(afterSwap.decodeLockHeld, false);

  // Confirm subscribers observed the zeroed Deck B snapshot prior to Track 3 binding
  assert.ok(
    observedSnapshots.some((s) => s.deckBBytes === 0 && s.totalBytes === expectedSingleBytes),
    'Subscribers must receive intermediate released snapshot before decodeNext finishes'
  );

  // AbortSignal safety: aborting mid-decode must not bind the decoded buffer and must release lock
  const abortController = new AbortController();
  const abortedResult = await manager.replaceDeckBufferSafely({
    deckId: 'B',
    signal: abortController.signal,
    releaseCurrent: () => {},
    decodeNext: async () => {
      abortController.abort();
      return createVirtualAudioBuffer(10_000, 2, 48_000);
    },
  });
  assert.equal(abortedResult, null, 'Aborted replaceDeckBufferSafely must return null');
  assert.equal(manager.getDeckBuffer('B'), null, 'Aborted decode must leave deck buffer null');
  assert.equal(manager.isDecodeLockHeld(), false, 'decodeLock must be released on abort');

  unsubscribe();
  manager.dispose();
}

async function testDecodeLockFifoSerializationAndErrorRecovery(): Promise<void> {
  const manager = new AudioMemoryManager();
  const events: string[] = [];

  const bufA = createVirtualAudioBuffer(48_000, 2, 48_000);
  const bufB = createVirtualAudioBuffer(96_000, 2, 48_000);

  const [resA, resB] = await Promise.all([
    manager.replaceDeckBufferSafely({
      deckId: 'A',
      releaseCurrent: () => {},
      decodeNext: async () => {
        events.push('A:start');
        await delay(25);
        events.push('A:end');
        return bufA;
      },
    }),
    manager.replaceDeckBufferSafely({
      deckId: 'B',
      releaseCurrent: () => {},
      decodeNext: async () => {
        events.push('B:start');
        await delay(10);
        events.push('B:end');
        return bufB;
      },
    }),
  ]);

  assert.equal(resA, bufA);
  assert.equal(resB, bufB);
  assert.deepEqual(
    events,
    ['A:start', 'A:end', 'B:start', 'B:end'],
    `Concurrent decodes must serialize strictly in FIFO order, got: ${events.join(', ')}`
  );
  assert.equal(manager.isDecodeLockHeld(), false);

  // Error recovery: Deck A throws -> decodeLock MUST release -> Deck B succeeds cleanly
  const recoveryEvents: string[] = [];
  const bufB2 = createVirtualAudioBuffer(64_000, 2, 48_000);

  const deckAPromise = manager.replaceDeckBufferSafely({
    deckId: 'A',
    releaseCurrent: () => {},
    decodeNext: async () => {
      recoveryEvents.push('A:fail-start');
      await delay(10);
      recoveryEvents.push('A:fail-throw');
      throw new Error('Corrupted WAV header');
    },
  });

  const deckBPromise = manager.replaceDeckBufferSafely({
    deckId: 'B',
    releaseCurrent: () => {},
    decodeNext: async () => {
      recoveryEvents.push('B:recover-start');
      await delay(5);
      recoveryEvents.push('B:recover-end');
      return bufB2;
    },
  });

  await assert.rejects(() => deckAPromise, /Corrupted WAV header/);
  const recoveredB = await deckBPromise;
  assert.equal(recoveredB, bufB2);
  assert.deepEqual(recoveryEvents, [
    'A:fail-start',
    'A:fail-throw',
    'B:recover-start',
    'B:recover-end',
  ]);
  assert.equal(manager.isDecodeLockHeld(), false);

  manager.dispose();
}

function testPinnedSliceBitExactnessAnd32MbCeiling(): void {
  const manager = new AudioMemoryManager();
  const sampleRate = 48_000;
  const totalFrames = sampleRate * 4; // 4.0 seconds

  const source = createSampleBackedAudioBuffer(2, totalFrames, sampleRate, (ch, i) => {
    const base = Math.sin((i + 1) * (ch === 0 ? 0.0137 : 0.0291)) * 0.75;
    return Math.fround(base + (ch === 0 ? 0.125 : -0.25));
  });

  let createdDest: InstrumentedAudioBuffer | null = null;
  const entry = manager.extractPinnedSlice({
    pinnedId: 'hook-vocal-1',
    sourceBuffer: source,
    startSec: 1.0,
    endSec: 2.5,
    createBuffer: (channels, length, sr) => {
      createdDest = createSampleBackedAudioBuffer(channels, length, sr);
      return createdDest;
    },
  });

  const expectedFrames = Math.round(2.5 * sampleRate) - Math.floor(1.0 * sampleRate); // 72,000
  assert.equal(expectedFrames, 72_000);
  assert.ok(createdDest !== null);
  const dest = createdDest as InstrumentedAudioBuffer;

  // 72,000 frames across 2 channels with 16,384-frame chunking = 5 chunks * 2 channels = 10 calls each
  assert.ok(source.copyFromChannelCalls >= 10, `Expected chunked copyFromChannel calls, got ${source.copyFromChannelCalls}`);
  assert.ok(dest.copyToChannelCalls >= 10, `Expected chunked copyToChannel calls, got ${dest.copyToChannelCalls}`);
  assert.equal(entry.buffer.length, expectedFrames);
  assert.equal(entry.byteLength, expectedFrames * 2 * 4);
  assert.equal(manager.getPinnedBuffer('hook-vocal-1'), dest);

  // Bit-exact verification for every sample across both channels
  const startOffset = 48_000;
  for (let ch = 0; ch < 2; ch++) {
    const srcArr = source.channelsData[ch];
    const dstArr = dest.channelsData[ch];
    assert.ok(srcArr && dstArr);
    for (let i = 0; i < expectedFrames; i++) {
      assert.equal(
        dstArr[i],
        srcArr[startOffset + i],
        `Bit mismatch at channel ${ch}, frame ${i}`
      );
    }
  }

  // Now test strict 32 MiB ceiling enforcement without corrupting pool accounting
  manager.releaseAllPinned();
  assert.equal(manager.getSnapshot().pinnedPoolBytes, 0);

  // 1,048,576 frames * 2 channels * 4 bytes = 8,388,608 bytes (exact 8 MiB per slice)
  const frames8MiB = 1_048_576;
  const largeSource = createVirtualAudioBuffer(frames8MiB * 2, 2, 48_000);
  const duration8MiB = frames8MiB / 48_000;

  for (let i = 0; i < 4; i++) {
    manager.extractPinnedSlice({
      pinnedId: `pad-${i}`,
      sourceBuffer: largeSource,
      startSec: 0,
      endSec: duration8MiB,
      createBuffer: (ch, len, sr) => createVirtualAudioBuffer(len, ch, sr),
    });
  }

  assert.equal(
    manager.getSnapshot().pinnedPoolBytes,
    ARCHITECTURE_LIMITS.MAX_PINNED_POOL_BYTES,
    'Pool must hold exact 32 MiB (4 x 8 MiB slices)'
  );

  // Next slice must throw PinnedPoolLimitError BEFORE allocating dest buffer
  let allocatorCalledOnOverflow = false;
  assert.throws(
    () => {
      manager.extractPinnedSlice({
        pinnedId: 'pad-overflow',
        sourceBuffer: largeSource,
        startSec: 0,
        endSec: 0.1,
        createBuffer: (ch, len, sr) => {
          allocatorCalledOnOverflow = true;
          return createVirtualAudioBuffer(len, ch, sr);
        },
      });
    },
    (err: unknown) => {
      assert.ok(err instanceof PinnedPoolLimitError, 'Must throw PinnedPoolLimitError');
      assert.equal(err.limitBytes, ARCHITECTURE_LIMITS.MAX_PINNED_POOL_BYTES);
      assert.equal(err.availableBytes, 0);
      assert.ok(err.requestedBytes > 0);
      return true;
    }
  );
  assert.equal(
    allocatorCalledOnOverflow,
    false,
    'createBuffer must NOT be called when MAX_PINNED_POOL_BYTES would be exceeded'
  );
  assert.equal(
    manager.getSnapshot().pinnedPoolBytes,
    ARCHITECTURE_LIMITS.MAX_PINNED_POOL_BYTES,
    'pinnedPoolBytes must remain uncorrupted after rejected allocation'
  );

  assert.equal(manager.releasePinned('pad-0'), true);
  assert.equal(manager.getSnapshot().pinnedPoolBytes, 24 * 1024 * 1024);

  assert.equal(manager.releaseAllPinned(), 3);
  assert.equal(manager.getSnapshot().pinnedPoolBytes, 0);
  manager.dispose();
}

async function testNativeFileStoreUuidRotationZeroBase64AndOrphans(): Promise<void> {
  let activeContainerUuid = 'UUID-AAA-1111';
  const storedFiles = new Map<string, Uint8Array>();
  const storedPrefs = new Map<string, string>();
  const fetchedUrls: string[] = [];
  let forbiddenReadFileCalls = 0;

  // Seed a binary track payload
  const wavPayload = new Uint8Array([0x52, 0x49, 0x46, 0x46, 0x24, 0x00, 0x00, 0x00, 0x57, 0x41, 0x56, 0x45]);
  storedFiles.set('tracks/set01.wav', wavPayload);
  storedFiles.set('analysis/orphan-old.json', new TextEncoder().encode('{"stale":true}'));
  storedFiles.set('analysis/keep-01.json', new TextEncoder().encode('{"bpm":126}'));
  storedFiles.set('artwork/orphan-cover.jpg', new Uint8Array([0xff, 0xd8, 0xff, 0xd9]));
  storedFiles.set('artwork/keep-cover.jpg', new Uint8Array([0xff, 0xd8, 0xff, 0xd9]));

  const mockNativeAdapter: NativeStorageAdapter & { readFile?: () => never } = {
    isNativePlatform: () => true,
    async getFileUri(relativePath: RelativeMediaPath): Promise<string> {
      return `file:///var/mobile/Containers/Data/Application/${activeContainerUuid}/Documents/${relativePath}`;
    },
    convertFileSrc(fileUri: string): string {
      return fileUri.replace(/^file:\/\//, 'capacitor://localhost/_capacitor_file_');
    },
    async fetchUrl(url: string): Promise<Response> {
      fetchedUrls.push(url);
      const marker = `/Application/${activeContainerUuid}/Documents/`;
      const idx = url.indexOf(marker);
      if (idx < 0) {
        return new Response(null, { status: 404 });
      }
      const rel = url.slice(idx + marker.length);
      const bytes = storedFiles.get(rel);
      if (!bytes) {
        return new Response(null, { status: 404 });
      }
      const copy = new Uint8Array(bytes.byteLength);
      copy.set(bytes);
      return new Response(copy, { status: 200 });
    },
    async writeBinaryBlob(relativePath: RelativeMediaPath, blob: Blob, writer?: BinaryBlobWriter): Promise<void> {
      if (writer) {
        await writer.writeBlob({ relativePath, directory: 'DATA', blob, recursive: true });
        return;
      }
      const ab = await blob.arrayBuffer();
      storedFiles.set(relativePath, new Uint8Array(ab));
    },
    async writeUtf8Text(relativePath: RelativeMediaPath, text: string): Promise<void> {
      storedFiles.set(relativePath, new TextEncoder().encode(text));
    },
    async listDirectory(relativeDir: RelativeMediaPath): Promise<readonly string[]> {
      const prefix = `${relativeDir}/`;
      const names: string[] = [];
      for (const key of storedFiles.keys()) {
        if (key.startsWith(prefix)) {
          const rest = key.slice(prefix.length);
          if (rest.length > 0 && !rest.includes('/')) {
            names.push(rest);
          }
        }
      }
      return names.sort();
    },
    async deleteFile(relativePath: RelativeMediaPath): Promise<void> {
      storedFiles.delete(relativePath);
    },
    async getPreference(key: string): Promise<string | null> {
      return storedPrefs.get(key) ?? null;
    },
    async setPreference(key: string, value: string): Promise<void> {
      storedPrefs.set(key, value);
    },
    async removePreference(key: string): Promise<void> {
      storedPrefs.delete(key);
    },
    readFile(): never {
      forbiddenReadFileCalls += 1;
      throw new Error('FORBIDDEN: Base64 readFile must never be called!');
    },
  };

  const store = new NativeFileStore({ adapter: mockNativeAdapter });
  const trackRelPath = asRelativeMediaPath('tracks/set01.wav');

  // Launch 1 (UUID-AAA-1111)
  const urlRun1 = await store.resolvePlaybackUrl(trackRelPath);
  assert.equal(
    urlRun1,
    'capacitor://localhost/_capacitor_file_/var/mobile/Containers/Data/Application/UUID-AAA-1111/Documents/tracks/set01.wav'
  );

  // Simulated Xcode rebuild / iOS container UUID rotation (Launch 2 -> UUID-BBB-2222)
  activeContainerUuid = 'UUID-BBB-2222';
  const urlRun2 = await store.resolvePlaybackUrl(trackRelPath);
  assert.equal(
    urlRun2,
    'capacitor://localhost/_capacitor_file_/var/mobile/Containers/Data/Application/UUID-BBB-2222/Documents/tracks/set01.wav'
  );
  assert.notEqual(urlRun1, urlRun2, 'Playback URL must NEVER cache stale Xcode container UUID');

  // Binary read MUST stream via fetch(resolvedUrl) and NEVER touch readFile
  const readBuf = await store.readAsArrayBuffer(trackRelPath);
  assert.deepEqual(new Uint8Array(readBuf), wavPayload);
  assert.equal(forbiddenReadFileCalls, 0);
  assert.equal(fetchedUrls.length, 1);
  assert.equal(fetchedUrls[0], urlRun2);

  // Blob read also streams via fetch(resolvedUrl)
  const readBlob = await store.readAsBlob(trackRelPath);
  assert.deepEqual(new Uint8Array(await readBlob.arrayBuffer()), wavPayload);
  assert.equal(forbiddenReadFileCalls, 0);

  // Reject any absolute or traversal path immediately
  const illegalPaths = [
    'file:///var/mobile/Containers/Data/Application/UUID-AAA/Documents/tracks/set01.wav',
    'capacitor://localhost/_capacitor_file_/tracks/set01.wav',
    'https://example.com/set01.wav',
    '/tracks/set01.wav',
    '../escape.wav',
    'tracks/../escape.wav',
  ];
  for (const illegal of illegalPaths) {
    await assert.rejects(
      () => store.resolvePlaybackUrl(illegal as RelativeMediaPath),
      /Invalid RelativeMediaPath/
    );
    await assert.rejects(
      () => store.readAsArrayBuffer(illegal as RelativeMediaPath),
      /Invalid RelativeMediaPath/
    );
    assert.throws(
      () =>
        validateStoredTrackRecord({
          trackId: 'bad',
          title: 'Bad',
          artist: 'Bad',
          mimeType: 'audio/wav',
          byteLength: 100,
          durationSec: 10,
          relativePath: illegal as RelativeMediaPath,
          artworkRelativePath: null,
          contentSignature: 'sig',
          addedAtMs: 0,
          lastPlayedAtMs: 0,
        } satisfies StoredTrackRecord),
      /Invalid RelativeMediaPath/
    );
  }

  // Analysis JSON save/load (< 512 KiB) & oversize rejection
  await store.saveAnalysisJson('track_42', { bpm: 128, camelotKey: '8A' });
  const loadedAnalysis = await store.loadAnalysisJson<{ bpm: number; camelotKey: string }>('track_42');
  assert.deepEqual(loadedAnalysis, { bpm: 128, camelotKey: '8A' });
  assert.equal(forbiddenReadFileCalls, 0);

  const hugeJson = { blob: 'x'.repeat(MAX_ANALYSIS_JSON_BYTES + 1024) };
  await assert.rejects(
    () => store.saveAnalysisJson('oversized', hugeJson),
    /exceeds/
  );

  // Preferences round-trip
  await store.saveJsonPreference('library_index', { version: 2, tracks: ['set01'] });
  const loadedPref = await store.loadJsonPreference<{ version: number; tracks: string[] }>('library_index');
  assert.deepEqual(loadedPref, { version: 2, tracks: ['set01'] });

  // Streaming BinaryBlobWriter injection check
  let writerCalledWith: RelativeMediaPath | null = null;
  const customWriter: BinaryBlobWriter = {
    async writeBlob({ relativePath, blob }): Promise<void> {
      writerCalledWith = relativePath;
      storedFiles.set(relativePath, new Uint8Array(await blob.arrayBuffer()));
    },
  };
  await store.writeBinaryFile(
    asRelativeMediaPath('tracks/streamed.wav'),
    new Blob([wavPayload]),
    customWriter
  );
  assert.equal(writerCalledWith, asRelativeMediaPath('tracks/streamed.wav'));

  // Orphan pruning keeps referenced analysis & artwork files and deletes unreferenced ones
  const pruneReport = await store.verifyAndPruneOrphans(
    new Set<string>(['analysis/keep-01.json', 'analysis/track_42.json', 'artwork/keep-cover.jpg'])
  );
  assert.deepEqual(pruneReport.deletedPaths, [
    asRelativeMediaPath('analysis/orphan-old.json'),
    asRelativeMediaPath('artwork/orphan-cover.jpg'),
  ]);
  assert.equal(pruneReport.failedPaths.length, 0);
  assert.equal(storedFiles.has('analysis/orphan-old.json'), false);
  assert.equal(storedFiles.has('artwork/orphan-cover.jpg'), false);
  assert.equal(storedFiles.has('analysis/keep-01.json'), true);
  assert.equal(storedFiles.has('artwork/keep-cover.jpg'), true);

  // Web fallback adapter sanity test (OPFS disabled -> pure in-memory Blob + pref store)
  const webStore = new NativeFileStore({
    adapter: createWebFallbackStorageAdapter({ useOpfs: false }),
  });
  await webStore.writeBinaryFile(asRelativeMediaPath('tracks/web_demo.wav'), new Blob([wavPayload]));
  const webRead = await webStore.readAsArrayBuffer(asRelativeMediaPath('tracks/web_demo.wav'));
  assert.deepEqual(new Uint8Array(webRead), wavPayload);

  // Static audit of NativeFileStore.ts and AudioMemoryManager.ts
  const nativeStoreSrc = fs.readFileSync(path.join(ROOT, 'src/storage/NativeFileStore.ts'), 'utf8');
  const memMgrSrc = fs.readFileSync(path.join(ROOT, 'src/audio/AudioMemoryManager.ts'), 'utf8');
  const forbiddenAnyRe = /:\s*any\b|\bas\s+any\b|<any>|@ts-ignore|\/\/\s*TODO\b/;

  assert.equal(
    /\.readFile\s*\(/.test(nativeStoreSrc),
    false,
    'NativeFileStore.ts must contain ZERO .readFile( calls (no Base64 reads)'
  );
  assert.equal(forbiddenAnyRe.test(nativeStoreSrc), false, 'NativeFileStore.ts must have 0 any / @ts-ignore / TODO');
  assert.equal(forbiddenAnyRe.test(memMgrSrc), false, 'AudioMemoryManager.ts must have 0 any / @ts-ignore / TODO');

  // Layer 1 isolation: AudioMemoryManager.ts must have zero DOM/UI imports
  const memMgrCodeOnly = memMgrSrc.replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, '');
  assert.equal(
    /from\s+['"][^'"]*\/ui\//.test(memMgrCodeOnly),
    false,
    'AudioMemoryManager.ts (Layer 1) must NOT import UI modules'
  );
  assert.equal(
    /\b(document|window|HTMLCanvasElement)\b/.test(memMgrCodeOnly),
    false,
    'AudioMemoryManager.ts (Layer 1) must NOT reference DOM globals'
  );
}

function testMemoryPressureThresholds(): void {
  const budget = DEVICE_MEMORY_BUDGET_BYTES.iphone_400mb; // 400 MiB = 419,430,400 bytes
  const manager = new AudioMemoryManager({ deviceBudgetBytes: budget });

  assert.equal(manager.getSnapshot().pressureLevel, 'nominal');
  assert.equal(manager.getSnapshot().budgetBytes, budget);

  // 49% -> nominal
  manager.setWorkerTransientBytes(Math.floor(budget * 0.49));
  assert.equal(manager.getSnapshot().pressureLevel, 'nominal');

  // 50% -> conservative_50
  manager.setWorkerTransientBytes(Math.ceil(budget * 0.50));
  assert.equal(manager.getSnapshot().pressureLevel, 'conservative_50');

  // 64.9% -> conservative_50
  manager.setWorkerTransientBytes(Math.floor(budget * 0.649));
  assert.equal(manager.getSnapshot().pressureLevel, 'conservative_50');

  // 65% -> strict_65 (WebKit Strict Mode JIT drop)
  manager.setWorkerTransientBytes(Math.ceil(budget * 0.65));
  assert.equal(manager.getSnapshot().pressureLevel, 'strict_65');

  // 84.9% -> strict_65
  manager.setWorkerTransientBytes(Math.floor(budget * 0.849));
  assert.equal(manager.getSnapshot().pressureLevel, 'strict_65');

  // 85% -> critical_85 (imminent Jetsam Kill)
  manager.setWorkerTransientBytes(Math.ceil(budget * 0.85));
  assert.equal(manager.getSnapshot().pressureLevel, 'critical_85');

  // Switching to desktop 1000 MB profile drops pressure ratio back to nominal (< 50%)
  manager.setDeviceProfile('desktop_1000mb');
  assert.equal(manager.getSnapshot().pressureLevel, 'nominal');
  assert.equal(manager.getSnapshot().budgetBytes, DEVICE_MEMORY_BUDGET_BYTES.desktop_1000mb);

  // Switching to strict iPhone 350 MB profile immediately escalates to critical_85
  manager.setDeviceProfile('iphone_350mb');
  assert.equal(manager.getSnapshot().pressureLevel, 'critical_85');

  manager.dispose();
}

async function main(): Promise<void> {
  await testReleaseBeforeDecodeHeavyWavs();
  await testDecodeLockFifoSerializationAndErrorRecovery();
  testPinnedSliceBitExactnessAnd32MbCeiling();
  await testNativeFileStoreUuidRotationZeroBase64AndOrphans();
  testMemoryPressureThresholds();
  console.log('ALL_STEP20_02_STORAGE_MEMORY_INVARIANTS_PASSED');
}

main().catch((err: unknown) => {
  console.error('STEP20_02_STORAGE_MEMORY INVARIANT FAILED:', err);
  process.exit(1);
});
