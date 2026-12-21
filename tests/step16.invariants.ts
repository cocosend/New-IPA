import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import {
  NativeAudioSessionBridge,
  type NavigatorAudioSessionLike,
} from '../src/platform/NativeAudioSessionBridge';
import {
  MEDIA_ARTWORK_MAX_BYTES,
  MEDIA_ARTWORK_MAX_PX,
  MediaSessionBridge,
  prepareMediaSessionArtwork,
  type ArtworkEncoderCanvasLike,
  type MediaSessionLike,
} from '../src/platform/MediaSessionBridge';
import { NativeBridgeBootstrap } from '../src/platform/NativeBridgeBootstrap';
import type {
  CapacitorPluginListenerHandle,
  CapacitorRuntimeLike,
  NativeAudioSessionPluginLike,
  NativeHapticsPluginLike,
} from '../src/platform/capacitorRuntime';
import { HapticsService } from '../src/ui/platform/HapticsService';

function readText(relPath: string): string {
  return fs.readFileSync(path.resolve(process.cwd(), relPath), 'utf8');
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

function stripComments(src: string): string {
  return src
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|[^:])\/\/.*$/gm, '$1');
}

function waitMs(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function runStaticIosProjectChecks(): Promise<void> {
  // 1. capacitor.config.json
  const capConfig = JSON.parse(readText('capacitor.config.json')) as {
    server?: { hostname?: string; iosScheme?: string };
    ios?: { webContentsDebuggingEnabled?: boolean; backgroundColor?: string };
  };
  assert.equal(capConfig.server?.hostname, 'localhost', 'server.hostname must be localhost');
  assert.notEqual(capConfig.server?.iosScheme, 'http', 'iosScheme must not be overridden to http');
  assert.notEqual(capConfig.server?.iosScheme, 'https', 'iosScheme must not be overridden to https');
  assert.equal(
    capConfig.ios?.webContentsDebuggingEnabled,
    false,
    'ios.webContentsDebuggingEnabled must be false'
  );
  const bgHex = capConfig.ios?.backgroundColor?.toLowerCase();
  assert.ok(
    bgHex === '#0a0a0c' || bgHex === '#0b0d10',
    `ios.backgroundColor must be obsidian dark (#0A0A0C or #0b0d10), got ${String(bgHex)}`
  );

  // 2. SceneDelegate.swift
  const sceneDelegate = stripComments(readText('ios/App/App/SceneDelegate.swift'));
  assert.ok(sceneDelegate.includes('MainViewController()'), 'SceneDelegate must instantiate MainViewController()');
  assert.ok(sceneDelegate.includes('SceneDelegateProxy.shared.scene('), 'SceneDelegate must forward events via SceneDelegateProxy.shared.scene(...)');
  assert.ok(!sceneDelegate.includes('SceneDelegateProxy.shared.handle('), 'SceneDelegate must NOT call nonexistent SceneDelegateProxy.shared.handle(...)');

  // 3. MainViewController.swift
  const mainVc = readText('ios/App/App/MainViewController.swift');
  assert.ok(
    mainVc.includes('registerPluginInstance(ArtssAudioSessionPlugin())'),
    'MainViewController must register ArtssAudioSessionPlugin()'
  );
  assert.ok(
    mainVc.includes('registerPluginInstance(ArtssHapticsPlugin())'),
    'MainViewController must register ArtssHapticsPlugin()'
  );
  assert.ok(mainVc.includes('isOpaque = true'), 'MainViewController must enforce opaque WKWebView');

  // 4. AppDelegate.swift & App.swift (single @main, safe orientation handler)
  const appDelegate = stripComments(readText('ios/App/App/AppDelegate.swift'));
  const appSwift = stripComments(readText('ios/App/App/App.swift'));
  assert.ok(appDelegate.includes('@main'), 'AppDelegate must hold @main');
  assert.ok(appDelegate.includes('SceneDelegate.self'), 'AppDelegate must bind SceneDelegate.self');
  assert.ok(!appDelegate.includes('supportedInterfaceOrientationsFor:'), 'AppDelegate must NOT call nonexistent ApplicationDelegateProxy.application(_:supportedInterfaceOrientationsFor:)');
  assert.ok(!appSwift.includes('@main'), 'App.swift must NOT declare duplicate @main');

  // 5. Info.plist
  const infoPlist = readText('ios/App/App/Info.plist');
  assert.ok(infoPlist.includes('UIApplicationSceneManifest'), 'Info.plist must include UIApplicationSceneManifest');
  assert.ok(infoPlist.includes('Default Configuration'), 'Info.plist must define Default Configuration');
  assert.ok(
    infoPlist.includes('$(PRODUCT_MODULE_NAME).SceneDelegate'),
    'Info.plist must reference $(PRODUCT_MODULE_NAME).SceneDelegate'
  );
  assert.ok(
    infoPlist.includes('UIBackgroundModes') && infoPlist.includes('<string>audio</string>'),
    'Info.plist must enable audio background mode'
  );
  assert.ok(!infoPlist.includes('UISceneStoryboardFile'), 'Info.plist must NOT specify UISceneStoryboardFile');

  // 6. CapApp-SPM/Package.swift (pure SPM, iOS >= 15, zero CocoaPods)
  const pkgSwift = readText('ios/App/CapApp-SPM/Package.swift');
  assert.ok(pkgSwift.includes('.iOS(.v16)') || pkgSwift.includes('.iOS(.v15)'), 'Package.swift must target iOS >= 15');
  assert.ok(!/cocoapods|podfile/i.test(pkgSwift), 'Package.swift must have zero CocoaPods');

  // 7. ArtssAudioSessionPlugin.swift
  const audioPlugin = stripComments(readText('ios/App/App/ArtssAudioSessionPlugin.swift'));
  assert.ok(audioPlugin.includes('DispatchQueue('), 'ArtssAudioSessionPlugin must use serial DispatchQueue');
  const parkMatch = audioPlugin.match(/func\s+parkAmbientInternal[\s\S]*?\n\s*\}/);
  assert.ok(parkMatch, 'ArtssAudioSessionPlugin must define parkAmbientInternal');
  assert.ok(
    !parkMatch[0].includes('setActive(true'),
    'parkAmbientInternal must NOT call setActive(true)'
  );
  assert.ok(audioPlugin.includes('notifyOthersOnDeactivation'), 'Must deactivate with notifyOthersOnDeactivation');
  assert.ok(audioPlugin.includes('interruptionNotification'), 'Must observe interruptionNotification');
  assert.ok(audioPlugin.includes('routeChangeNotification'), 'Must observe routeChangeNotification');
  assert.ok(
    audioPlugin.includes('mediaServicesWereResetNotification'),
    'Must observe mediaServicesWereResetNotification'
  );

  // 8. ArtssHapticsPlugin.swift
  const hapticsPlugin = readText('ios/App/App/ArtssHapticsPlugin.swift');
  assert.ok(hapticsPlugin.includes('#available(iOS 17.5, *)'), 'ArtssHapticsPlugin must guard iOS 17.5+ API');
  assert.ok(
    hapticsPlugin.includes('UIImpactFeedbackGenerator(style:'),
    'ArtssHapticsPlugin must use UIImpactFeedbackGenerator(style:...)'
  );

  // 9. project.pbxproj registration & pure SPM (no dead COCOAPODS flag)
  const pbxproj = readText('ios/App/App.xcodeproj/project.pbxproj');
  assert.ok(!/COCOAPODS/i.test(pbxproj), 'project.pbxproj must NOT contain dead COCOAPODS flags');
  for (const file of ['MainViewController.swift', 'ArtssAudioSessionPlugin.swift', 'ArtssHapticsPlugin.swift']) {
    const occurrences = pbxproj.split(file).length - 1;
    assert.ok(
      occurrences >= 4,
      `${file} must appear in PBXBuildFile, PBXFileReference, PBXGroup, and PBXSourcesBuildPhase (found ${occurrences})`
    );
  }

  // 10. All Capacitor plugin notifyListeners(...) calls across ios/ must include data: label
  for (const swiftRel of listFilesRecursive('ios/App/App', ['.swift'])) {
    const swiftCode = stripComments(readText(swiftRel));
    const calls = swiftCode.match(/notifyListeners\s*\([^)]*\)/g) ?? [];
    for (const call of calls) {
      assert.ok(
        /notifyListeners\s*\(\s*[^,]+,\s*data\s*:/.test(call),
        `Capacitor notifyListeners call in ${swiftRel} must pass required data: label: ${call}`
      );
    }
  }
}

async function runAudioSessionBridgeTests(): Promise<void> {
  const listeners = new Map<string, (payload: Record<string, unknown>) => void>();
  let removedCount = 0;
  let beginCalls = 0;
  const pauseCalls: boolean[] = [];
  const callOrder: string[] = [];

  const mockPlugin: NativeAudioSessionPluginLike = {
    parkAmbient: async () => ({ state: 'ambient_parked', active: false, token: 1 }),
    beginPlayback: async () => {
      beginCalls++;
      callOrder.push('native:beginPlayback');
      await waitMs(5);
      return { state: 'playback_active', active: true, token: 2 };
    },
    pausePlayback: async (opts) => {
      pauseCalls.push(opts.inBackground);
      return { state: opts.inBackground ? 'background_release_pending' : 'playback_warm', active: false };
    },
    getStatus: async () => ({ state: 'ambient_parked', active: false }),
    addListener: (eventName, cb): CapacitorPluginListenerHandle => {
      listeners.set(eventName, cb as (payload: Record<string, unknown>) => void);
      return {
        remove: () => {
          removedCount++;
        },
      };
    },
  };

  let navType: NavigatorAudioSessionLike['type'] = 'auto';
  const mockNavSession: NavigatorAudioSessionLike = {
    get type() {
      return navType;
    },
    set type(val) {
      navType = val;
      callOrder.push(`nav:${val}`);
    },
  };

  const pauseReasons: string[] = [];
  let resumeSuggested = 0;
  let resetCount = 0;

  const bridge = new NativeAudioSessionBridge({
    isNativeIos: true,
    plugin: mockPlugin,
    navigatorAudioSession: mockNavSession,
    prepTimeoutMs: 450,
    backgroundReleaseMs: 25,
    callbacks: {
      onPauseRequired: (r) => pauseReasons.push(r),
      onResumeSuggested: () => {
        resumeSuggested++;
      },
      onMediaServicesReset: () => {
        resetCount++;
      },
    },
  });

  // Constructor parks navigator.audioSession at ambient
  assert.equal(navType, 'ambient');
  assert.equal(bridge.state, 'ambient_parked');

  // beginIosAudioPlaybackPrep runs native.beginPlayback BEFORE setting nav.type = 'playback'
  callOrder.length = 0;
  const ok = await bridge.beginIosAudioPlaybackPrep();
  assert.equal(ok, true);
  assert.deepEqual(callOrder, ['native:beginPlayback', 'nav:playback']);
  assert.equal(bridge.state, 'playback_active');
  assert.equal(beginCalls, 1);

  // Repeated syncSessionState with identical values -> 0 extra IPC
  const ipcBefore = bridge.getDiagnostics().nativeIpcCount;
  for (let i = 0; i < 10; i++) {
    bridge.syncSessionState({ playing: true, inBackground: false });
  }
  assert.equal(bridge.getDiagnostics().nativeIpcCount, ipcBefore);

  // Background pause schedules delayed release -> cancelled if playback resumes before expiry
  bridge.syncSessionState({ playing: false, inBackground: true });
  assert.equal(bridge.state, 'background_release_pending');
  assert.equal(pauseCalls[pauseCalls.length - 1], true);
  await bridge.beginIosAudioPlaybackPrep();
  assert.equal(bridge.state, 'playback_active');
  await waitMs(40);
  assert.equal(bridge.state, 'playback_active', 'Cancelled background release must not park session');

  // Background pause without resume releases to ambient after timeout
  bridge.syncSessionState({ playing: false, inBackground: true });
  await waitMs(45);
  assert.equal(bridge.state, 'ambient_parked');
  assert.equal(navType, 'ambient');

  // Interruption & routeChange & mediaServicesReset
  listeners.get('interruption')?.({ type: 'began' });
  assert.equal(bridge.state, 'interrupted');
  assert.deepEqual(pauseReasons, ['interruption']);

  listeners.get('interruption')?.({ type: 'ended', shouldResume: true });
  assert.equal(bridge.state, 'playback_warm');
  assert.equal(resumeSuggested, 1);

  listeners.get('routeChange')?.({ reason: 'oldDeviceUnavailable', shouldPause: true });
  assert.deepEqual(pauseReasons, ['interruption', 'route_unavailable']);

  listeners.get('mediaServicesReset')?.({});
  assert.equal(resetCount, 1);
  assert.equal(bridge.state, 'ambient_parked');

  bridge.dispose();
  assert.equal(removedCount, 3, 'All 3 native listeners must be removed on dispose');

  // Web zero-throw fallback
  const webBridge = new NativeAudioSessionBridge({
    isNativeIos: false,
    plugin: null,
    navigatorAudioSession: null,
  });
  const webOk = await webBridge.beginIosAudioPlaybackPrep();
  assert.equal(webOk, true);
  webBridge.syncSessionState({ playing: false, inBackground: false });
  assert.equal(webBridge.getDiagnostics().nativeIpcCount, 0);
  webBridge.dispose();
}

async function runMediaSessionBridgeTests(): Promise<void> {
  // 1. prepareMediaSessionArtwork sizing, format, budget, canvas flush
  let lastCanvas: ArtworkEncoderCanvasLike | null = null;
  let requestedMime = '';
  const smallJpeg = `data:image/jpeg;base64,${Buffer.alloc(2048, 7).toString('base64')}`;

  const art = await prepareMediaSessionArtwork('https://example.test/cover.png', {
    loadImage: async () => ({ width: 1200, height: 800 }),
    createCanvas: (sizePx) => {
      const c: ArtworkEncoderCanvasLike = {
        width: sizePx,
        height: sizePx,
        getContext: () => ({
          drawImage: () => {},
          clearRect: () => {},
        }),
        toDataURL: (type) => {
          requestedMime = type;
          return smallJpeg;
        },
      };
      lastCanvas = c;
      return c;
    },
  });

  assert.ok(art !== null, 'Expected valid JPEG artwork');
  assert.equal(requestedMime, 'image/jpeg', 'Must encode strictly as image/jpeg');
  assert.equal(art.mimeType, 'image/jpeg');
  assert.ok(art.sizePx <= MEDIA_ARTWORK_MAX_PX, 'Artwork must be <= 192 px');
  assert.ok(art.byteLength <= MEDIA_ARTWORK_MAX_BYTES, 'Artwork must be <= 48 KB');
  assert.equal(lastCanvas?.width, 0, 'Temp canvas width must be flushed to 0');
  assert.equal(lastCanvas?.height, 0, 'Temp canvas height must be flushed to 0');

  // 2. Oversized even at lowest JPEG quality -> returns null and still flushes canvas
  let oversizedCanvas: ArtworkEncoderCanvasLike | null = null;
  const hugeJpeg = `data:image/jpeg;base64,${Buffer.alloc(MEDIA_ARTWORK_MAX_BYTES + 4096, 9).toString('base64')}`;
  const skippedArt = await prepareMediaSessionArtwork('https://example.test/huge.png', {
    loadImage: async () => ({ width: 600, height: 600 }),
    createCanvas: (sizePx) => {
      const c: ArtworkEncoderCanvasLike = {
        width: sizePx,
        height: sizePx,
        getContext: () => ({
          drawImage: () => {},
          clearRect: () => {},
        }),
        toDataURL: () => hugeJpeg,
      };
      oversizedCanvas = c;
      return c;
    },
  });
  assert.equal(skippedArt, null, 'Oversized artwork must be skipped cleanly');
  assert.equal(oversizedCanvas?.width, 0);
  assert.equal(oversizedCanvas?.height, 0);

  // 3. Change-only metadata / playbackState updates
  const boundHandlers = new Map<string, (() => void) | null>();
  const mockMs: MediaSessionLike = {
    metadata: null,
    playbackState: 'none',
    setActionHandler: (action, handler) => {
      boundHandlers.set(action, handler);
    },
  };
  const msBridge = new MediaSessionBridge(
    { onPlay: () => {}, onPause: () => {} },
    {
      mediaSession: mockMs,
      encoderDeps: {
        createMetadata: (init) => init,
        loadImage: async () => ({ width: 512, height: 512 }),
        createCanvas: (sizePx) => ({
          width: sizePx,
          height: sizePx,
          getContext: () => ({ drawImage: () => {}, clearRect: () => {} }),
          toDataURL: () => smallJpeg,
        }),
      },
    }
  );

  msBridge.syncState({ trackId: 't1', title: 'One', artist: 'Artss', artworkUrl: null }, true);
  const countAfterFirst = msBridge.updateCount;
  assert.equal(mockMs.playbackState, 'playing');
  for (let i = 0; i < 15; i++) {
    msBridge.syncState({ trackId: 't1', title: 'One', artist: 'Artss', artworkUrl: null }, true);
  }
  assert.equal(msBridge.updateCount, countAfterFirst, 'Unchanged track/playState must emit 0 updates');

  msBridge.syncState({ trackId: 't1', title: 'One', artist: 'Artss', artworkUrl: null }, false);
  assert.equal(mockMs.playbackState, 'paused');
  assert.equal(msBridge.updateCount, countAfterFirst + 1);

  msBridge.dispose();
  assert.equal(boundHandlers.get('play'), null);
  assert.equal(boundHandlers.get('pause'), null);
}

async function runBootstrapTests(): Promise<void> {
  // Web mode: zero-throw noop
  const webBoot = new NativeBridgeBootstrap({ capacitor: null, mediaSession: null, navigatorAudioSession: null });
  assert.equal(webBoot.isNativePlatform, false);
  assert.equal(webBoot.platform, 'web');
  assert.equal(webBoot.getDiagnostics().nativeIpcCount, 0);
  webBoot.dispose();

  // Native iOS mode: registers ArtssHaptics into HapticsService and cleans up on dispose
  const hapticsImpacts: string[] = [];
  const hapticsPlugin: NativeHapticsPluginLike = {
    prepare: async () => {},
    impact: async (opts) => {
      hapticsImpacts.push(opts.style);
    },
    isSupported: async () => ({ supported: true }),
  };
  const audioPlugin: NativeAudioSessionPluginLike = {
    parkAmbient: async () => ({ state: 'ambient_parked', active: false }),
    beginPlayback: async () => ({ state: 'playback_active', active: true }),
    pausePlayback: async () => ({ state: 'playback_warm', active: false }),
    getStatus: async () => ({ state: 'ambient_parked', active: false }),
  };
  const mockCap: CapacitorRuntimeLike = {
    isNativePlatform: () => true,
    getPlatform: () => 'ios',
    Plugins: {
      ArtssHaptics: hapticsPlugin,
      ArtssAudioSession: audioPlugin,
    },
  };

  const iosBoot = new NativeBridgeBootstrap({
    capacitor: mockCap,
    mediaSession: null,
    navigatorAudioSession: null,
  });
  await waitMs(5);
  assert.equal(iosBoot.isNativePlatform, true);
  assert.equal(iosBoot.isNativeIos, true);
  const hapticsSvc = new HapticsService({ isDocumentHidden: () => false });
  assert.equal(hapticsSvc.getDiagnostics().backend, 'native');
  assert.equal(hapticsSvc.impact('rigid'), true);
  assert.deepEqual(hapticsImpacts, ['rigid']);
  iosBoot.dispose();
  assert.equal(hapticsSvc.getDiagnostics().backend, 'noop');
  hapticsSvc.dispose();
}

function runStaticHygieneAudit(): void {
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
          !/from\s+['"].*(\/ui\/|\/platform\/|@capacitor)/.test(code),
          `Layer 1 isolation violated in ${rel}`
        );
      }
    }
  }

  // Single requestAnimationFrame owner strictly src/ui/RenderScheduler.ts
  const rafOwners: string[] = [];
  for (const rel of listFilesRecursive('src', ['.ts'])) {
    const code = stripComments(readText(rel));
    if (/\brequestAnimationFrame\s*\(/.test(code)) {
      rafOwners.push(rel.replace(/\\/g, '/'));
    }
  }
  assert.deepEqual(
    rafOwners,
    ['src/ui/RenderScheduler.ts'],
    `Expected single rAF owner src/ui/RenderScheduler.ts, got: ${rafOwners.join(', ')}`
  );

  // Zero image/webp in MediaSessionBridge
  const msCode = stripComments(readText('src/platform/MediaSessionBridge.ts'));
  assert.ok(!msCode.includes('image/webp'), 'MediaSessionBridge must not emit image/webp');
}

async function main(): Promise<void> {
  await runStaticIosProjectChecks();
  await runAudioSessionBridgeTests();
  await runMediaSessionBridgeTests();
  await runBootstrapTests();
  runStaticHygieneAudit();
  console.log('ALL_STEP16_INVARIANTS_PASSED');
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
