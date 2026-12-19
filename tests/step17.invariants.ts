import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import {
  buildWavHeader,
} from '../src/audio/dsp/wavRecorderFormat';
import {
  MAX_PEAK_SCRATCH_BYTES,
  STREAM_CHUNK_BYTES,
  type CopyToChannelTarget,
} from '../src/audio/dsp/StreamingWavDecoder';
import { LiveSetRecorder } from '../src/audio/LiveSetRecorder';
import { getRegisteredNativeSkinStore } from '../src/ui/skins/JogSkinManager';
import { NativeCrateBridge } from '../src/platform/NativeCrateBridge';
import {
  createNativeRecorderSinkFactory,
  createNativeSkinStoreAdapter,
} from '../src/platform/NativeStorageAdapters';
import { SessionPersistenceBridge } from '../src/platform/SessionPersistenceBridge';
import { NativeBridgeBootstrap } from '../src/platform/NativeBridgeBootstrap';
import type {
  CapacitorRuntimeLike,
  NativeAudioSessionPluginLike,
  NativeHapticsPluginLike,
  NativeLocalCratePluginLike,
  NativeStoragePluginLike,
} from '../src/platform/capacitorRuntime';

function readText(relPath: string): string {
  return fs.readFileSync(path.resolve(process.cwd(), relPath), 'utf8');
}

function stripComments(src: string): string {
  return src
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|[^:])\/\/.*$/gm, '$1');
}

function listFilesRecursive(dir: string, exts: string[]): string[] {
  const out: string[] = [];
  const full = path.resolve(process.cwd(), dir);
  if (!fs.existsSync(full)) return out;
  for (const entry of fs.readdirSync(full, { withFileTypes: true })) {
    const abs = path.join(full, entry.name);
    if (entry.isDirectory()) {
      out.push(...listFilesRecursive(path.relative(process.cwd(), abs), exts));
    } else if (exts.some((e) => entry.name.endsWith(e))) {
      out.push(path.relative(process.cwd(), abs));
    }
  }
  return out;
}

function makeMockAudioBuffer(channels: number, length: number, sampleRate: number): CopyToChannelTarget & {
  channels: Float32Array[];
  copyCalls: number;
} {
  const chs = Array.from({ length: channels }, () => new Float32Array(length));
  return {
    numberOfChannels: channels,
    length,
    sampleRate,
    duration: length / sampleRate,
    channels: chs,
    copyCalls: 0,
    copyToChannel(source: Float32Array, channelNumber: number, bufferOffset = 0) {
      this.copyCalls += 1;
      chs[channelNumber].set(source, bufferOffset);
    },
  };
}

function makeTestWavBytes(frames: number, sampleRate = 48000): Uint8Array {
  const dataBytes = frames * 4; // 16-bit stereo
  const out = new Uint8Array(44 + dataBytes);
  buildWavHeader(out.subarray(0, 44), sampleRate, 16, dataBytes);
  const view = new DataView(out.buffer);
  for (let i = 0; i < frames; i++) {
    const sample = Math.round(Math.sin((2 * Math.PI * 440 * i) / sampleRate) * 16000);
    view.setInt16(44 + i * 4, sample, true);
    view.setInt16(44 + i * 4 + 2, sample, true);
  }
  return out;
}

function runStaticSwiftAndProjectChecks(): void {
  const pbxproj = readText('ios/App/App.xcodeproj/project.pbxproj');
  for (const file of [
    'ArtssLocalCrateSchemeHandler.swift',
    'LocalCratePlugin.swift',
    'ArtssNativeStoragePlugin.swift',
  ]) {
    const count = pbxproj.split(file).length - 1;
    assert.ok(
      count >= 4,
      `${file} must appear in PBXBuildFile, PBXFileReference, PBXGroup, and PBXSourcesBuildPhase (found ${count})`
    );
  }

  // Strictly NO macOS-only .withSecurityScope anywhere in ios/
  for (const rel of listFilesRecursive('ios', ['.swift'])) {
    const code = stripComments(readText(rel));
    assert.ok(!code.includes('.withSecurityScope'), `Forbidden .withSecurityScope in ${rel}`);
  }

  const schemeHandler = stripComments(readText('ios/App/App/ArtssLocalCrateSchemeHandler.swift'));
  assert.ok(schemeHandler.includes('NSFileCoordinator'), 'SchemeHandler must use NSFileCoordinator');
  assert.ok(schemeHandler.includes('DispatchQueue.main'), 'SchemeHandler must serialize task callbacks on DispatchQueue.main');
  assert.ok(schemeHandler.includes('stop urlSchemeTask:'), 'SchemeHandler must track stop(_ urlSchemeTask:)');
  assert.ok(schemeHandler.includes('4 * 1024 * 1024'), 'SchemeHandler chunk cap must be 4 MB');
  assert.ok(schemeHandler.includes('Access-Control-Allow-Origin'), 'SchemeHandler must emit CORS headers');
  assert.ok(!/base64/i.test(schemeHandler), 'SchemeHandler must have ZERO base64');

  const cratePlugin = stripComments(readText('ios/App/App/LocalCratePlugin.swift'));
  assert.ok(cratePlugin.includes('.minimalBookmark'), 'LocalCratePlugin must persist .minimalBookmark');
  assert.ok(cratePlugin.includes('startAccessingSecurityScopedResource()'), 'LocalCratePlugin must call startAccessingSecurityScopedResource()');
  assert.ok(cratePlugin.includes('NSFileCoordinator'), 'LocalCratePlugin must scan via NSFileCoordinator');
  assert.ok(!/base64/i.test(cratePlugin), 'LocalCratePlugin must have ZERO base64');

  const storagePlugin = stripComments(readText('ios/App/App/ArtssNativeStoragePlugin.swift'));
  assert.ok(storagePlugin.includes('Documents/Recordings/'), 'Storage plugin must persist Recordings');
  assert.ok(storagePlugin.includes('Skins'), 'Storage plugin must persist Skins');
  assert.ok(storagePlugin.includes('session.json'), 'Storage plugin must persist session.json');
  assert.ok(storagePlugin.includes('.atomic'), 'Storage plugin must use atomic writes');
  assert.ok(storagePlugin.includes('checkpointIntervalChunks = 8'), 'Storage plugin must checkpoint every 8 chunks');

  const mainVc = stripComments(readText('ios/App/App/MainViewController.swift'));
  assert.ok(mainVc.includes('ArtssWebNavigationProxy'), 'MainViewController must install ArtssWebNavigationProxy');
  assert.ok(mainVc.includes('webViewWebContentProcessDidTerminate'), 'MainViewController must handle WebContent termination');
  assert.ok(mainVc.includes('capacitor://localhost/'), 'Recovery must explicitly load capacitor://localhost/');
  assert.ok(!/\.reload\s*\(/.test(mainVc), 'Recovery must NOT call webView.reload()');
  assert.ok(mainVc.includes('maxRecoveriesPerWindow = 3'), 'Must guard crash recovery loop (max 3)');
  assert.ok(mainVc.includes('setURLSchemeHandler'), 'Must register artss-crate:// handler before WKWebView creation');
  assert.ok(mainVc.includes('LocalCratePlugin()'), 'Must register LocalCratePlugin()');
  assert.ok(mainVc.includes('ArtssNativeStoragePlugin()'), 'Must register ArtssNativeStoragePlugin()');
}

async function runZeroBase64CrateTests(): Promise<void> {
  const crateSrc = stripComments(readText('src/platform/NativeCrateBridge.ts'));
  assert.ok(!/\b(atob|btoa|base64Encoded)\b/i.test(crateSrc), 'NativeCrateBridge must contain zero base64');

  const wavBytes = makeTestWavBytes(4800, 48000);
  const maxRequestedRanges: number[] = [];

  const mockCratePlugin: NativeLocalCratePluginLike = {
    pickCrateFolder: async () => ({
      cancelled: false,
      linked: true,
      folderName: 'a-Shell',
      tracks: [
        {
          id: 'trk01',
          name: 'Club_Test.wav',
          sizeBytes: wavBytes.byteLength,
          mimeType: 'audio/wav',
          mtimeMs: 1700000000000,
          streamUrl: 'artss-crate://track/trk01',
        },
      ],
    }),
    restoreCrateFolder: async () => ({
      linked: true,
      folderName: 'a-Shell',
      tracks: [
        {
          id: 'trk01',
          name: 'Club_Test.wav',
          sizeBytes: wavBytes.byteLength,
          mimeType: 'audio/wav',
          mtimeMs: 1700000000000,
          streamUrl: 'artss-crate://track/trk01',
        },
      ],
    }),
    listCrateTracks: async () => ({
      linked: true,
      folderName: 'a-Shell',
      tracks: [],
    }),
  };

  const bridge = new NativeCrateBridge({ isNativeIos: true, plugin: mockCratePlugin });
  const picked = await bridge.pickCrateFolder();
  assert.equal(picked.cancelled, false);
  assert.equal(picked.tracks.length, 1);
  assert.equal(picked.tracks[0].streamUrl, 'artss-crate://track/trk01');

  // 1. Streaming via ReadableStream + status === 0 (Capacitor URLResponse semantics)
  const streamResult = await bridge.streamWavFromCrateUrl(
    picked.tracks[0].streamUrl,
    {
      createBuffer: (ch, len, sr) => makeMockAudioBuffer(ch, len, sr),
    },
    {
      totalBytes: wavBytes.byteLength,
      extractAnalysisMono: true,
      fetchImpl: (async () => {
        const rs = new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(wavBytes.slice(0, 1024));
            controller.enqueue(wavBytes.slice(1024));
            controller.close();
          },
        });
        return {
          ok: false,
          status: 0,
          headers: new Headers({ 'content-length': String(wavBytes.byteLength), 'content-type': 'audio/wav' }),
          body: rs,
        } as unknown as Response;
      }) as typeof fetch,
    }
  );
  assert.ok(streamResult !== null, 'Expected streamed WAV decode result');
  assert.equal(streamResult.header.frameCount, 4800);
  assert.ok(streamResult.stats.copyToChannelCalls >= 2);
  assert.ok(streamResult.stats.peakTotalScratchBytes <= MAX_PEAK_SCRATCH_BYTES);

  // 2. Fallback Range path (body == null) enforces <= 4 MB slices
  const rangeResult = await bridge.streamWavFromCrateUrl(
    picked.tracks[0].streamUrl,
    {
      createBuffer: (ch, len, sr) => makeMockAudioBuffer(ch, len, sr),
    },
    {
      totalBytes: wavBytes.byteLength,
      fetchImpl: (async (_url: RequestInfo | URL, init?: RequestInit) => {
        const hdrs = init?.headers as Record<string, string> | undefined;
        const range = hdrs?.Range;
        if (!range) {
          return {
            ok: true,
            status: 200,
            headers: new Headers({ 'content-length': String(wavBytes.byteLength) }),
            body: null,
          } as unknown as Response;
        }
        const m = /^bytes=(\d+)-(\d+)$/.exec(range);
        assert.ok(m, `Invalid range header: ${range}`);
        const s = Number(m[1]);
        const e = Number(m[2]);
        const sliceLen = e - s + 1;
        maxRequestedRanges.push(sliceLen);
        assert.ok(sliceLen <= STREAM_CHUNK_BYTES, 'Range chunk must stay <= 4 MB');
        const slice = wavBytes.slice(s, e + 1);
        return {
          ok: true,
          status: 206,
          headers: new Headers({ 'content-length': String(slice.byteLength) }),
          body: null,
          arrayBuffer: async () => slice.buffer.slice(slice.byteOffset, slice.byteOffset + slice.byteLength),
        } as unknown as Response;
      }) as typeof fetch,
    }
  );
  assert.ok(rangeResult !== null && rangeResult.header.frameCount === 4800);
  assert.ok(maxRequestedRanges.length >= 1);
  bridge.dispose();

  // Web fallback: zero-throw empty
  const webCrate = new NativeCrateBridge({ isNativeIos: false, plugin: null });
  const webRes = await webCrate.pickCrateFolder();
  assert.equal(webRes.cancelled, true);
  assert.equal(webCrate.getDiagnostics().crateFolderLinked, false);
  webCrate.dispose();
}

function createMockStoragePlugin(): {
  plugin: NativeStoragePluginLike;
  skins: Map<string, { b64: string; metaJson: string }>;
  recordings: {
    opened: number;
    chunks: number;
    checkpoints: number;
    finalized: number;
    aborted: number;
    totalBytes: number;
  };
  sessionStore: { json: string | null; saves: number };
} {
  const skins = new Map<string, { b64: string; metaJson: string }>();
  const recordings = { opened: 0, chunks: 0, checkpoints: 0, finalized: 0, aborted: 0, totalBytes: 0 };
  const sessionStore: { json: string | null; saves: number } = { json: null, saves: 0 };

  const plugin: NativeStoragePluginLike = {
    saveSkin: async ({ key, jpegBase64, metaJson }) => {
      skins.set(key, { b64: jpegBase64, metaJson });
      return { ok: true, key, byteLength: Buffer.from(jpegBase64, 'base64').byteLength };
    },
    loadSkin: async ({ key }) => {
      const hit = skins.get(key);
      if (!hit) return { found: false };
      return { found: true, key, jpegBase64: hit.b64, metaJson: hit.metaJson };
    },
    deleteSkin: async ({ key }) => {
      skins.delete(key);
      return { ok: true };
    },
    listSkins: async () => ({ keys: Array.from(skins.keys()) }),
    openRecording: async ({ filename }) => {
      recordings.opened += 1;
      recordings.totalBytes = 0;
      return { sessionId: 'rec-1', relativePath: `Documents/Recordings/${filename}` };
    },
    appendRecordingChunk: async ({ pcmBase64 }) => {
      recordings.chunks += 1;
      const chunkLen = Buffer.from(pcmBase64, 'base64').byteLength;
      recordings.totalBytes += chunkLen;
      const checkpointed = recordings.chunks % 8 === 0;
      if (checkpointed) recordings.checkpoints += 1;
      return { ok: true, dataBytes: recordings.totalBytes, checkpointed };
    },
    finalizeRecording: async ({ dataBytes }) => {
      recordings.finalized += 1;
      return { ok: true, relativePath: 'Documents/Recordings/test.wav', bytesWritten: dataBytes + 44, dataBytes };
    },
    abortRecording: async () => {
      recordings.aborted += 1;
      return { ok: true };
    },
    saveSession: async ({ json }) => {
      sessionStore.json = json;
      sessionStore.saves += 1;
      return { ok: true, bytes: Buffer.byteLength(json, 'utf8') };
    },
    loadSession: async () => {
      if (!sessionStore.json) return { found: false };
      return { found: true, json: sessionStore.json };
    },
  };

  return { plugin, skins, recordings, sessionStore };
}

async function runStorageAndBootstrapRoutingTests(): Promise<void> {
  const mock = createMockStoragePlugin();

  // 1. Skin adapter round-trip
  const skinAdapter = createNativeSkinStoreAdapter(mock.plugin);
  const jpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4, 0xff, 0xd9]);
  await skinAdapter.saveSkin('deck_a_skin', jpeg.buffer, {
    id: 'deck_a_skin',
    sourceType: 'custom_image',
    presetId: null,
    byteLength: jpeg.byteLength,
    resolution: 512,
    accentRgb: { r: 24, g: 224, b: 192 },
    updatedAt: 1700000000000,
  });
  const loadedSkin = await skinAdapter.loadSkin('deck_a_skin');
  assert.ok(loadedSkin !== null && loadedSkin.jpegBuffer instanceof ArrayBuffer);
  assert.equal(loadedSkin.jpegBuffer.byteLength, jpeg.byteLength);
  assert.deepEqual(await skinAdapter.listSkinIds(), ['deck_a_skin']);
  await skinAdapter.deleteSkin('deck_a_skin');
  assert.equal(await skinAdapter.loadSkin('deck_a_skin'), null);

  // 2. Recorder sink factory: open -> 9 chunks (triggers 1 checkpoint) -> finalize + abort
  const factory = createNativeRecorderSinkFactory(mock.plugin);
  const sink = factory();
  assert.equal(sink.backend, 'native');
  await sink.open({ sampleRate: 48000, bitDepth: 16, fileName: 'set.wav' });
  const pcm = new Uint8Array(1024);
  for (let i = 0; i < 9; i++) {
    await sink.writeChunk(pcm, 256);
  }
  const fin = await sink.finalize(9 * 1024, null);
  assert.equal(fin.backend, 'native');
  assert.equal(fin.totalBytes, 9 * 1024 + 44);
  assert.equal(mock.recordings.opened, 1);
  assert.equal(mock.recordings.chunks, 9);
  assert.equal(mock.recordings.checkpoints, 1);
  assert.equal(mock.recordings.finalized, 1);

  const abortedSink = factory();
  await abortedSink.open({ sampleRate: 48000, bitDepth: 24, fileName: 'abort.wav' });
  await abortedSink.abort();
  assert.equal(mock.recordings.aborted, 1);

  // 3. Bootstrap wires skin store & recorder sink strictly on native iOS, cleans up on dispose
  const recorder = new LiveSetRecorder({ disableWebWorker: true });
  const hapticsPlugin: NativeHapticsPluginLike = {
    prepare: async () => {},
    impact: async () => {},
    isSupported: async () => ({ supported: true }),
  };
  const audioPlugin: NativeAudioSessionPluginLike = {
    parkAmbient: async () => ({ state: 'ambient_parked', active: false }),
    beginPlayback: async () => ({ state: 'playback_active', active: true }),
    pausePlayback: async () => ({ state: 'playback_warm', active: false }),
    getStatus: async () => ({ state: 'ambient_parked', active: false }),
  };
  const cratePlugin: NativeLocalCratePluginLike = {
    pickCrateFolder: async () => ({ cancelled: true, linked: false, folderName: '', tracks: [] }),
    restoreCrateFolder: async () => ({ linked: false, folderName: '', tracks: [] }),
    listCrateTracks: async () => ({ linked: false, folderName: '', tracks: [] }),
  };
  const mockCap: CapacitorRuntimeLike = {
    isNativePlatform: () => true,
    getPlatform: () => 'ios',
    Plugins: {
      ArtssHaptics: hapticsPlugin,
      ArtssAudioSession: audioPlugin,
      ArtssLocalCrate: cratePlugin,
      ArtssNativeStorage: mock.plugin,
    },
  };

  const iosBoot = new NativeBridgeBootstrap({
    capacitor: mockCap,
    mediaSession: null,
    navigatorAudioSession: null,
    bindSessionLifecycleEvents: false,
    registerNativeRecorderSinkFactory: (f) => recorder.registerNativeSinkFactory(f),
  });
  assert.equal(getRegisteredNativeSkinStore()?.backendName, 'native');
  assert.equal(recorder.getDiagnostics().backend, 'native');
  assert.equal(iosBoot.getDiagnostics().nativeSkinStoreActive, true);
  assert.equal(iosBoot.getDiagnostics().nativeRecorderSinkActive, true);

  iosBoot.dispose();
  assert.equal(getRegisteredNativeSkinStore(), null);
  assert.equal(recorder.getDiagnostics().backend, 'opfs');
  recorder.dispose();

  // Web mode stays on indexeddb / opfs
  const webRec = new LiveSetRecorder({ disableWebWorker: true });
  const webBoot = new NativeBridgeBootstrap({
    capacitor: null,
    mediaSession: null,
    navigatorAudioSession: null,
    bindSessionLifecycleEvents: false,
    webSessionStorage: null,
    registerNativeRecorderSinkFactory: (f) => webRec.registerNativeSinkFactory(f),
  });
  assert.equal(getRegisteredNativeSkinStore(), null);
  assert.equal(webRec.getDiagnostics().backend, 'opfs');
  assert.equal(webBoot.getDiagnostics().nativeSkinStoreActive, false);
  assert.equal(webBoot.getDiagnostics().nativeRecorderSinkActive, false);
  webBoot.dispose();
  webRec.dispose();
}

async function runSessionPersistenceTests(): Promise<void> {
  const mock = createMockStoragePlugin();
  const s1 = new SessionPersistenceBridge({
    isNativeIos: true,
    plugin: mock.plugin,
    debounceMs: 500,
    bindLifecycleEvents: false,
  });

  const snapshot = {
    automixMode: 'HARMONIC_FLOW' as const,
    jogFeel: 'HEAVY' as const,
    keyLockMode: 'AUTO' as const,
    hapticsEnabled: false,
    deckSkins: {
      A: { sourceType: 'preset' as const, presetId: 'OBSIDIAN_VINYL' as const },
      B: { sourceType: 'minimal_ring' as const, presetId: 'CARBON_MATTE' as const },
    },
    crateFolderActive: true,
    queueTrackIds: ['t1', 't2', 't3'],
    activeDeck: 'B' as const,
    activeTrackId: 'Midnight Pulse.wav',
    activeTrackPosSec: 42.5,
  };

  s1.scheduleSave(snapshot);
  const flushed = await s1.flushNow();
  assert.equal(flushed, true);
  assert.equal(mock.sessionStore.saves, 1);

  // 60 unchanged ticks -> 0 extra saves
  for (let i = 0; i < 60; i++) {
    s1.scheduleSave(snapshot);
  }
  const flushedAgain = await s1.flushNow();
  assert.equal(flushedAgain, false);
  assert.equal(mock.sessionStore.saves, 1);
  s1.dispose();

  // Simulated cold restart after webViewWebContentProcessDidTerminate
  const s2 = new SessionPersistenceBridge({
    isNativeIos: true,
    plugin: mock.plugin,
    bindLifecycleEvents: false,
  });
  const restored = await s2.hydrate();
  assert.ok(restored !== null);
  assert.equal(restored.automixMode, 'HARMONIC_FLOW');
  assert.equal(restored.jogFeel, 'HEAVY');
  assert.equal(restored.keyLockMode, 'AUTO');
  assert.equal(restored.hapticsEnabled, false);
  assert.equal(restored.deckSkins.A.presetId, 'OBSIDIAN_VINYL');
  assert.equal(restored.deckSkins.B.sourceType, 'minimal_ring');
  assert.equal(restored.crateFolderActive, true);
  assert.deepEqual(restored.queueTrackIds, ['t1', 't2', 't3']);
  assert.equal(restored.activeDeck, 'B');
  assert.equal(restored.activeTrackId, 'Midnight Pulse.wav');
  assert.equal(restored.activeTrackPosSec, 42.5);
  s2.dispose();
}

function runStaticHygieneAudit(): void {
  const pkg = JSON.parse(readText('package.json')) as {
    dependencies?: Record<string, string>;
    devDependencies?: Record<string, string>;
  };
  const allDeps = { ...pkg.dependencies, ...pkg.devDependencies };
  assert.ok(!('@capacitor/preferences' in allDeps), 'Must NOT add @capacitor/preferences');
  assert.ok(!('@capacitor/filesystem' in allDeps), 'Must NOT add @capacitor/filesystem');

  const strictDirs = [
    'src/audio',
    'src/core',
    'src/workers',
    'src/platform',
    'src/ui/platform',
    'src/ui/jog',
    'src/ui/skins',
  ];
  const privateWebKitRe = /\b(_setEnabled|_updateVisibleContentRects|_registerURLSchemeAsSecure)\b/;
  const anyTypeRe = /:\s*any\b|\bas\s+any\b|<any>/;
  const todoRe = /\/\/\s*TODO\b/;

  for (const dir of strictDirs) {
    for (const rel of listFilesRecursive(dir, ['.ts'])) {
      const raw = readText(rel);
      const code = stripComments(raw);
      assert.ok(!privateWebKitRe.test(raw), `Forbidden private WebKit API in ${rel}`);
      assert.ok(!anyTypeRe.test(code), `Forbidden 'any' type in ${rel}`);
      assert.ok(!todoRe.test(raw), `Forbidden '// TODO' in ${rel}`);
      if (dir === 'src/audio') {
        assert.ok(
          !/\.(gain|frequency|Q|playbackRate|detune)\.value\s*=/.test(code),
          `Direct AudioParam .value = in ${rel}`
        );
        assert.ok(
          !/from\s+['"].*(\/ui\/|\/platform\/|@capacitor)/.test(code),
          `Layer 1 isolation violated in ${rel}`
        );
      }
    }
  }

  const rafOwners: string[] = [];
  for (const rel of listFilesRecursive('src', ['.ts'])) {
    const code = stripComments(readText(rel));
    if (/\brequestAnimationFrame\s*\(/.test(code)) {
      rafOwners.push(rel.replace(/\\/g, '/'));
    }
  }
  assert.deepEqual(rafOwners, ['src/ui/RenderScheduler.ts']);
}

async function main(): Promise<void> {
  runStaticSwiftAndProjectChecks();
  await runZeroBase64CrateTests();
  await runStorageAndBootstrapRoutingTests();
  await runSessionPersistenceTests();
  runStaticHygieneAudit();
  console.log('ALL_STEP17_INVARIANTS_PASSED');
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
