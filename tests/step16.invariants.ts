import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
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
  assert.equal(
    bgHex,
    '#ffffff',
    `ios.backgroundColor must be pure white (#FFFFFF), got ${String(bgHex)}`
  );

  // 2. SceneDelegate.swift (Hybrid Option A MainViewController on Pure White opaque window)
  const sceneDelegate = stripComments(readText('ios/App/App/SceneDelegate.swift'));
  assert.ok(
    sceneDelegate.includes('MainViewController()'),
    'SceneDelegate must mount MainViewController()'
  );
  const studioShell = stripComments(readText('ios/App/App/DesignSystem/StudioShellRootView.swift'));
  assert.ok(
    studioShell.includes('PureWhiteShellHostingController'),
    'StudioShellRootView must preserve PureWhiteShellHostingController for AppTests'
  );
  assert.ok(
    sceneDelegate.includes('overrideUserInterfaceStyle = .light'),
    'SceneDelegate must force window.overrideUserInterfaceStyle = .light'
  );
  assert.ok(
    sceneDelegate.includes('backgroundColor = .white'),
    'SceneDelegate must force window.backgroundColor = .white'
  );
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
  assert.ok(
    /<key>UIUserInterfaceStyle<\/key>\s*<string>Light<\/string>/.test(infoPlist),
    'Info.plist must force UIUserInterfaceStyle = Light'
  );
  assert.ok(
    infoPlist.includes('<key>AppBuildFingerprint</key>'),
    'Info.plist must declare AppBuildFingerprint'
  );
  assert.ok(
    !infoPlist.includes('UIDesignRequiresCompatibility'),
    'Info.plist must NOT use deprecated UIDesignRequiresCompatibility'
  );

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
  for (const file of [
    'MainViewController.swift',
    'ArtssAudioSessionPlugin.swift',
    'ArtssHapticsPlugin.swift',
    'BuildFingerprint.swift',
    'AppShellTheme.swift',
    'AppShellThemePreview.swift',
    'JogSkinSlot.swift',
    'AppShellPersonalizationView.swift',
    'StudioShellRootView.swift',
    'JogSkinCatalog.swift',
    'JogRenderUniforms.swift',
    'ThermalGovernor.swift',
    'JogPipelineLibrary.swift',
    'MetalJogRenderer.swift',
    'MetalJogHostView.swift',
    'StaticSkinBaker.swift',
    'JogShaders.metal',
    'JogPhysicsEngine.swift',
    'HighPrecisionJogTouchView.swift',
    'LockFreeAudioBridge.c',
    'LockFreeScratchAudioEngine.swift',
    'JogHapticsController.swift',
  ]) {
    const occurrences = pbxproj.split(file).length - 1;
    assert.ok(
      occurrences >= 4,
      `${file} must appear in PBXBuildFile, PBXFileReference, PBXGroup, and PBXSourcesBuildPhase (found ${occurrences})`
    );
  }
  assert.ok(
    pbxproj.includes('path = LockFreeAudioBridge.h;'),
    'LockFreeAudioBridge.h must be registered in project.pbxproj'
  );
  assert.ok(
    pbxproj.includes('SWIFT_OBJC_BRIDGING_HEADER = App/Audio/LockFreeAudioBridge.h;'),
    'SWIFT_OBJC_BRIDGING_HEADER must point to App/Audio/LockFreeAudioBridge.h'
  );
  assert.ok(
    pbxproj.includes('lastKnownFileType = sourcecode.metal; path = JogShaders.metal;'),
    'JogShaders.metal must be registered with lastKnownFileType = sourcecode.metal'
  );

  // 9b. Pure White Shell strict hygiene (0 materials/blurs, 0 jog refs in AppShellThemePreview)
  const forbiddenMaterialsRe =
    /\b(UIVisualEffectView|UIBlurEffect|UIDesignRequiresCompatibility|systemGroupedBackground|secondarySystemBackground)\b|\.(ultraThinMaterial|thinMaterial|regularMaterial|thickMaterial)\b/;
  for (const swiftRel of listFilesRecursive('ios/App/App', ['.swift'])) {
    const rawSwift = readText(swiftRel);
    assert.ok(
      !forbiddenMaterialsRe.test(rawSwift),
      `Forbidden material/blur/flag found in ${swiftRel}`
    );
  }
  const previewSrc = readText('ios/App/App/DesignSystem/AppShellThemePreview.swift');
  assert.ok(
    !/JogSkin|Platter|Vinyl|Circle\s*\(/i.test(previewSrc),
    'AppShellThemePreview must NOT render jogs, discs, vinyl, or Circle()'
  );
  const jogSlotSrc = stripComments(readText('ios/App/App/DesignSystem/JogSkinSlot.swift'));
  assert.ok(
    !/AppShellThemeStore|AppShellThemeVariant/.test(jogSlotSrc),
    'JogSkinSlot must remain architecturally isolated from AppShellThemeStore/Variant'
  );

  // 9c. Part 1 / Stage 2 JogCatalog (strictly 4 families + 8 MiniDiscCollector editions) & Apple Metal TBDR invariants
  const catalogSrc = stripComments(readText('ios/App/App/JogCatalog/JogSkinCatalog.swift'));
  for (const fam of ['case silverCarbon', 'case silkFlow', 'case miniDiscCollector', 'case miniDiscObsidian']) {
    assert.ok(catalogSrc.includes(fam), `JogSkinCatalog missing family: ${fam}`);
  }
  for (const edition of [
    'case crystalFrost',
    'case goldPro',
    'case deepCobalt',
    'case ultraviolet74',
    'case cyberCyan',
    'case acidEmerald',
    'case solarTangerine',
    'case rubyCrimson',
  ]) {
    assert.ok(catalogSrc.includes(edition), `JogSkinCatalog missing MiniDiscCollector edition: ${edition}`);
  }

  // Strict zero-automotive / zero-legacy-cluster audit across all iOS Swift & Metal sources and tests
  const forbiddenAutoRe = /\b(km\/h|ECO PRO|SPORT|autoCluster|AutoCluster|autoEcoPro|autoSport|miniDiscNeon|MiniDiscNeonColor)\b|1\/min/;
  for (const iosRel of [
    ...listFilesRecursive('ios/App/App', ['.swift', '.metal']),
    ...listFilesRecursive('ios/App/AppTests', ['.swift']),
  ]) {
    const rawIos = readText(iosRel);
    assert.ok(
      !forbiddenAutoRe.test(rawIos),
      `Forbidden legacy automotive/speedometer or miniDiscNeon token found in ${iosRel}`
    );
  }

  const metalFiles = listFilesRecursive('ios/App/App/Rendering', ['.swift', '.metal']);
  for (const rel of metalFiles) {
    const code = stripComments(readText(rel));
    assert.ok(!code.includes('displaySyncEnabled'), `Forbidden macOS-only displaySyncEnabled in ${rel}`);
    assert.ok(!/\bUIGraphics|\bdraw\s*\(\s*_\s+rect|\bCanvas\s*\(/.test(code), `Forbidden CPU jog drawing in ${rel}`);
  }
  const rendererSrc = stripComments(readText('ios/App/App/Rendering/MetalJogRenderer.swift'));
  const m3BackendSrc = stripComments(readText('ios/App/App/Rendering/Metal3JogBackend.swift'));
  const m4BackendSrc = stripComments(readText('ios/App/App/Rendering/Metal4JogBackend.swift'));
  assert.ok(rendererSrc.includes('storageMode = .memoryless'), 'MetalJogRenderer must use .memoryless MSAA');
  assert.ok(
    m3BackendSrc.includes('.multisampleResolve') && m4BackendSrc.includes('.multisampleResolve'),
    'Both Metal3JogBackend and Metal4JogBackend must use .multisampleResolve'
  );
  assert.ok(rendererSrc.includes('extendedLinearDisplayP3'), 'MetalJogRenderer must use extendedLinearDisplayP3');
  assert.ok(rendererSrc.includes('wantsExtendedDynamicRangeContent = true'), 'MetalJogRenderer must enable EDR');
  assert.ok(rendererSrc.includes('maximumDrawableCount = Self.maxInFlightFrames') || rendererSrc.includes('maximumDrawableCount = 3'), 'MetalJogRenderer must set maximumDrawableCount = 3');
  assert.ok(rendererSrc.includes('CAMetalDisplayLink'), 'MetalJogRenderer must use CAMetalDisplayLink on iOS 17+');

  const pipelineLibSrc = stripComments(readText('ios/App/App/Rendering/JogPipelineLibrary.swift'));
  assert.ok(pipelineLibSrc.includes('MTLBinaryArchive'), 'JogPipelineLibrary must use MTLBinaryArchive');

  const thermalSrc = stripComments(readText('ios/App/App/Rendering/ThermalGovernor.swift'));
  assert.ok(thermalSrc.includes('recoveryHysteresisSeconds: TimeInterval = 10.0'), 'ThermalGovernor must enforce >= 10.0s hysteresis');

  const studioRootSrc = stripComments(readText('ios/App/App/DesignSystem/StudioShellRootView.swift'));
  assert.ok(studioRootSrc.includes('MetalJogDeckRepresentable'), 'StudioShellRootView must embed MetalJogDeckRepresentable');
  assert.ok(!/\bUIGraphics|\bCanvas\s*\(|StudioJogBayPlaceholder/.test(studioRootSrc), 'StudioShellRootView must not use CPU jog placeholders');
  assert.ok(studioRootSrc.includes('StudioJogTelemetryOverlay'), 'StudioShellRootView must include StudioJogTelemetryOverlay');
  assert.ok(studioRootSrc.includes('.allowsHitTesting(false)'), 'StudioShellTelemetryOverlay must enforce .allowsHitTesting(false)');
  assert.ok(studioRootSrc.includes('.monospacedDigit()'), 'StudioJogTelemetryOverlay must use .monospacedDigit()');
  assert.ok(studioRootSrc.includes('PHASE · PITCH · KEY LOCK'), 'StudioShellRootView must include PHASE · PITCH · KEY LOCK club status strip');
  assert.ok(studioRootSrc.includes('ARTSS · MONO'), 'MiniDiscObsidian overlay must include ARTSS · MONO shutter micro-engraving');

  // 9d. Stage 3 StaticSkinBaker (.private GPU cache) + Full Physical JogShaders.metal
  const bakerSrc = stripComments(readText('ios/App/App/Rendering/StaticSkinBaker.swift'));
  assert.ok(bakerSrc.includes('storageMode = .private'), 'StaticSkinBaker must allocate MTLStorageMode.private textures');
  assert.ok(bakerSrc.includes('didReceiveMemoryWarningNotification'), 'StaticSkinBaker must observe didReceiveMemoryWarningNotification');
  assert.ok(bakerSrc.includes('cachedTexture = nil'), 'StaticSkinBaker must deterministically release previous texture before re-baking');

  assert.ok(rendererSrc.includes('StaticSkinBaker'), 'MetalJogRenderer must integrate StaticSkinBaker');
  assert.ok(
    rendererSrc.includes('reserveBakedTexture(') && bakerSrc.includes('obtainBakedTexture('),
    'MetalJogRenderer must reserve baked textures via StaticSkinBaker while preserving obtainBakedTexture(...)'
  );
  assert.ok(
    m3BackendSrc.includes('setFragmentTexture(packet.bakedStaticTexture, index: 0)')
      && m4BackendSrc.includes('setTexture(packet.bakedStaticTexture.gpuResourceID, index: 0)'),
    'Metal3JogBackend and Metal4JogBackend must bind bakedStaticTexture at index 0'
  );
  assert.ok(
    m3BackendSrc.includes('setFragmentSamplerState(packet.linearSampler, index: 0)')
      && m4BackendSrc.includes('setSamplerState(packet.linearSampler.gpuResourceID, index: 0)'),
    'Metal3JogBackend and Metal4JogBackend must bind linearSampler at index 0'
  );
  assert.ok(
    m3BackendSrc.includes('setFragmentBuffer(packet.waveformBuffer, offset: 0, index: 1)')
      && m4BackendSrc.includes('setAddress(packet.waveformBuffer.gpuAddress, index: 1)'),
    'Metal3JogBackend and Metal4JogBackend must bind waveformBuffer at index 1'
  );

  const shaderSrc = stripComments(readText('ios/App/App/Rendering/Shaders/JogShaders.metal'));
  for (const requiredToken of [
    '0.08f',
    '0.42f',
    '0.065f',
    '0.44f',
    'D_GGX_Aniso',
    'G_Smith_Aniso',
    'F_Schlick',
    'seamlessPolarScratchNoise',
    'evaluateProceduralFrostEtch',
    'spectral_zucconi6',
    '1600.0f',
    'n <= 8',
    'applyEDREmissive',
    'evaluateCircularWaveform',
    'evaluateCarbon2x2',
    'jogSilverCarbonBakeFragment',
    'jogSilkFlowBakeFragment',
    'jogMiniDiscCollectorBakeFragment',
    'jogMiniDiscObsidianBakeFragment',
    'jogSilverCarbonFragment',
    'jogSilkFlowFragment',
    'jogMiniDiscCollectorFragment',
    'jogMiniDiscObsidianFragment',
    'const half3 pureWhite = half3(1.0h, 1.0h, 1.0h);',
    'return half4(pureWhite, 1.0h);',
  ]) {
    assert.ok(shaderSrc.includes(requiredToken), `JogShaders.metal missing required shader symbol/constant: ${requiredToken}`);
  }

  // 9e. Stage 4 240 Hz Deterministic Physics & High-Precision UIKit Multitouch
  const physicsSrc = stripComments(readText('ios/App/App/Physics/JogPhysicsEngine.swift'));
  for (const requiredPhysicsToken of [
    'fixedDt: Double = 1.0 / 240.0',
    'maxFrameDt: Double = 0.05',
    'omega0: Double = 3.490658503988659',
    'tauMotor: Double = 0.1167',
    'tauBackspin: Double = 0.65',
    'coulombStopThreshold: Double = 0.08',
    'maxAngularVelocity: Double = 85.0',
    'deadzoneRad: Double = 0.002',
    'maxPitchBendDelta: Double = 0.08',
    'platterAngle += safeDelta',
    'value.isFinite',
    'struct JogPhysicsSnapshot',
    'enum JogMechanicalEvent',
    'case platterGrabbed',
    'case cueMarkerCrossed(direction: Int)',
    'case slowScrubBeatTick(stepIndex: Int)',
    'case pitchBendZeroDetent',
  ]) {
    assert.ok(
      physicsSrc.includes(requiredPhysicsToken),
      `JogPhysicsEngine.swift missing required Stage 4 invariant: ${requiredPhysicsToken}`
    );
  }
  assert.ok(
    !physicsSrc.includes('DragGesture'),
    'JogPhysicsEngine.swift must not reference SwiftUI DragGesture'
  );

  const touchViewSrc = stripComments(readText('ios/App/App/Input/HighPrecisionJogTouchView.swift'));
  for (const requiredTouchToken of [
    'isMultipleTouchEnabled = true',
    'isExclusiveTouch = false',
    'coalescedTouches(for:',
    'predictedTouches(for:',
    'baseRadiusRatio: CGFloat = 0.46',
    'vinylScratchZoneRatio: CGFloat = 0.82',
    'pitchBendRimOuterRatio: CGFloat = 1.05',
    'spindleDeadRadiusPt: CGFloat = 6.0',
    'func wrapPi(',
  ]) {
    assert.ok(
      touchViewSrc.includes(requiredTouchToken),
      `HighPrecisionJogTouchView.swift missing required Stage 4 invariant: ${requiredTouchToken}`
    );
  }
  assert.ok(!touchViewSrc.includes('DragGesture'), 'HighPrecisionJogTouchView must NOT use SwiftUI DragGesture');

  const hostViewSrc = stripComments(readText('ios/App/App/Rendering/MetalJogHostView.swift'));
  assert.ok(
    hostViewSrc.includes('class MetalJogHostView: HighPrecisionJogTouchView'),
    'MetalJogHostView must inherit from HighPrecisionJogTouchView (single CAMetalLayer hierarchy)'
  );
  assert.ok(
    hostViewSrc.includes('typealias MetalJogSurfaceView = MetalJogHostView'),
    'MetalJogHostView.swift must export MetalJogSurfaceView typealias'
  );
  assert.ok(
    hostViewSrc.includes('#if !targetEnvironment(simulator)'),
    'MetalJogHostView must not initialize its GPU renderer in iOS Simulator'
  );
  assert.ok(!hostViewSrc.includes('DragGesture'), 'MetalJogHostView must NOT use SwiftUI DragGesture');

  assert.ok(
    rendererSrc.includes('physicsEngine.step(toHostTime: targetPresentationTimestamp)'),
    'MetalJogRenderer must step JogPhysicsEngine strictly at targetPresentationTimestamp'
  );
  assert.ok(
    rendererSrc.includes('Float(snapshot.renderAngle)'),
    'MetalJogRenderer must pass snapshot.renderAngle into uniforms.platterAngle'
  );
  assert.ok(
    studioRootSrc.includes('deckAEngine') && studioRootSrc.includes('deckBEngine'),
    'StudioShellRootView must provide independent JogPhysicsEngine instances for Deck A and Deck B'
  );
  assert.ok(
    !studioRootSrc.includes('DragGesture'),
    'StudioShellRootView must NOT attach SwiftUI DragGesture to jog decks'
  );

  // 9f. Stage 5 Lock-Free CoreAudio (AVAudioEngine + AVAudioSourceNode + C11 stdatomic) & CoreHaptics
  const bridgeH = stripComments(readText('ios/App/App/Audio/LockFreeAudioBridge.h'));
  const bridgeC = stripComments(readText('ios/App/App/Audio/LockFreeAudioBridge.c'));
  assert.ok(bridgeH.includes('ARTSS_DECLICK_RAMP_SAMPLES 64'), 'LockFreeAudioBridge.h must define 64-sample de-click ramp');
  assert.ok(bridgeC.includes('#include <stdatomic.h>'), 'LockFreeAudioBridge.c must use C11 stdatomic.h');
  assert.ok(bridgeC.includes('hermite4('), 'LockFreeAudioBridge.c must implement 4-point Cubic Hermite interpolation');
  assert.ok(bridgeC.includes('tanhf('), 'LockFreeAudioBridge.c must soft-limit output samples');
  assert.ok(bridgeC.includes('isfinite('), 'LockFreeAudioBridge.c must sanitize NaN/Inf');

  // Strict real-time lock-free audit of artss_deck_render_frames(...)
  const renderFnStart = bridgeC.indexOf('void artss_deck_render_frames(');
  assert.ok(renderFnStart >= 0, 'LockFreeAudioBridge.c must define artss_deck_render_frames');
  const renderFnBody = bridgeC.slice(renderFnStart);
  assert.ok(
    !/\b(malloc|calloc|realloc|free|printf|fprintf|NSLog|pthread_mutex|os_unfair_lock|DispatchQueue)\b/.test(renderFnBody),
    'artss_deck_render_frames must contain ZERO locks, heap allocations, or logging'
  );

  const audioEngineSrc = stripComments(readText('ios/App/App/Audio/LockFreeScratchAudioEngine.swift'));
  assert.ok(
    audioEngineSrc.includes('OpaquePointer'),
    'LockFreeScratchAudioEngine must use OpaquePointer for the C bridge deck handle'
  );
  assert.ok(
    !audioEngineSrc.includes('UnsafeMutablePointer<ArtssLockFreeAudioDeck>'),
    'LockFreeScratchAudioEngine must not reference the incomplete C struct type directly'
  );
  for (const requiredAudioToken of [
    'setCategory(.playback',
    'setPreferredIOBufferDuration(',
    '0.0029',
    'session.ioBufferDuration',
    'session.outputLatency',
    'routeChangeNotification',
    'interruptionNotification',
    'AVAudioEngineConfigurationChange',
    'AVAudioSourceNode',
    'AVAudioTime.seconds(forHostTime:',
    'bluetoothA2DPOffsetMs',
    'renderOfflineTestFrames(',
    'artss_deck_render_frames(',
  ]) {
    assert.ok(
      audioEngineSrc.includes(requiredAudioToken),
      `LockFreeScratchAudioEngine.swift missing required Stage 5 symbol: ${requiredAudioToken}`
    );
  }
  assert.ok(!audioEngineSrc.includes('.mixWithOthers'), 'Club playback audio session must NOT set .mixWithOthers');

  // Strict lock-free audit inside makeLockFreeSourceNode render closure
  const sourceNodeMatch = audioEngineSrc.match(/private func makeLockFreeSourceNode[\s\S]*?\n    \}/);
  assert.ok(sourceNodeMatch, 'LockFreeScratchAudioEngine must define makeLockFreeSourceNode');
  assert.ok(
    !/\b(DispatchQueue|NSLock|os_unfair_lock|pthread_mutex|Task\s*\{|actor\s+|print\(|NSLog|os_log)\b/.test(sourceNodeMatch[0]),
    'AVAudioSourceNode render closure must contain ZERO locks, queues, tasks, actors, or logging'
  );

  const hapticsSrc = stripComments(readText('ios/App/App/Haptics/JogHapticsController.swift'));
  for (const requiredHapticToken of [
    'CHHapticEngine(audioSession: AVAudioSession.sharedInstance())',
    'isMutedForAudio = true',
    '.hapticTransient',
    'baseHapticSharpness: Float = 0.85',
    'stoppedHandler',
    'resetHandler',
    'didBecomeActiveNotification',
  ]) {
    assert.ok(
      hapticsSrc.includes(requiredHapticToken),
      `JogHapticsController.swift missing required Stage 5 symbol: ${requiredHapticToken}`
    );
  }

  const personalizationSrc = stripComments(readText('ios/App/App/DesignSystem/AppShellPersonalizationView.swift'));
  assert.ok(personalizationSrc.includes('АУДИО И ТАКТИЛЬНОСТЬ'), 'AppShellPersonalizationView must include Audio & Haptics section');
  assert.ok(personalizationSrc.includes('220 мс'), 'AppShellPersonalizationView must expose 220 ms Bluetooth A2DP preset');

  // 9g. Stage 6 Native XCTest Target (AppTests), Shared Scheme & 5 Comprehensive Verification Suites
  const appTestsInfoPlist = readText('ios/App/AppTests/Info.plist');
  assert.ok(appTestsInfoPlist.includes('<string>BNDL</string>'), 'AppTests/Info.plist must declare CFBundlePackageType = BNDL');

  const appSchemeXml = readText('ios/App/App.xcodeproj/xcshareddata/xcschemes/App.xcscheme');
  assert.ok(appSchemeXml.includes('BlueprintIdentifier = "504EC3031FED79650016851F"'), 'App.xcscheme must reference App target');
  assert.ok(appSchemeXml.includes('BlueprintIdentifier = "A24000000000000000000010"'), 'App.xcscheme must reference AppTests target');
  assert.ok(appSchemeXml.includes('skipped = "NO"'), 'App.xcscheme must enable AppTests TestableReference (skipped = "NO")');

  const pbxStage6 = readText('ios/App/App.xcodeproj/project.pbxproj');
  for (const requiredPbxStage6 of [
    'com.apple.product-type.bundle.unit-test',
    'AppTests.xctest',
    'ENABLE_TESTABILITY = YES;',
    'com.artss.djcreator.tests',
    'AppTests/Info.plist',
    'JogPhysicsFuzzTests.swift',
    'MetalShaderAuditTests.swift',
    'PureWhiteShellAndDecouplingTests.swift',
    'PerformanceAndHitchTests.swift',
    'AudioLockFreeStressTests.swift',
  ]) {
    assert.ok(
      pbxStage6.includes(requiredPbxStage6),
      `ios/App/App.xcodeproj/project.pbxproj missing required Stage 6 AppTests registration: ${requiredPbxStage6}`
    );
  }

  const suite1 = stripComments(readText('ios/App/AppTests/JogPhysicsFuzzTests.swift'));
  for (const token of ['SplitMix64', '0..<500', '0..<250', '0.001', '0.005', '325.0', '375.0', '0.0005', 'XCTAssertLessThan']) {
    assert.ok(suite1.includes(token), `JogPhysicsFuzzTests.swift missing Stage 6 assertion token: ${token}`);
  }
  assert.ok(
    suite1.includes('sync.referenceAngle - snap.renderAngle'),
    'Audio phase drift must compare against the interpolated angle actually rendered at the target presentation time'
  );
  const physicsEngineSrc = stripComments(readText('ios/App/App/Physics/JogPhysicsEngine.swift'));
  assert.ok(
    physicsEngineSrc.includes('referenceAngle - currentPresentationAngle()')
      && physicsEngineSrc.includes('let renderAngle = currentPresentationAngle()'),
    'Audio phase correction and rendering must share the same target-time presentation angle'
  );

  const suite2 = stripComments(readText('ios/App/AppTests/MetalShaderAuditTests.swift'));
  for (const token of ['default.metallib', 'rgba16Float', 'getBytes', '0.995', '1.05', 'bakePipelineState', 'halfBitsToFloat', 'XCTAssertGreaterThan']) {
    assert.ok(suite2.includes(token), `MetalShaderAuditTests.swift missing Stage 6 assertion token: ${token}`);
  }

  const suite3 = stripComments(readText('ios/App/AppTests/PureWhiteShellAndDecouplingTests.swift'));
  for (const token of ['UIVisualEffectView', 'AppShellThemePreview', '254', '.dark', 'JogSkinCatalog.allFamilies', 'MiniDiscCollectorEdition.allCases']) {
    assert.ok(suite3.includes(token), `PureWhiteShellAndDecouplingTests.swift missing Stage 6 assertion token: ${token}`);
  }

  const suite4 = stripComments(readText('ios/App/AppTests/PerformanceAndHitchTests.swift'));
  for (const token of [
    'com.artss.djcreator.perf',
    'DualDeckScratchAndSkinSwitch',
    'os_signpost(.begin',
    'os_signpost(.end',
    'XCTOSSignpostMetric',
    '5.0',
    '0..<500',
    'phys_footprint',
    '24 * 1024 * 1024',
  ]) {
    assert.ok(suite4.includes(token), `PerformanceAndHitchTests.swift missing Stage 6 assertion token: ${token}`);
  }

  const suite5 = stripComments(readText('ios/App/AppTests/AudioLockFreeStressTests.swift'));
  for (const token of [
    'renderOfflineTestFrames(',
    '128_000',
    'ARTSS_WAVEFORM_RING_COUNT',
    'routeChangeNotification',
    'routeChangeReconfigurationCount',
    'waitForPendingControlOperations()',
    'activeIOBufferDuration',
    'activeOutputLatency',
  ]) {
    assert.ok(suite5.includes(token), `AudioLockFreeStressTests.swift missing Stage 6 assertion token: ${token}`);
  }

  // No fake stub assertions in any Stage 6 XCTest file
  for (const testRel of listFilesRecursive('ios/App/AppTests', ['.swift'])) {
    const testCode = stripComments(readText(testRel));
    assert.ok(!/XCTAssertTrue\s*\(\s*true\s*\)/.test(testCode), `Fake stub XCTAssertTrue(true) forbidden in ${testRel}`);
    assert.ok(!/\/\/\s*TODO\b/.test(readText(testRel)), `Forbidden TODO in ${testRel}`);
  }

  // 9h. Stage 7 / Part 6 Clean Release Pipeline (scripts/build_unsigned_ipa.sh + delegate), Workflow & Cold-Start Pure White Audit
  const buildScriptRel = 'scripts/build_unsigned_ipa.sh';
  const buildScriptAbs = path.resolve(process.cwd(), buildScriptRel);
  const buildScriptSrc = readText(buildScriptRel);
  const buildScriptMode = fs.statSync(buildScriptAbs).mode;
  assert.ok((buildScriptMode & 0o111) !== 0, 'scripts/build_unsigned_ipa.sh must have executable (+x) bit set');
  execFileSync('bash', ['-n', buildScriptAbs], { stdio: 'pipe' });

  const legacyDelegateRel = 'scripts/build-unsigned-ipa.sh';
  const legacyDelegateAbs = path.resolve(process.cwd(), legacyDelegateRel);
  const legacyDelegateSrc = readText(legacyDelegateRel);
  const legacyDelegateMode = fs.statSync(legacyDelegateAbs).mode;
  assert.ok((legacyDelegateMode & 0o111) !== 0, 'scripts/build-unsigned-ipa.sh delegate must have executable (+x) bit set');
  execFileSync('bash', ['-n', legacyDelegateAbs], { stdio: 'pipe' });
  assert.ok(
    legacyDelegateSrc.includes('build_unsigned_ipa.sh'),
    'scripts/build-unsigned-ipa.sh must delegate cleanly to scripts/build_unsigned_ipa.sh'
  );

  for (const requiredScriptToken of [
    'set -euo pipefail',
    'xcodebuild test',
    'JogPhysicsFuzzTests',
    'MetalShaderAuditTests',
    'PureWhiteShellAndDecouplingTests',
    'PerformanceAndHitchTests',
    'AudioLockFreeStressTests',
    'xcodebuild clean archive',
    '-sdk iphoneos',
    'ARCHS=arm64',
    'CURRENT_PROJECT_VERSION="${BUILD_TS}"',
    'APP_BUILD_FINGERPRINT="${BUILD_FINGERPRINT}"',
    '_CodeSignature',
    'lipo -archs',
    'x86_64',
    'PlistBuddy',
    'CADisableMinimumFrameDurationOnPhone',
    'default.metallib',
    'strings "${AUDITED_METALLIB}" | grep -F -- "${shader_fn}" >/dev/null',
    'jogFullscreenVertex',
    'BUILD_START_EPOCH',
    'shasum -a 256',
    'IPA_PASSPORT.md',
  ]) {
    assert.ok(
      buildScriptSrc.includes(requiredScriptToken),
      `scripts/build_unsigned_ipa.sh missing required release pipeline token: ${requiredScriptToken}`
    );
  }

  // Cold-start iPhone entry point guarantees: Hybrid Option A MainViewController mounted directly on Pure White window
  const appPlist = readText('ios/App/App/Info.plist');
  assert.ok(appPlist.includes('<string>$(CURRENT_PROJECT_VERSION)</string>'), 'Info.plist CFBundleVersion must use $(CURRENT_PROJECT_VERSION)');
  assert.ok(appPlist.includes('<string>$(APP_BUILD_FINGERPRINT)</string>'), 'Info.plist AppBuildFingerprint must use $(APP_BUILD_FINGERPRINT)');
  assert.ok(appPlist.includes('<string>Light</string>'), 'Info.plist UIUserInterfaceStyle must be Light');
  assert.ok(appPlist.includes('<string>arm64</string>'), 'Info.plist UIRequiredDeviceCapabilities must require arm64');
  assert.ok(!appPlist.includes('UIMainStoryboardFile'), 'Info.plist must NOT specify legacy UIMainStoryboardFile');

  const sceneDelegateSrc = stripComments(readText('ios/App/App/SceneDelegate.swift'));
  assert.ok(
    sceneDelegateSrc.includes('win.rootViewController = MainViewController()'),
    'SceneDelegate must mount MainViewController() as window rootViewController on cold start'
  );
  const mainVcHybrid = stripComments(readText('ios/App/App/MainViewController.swift'));
  assert.ok(
    mainVcHybrid.includes('MetalJogHostView') && mainVcHybrid.includes('ArtssNativeJogPlugin'),
    'MainViewController must host native MetalJogHostView overlays and ArtssNativeJogPlugin'
  );

  // Ensure zero read-only SwiftUI EnvironmentValues.backgroundMaterial writes remain anywhere in ios/App/App
  for (const swiftRel of listFilesRecursive('ios/App/App', ['.swift'])) {
    const swiftCode = stripComments(readText(swiftRel));
    assert.ok(
      !swiftCode.includes('\\.backgroundMaterial'),
      `Invalid read-only SwiftUI .environment(\\.backgroundMaterial, ...) found in ${swiftRel}`
    );
  }

  // GitHub Actions macos-26 CI build & test workflow checks
  const workflowSrc = readText('.github/workflows/ci-build-test-ipa.yml');
  for (const requiredWorkflowToken of [
    'runs-on: macos-26',
    'npm run test:invariants',
    'npx cap sync ios',
    'UIUserInterfaceStyle',
    'CADisableMinimumFrameDurationOnPhone',
    'AppBuildFingerprint',
    'PureWhiteShellHostingController',
    './scripts/build_unsigned_ipa.sh',
    'IPA_PASSPORT.md',
    'GITHUB_STEP_SUMMARY',
    'actions/upload-artifact@v4',
  ]) {
    assert.ok(
      workflowSrc.includes(requiredWorkflowToken),
      `.github/workflows/ci-build-test-ipa.yml missing required CI token: ${requiredWorkflowToken}`
    );
  }

  // 9i. Part 2 of 6 — User Deck Covers (+ ФОТО A / B), GPU Blit Private Upload, PHPicker & Shader Composition
  const coverStoreSrc = stripComments(readText('ios/App/App/Rendering/DeckCoverTextureStore.swift'));
  for (const requiredCoverStoreToken of [
    'enum DeckCoverTintMode',
    'ЧИСТО',
    'В ТОН',
    'class DeckCoverTextureStore',
    'coverDimension: Int = 512',
    'deck_a_cover.jpg',
    'deck_b_cover.jpg',
    'makeBlitCommandEncoder()',
    '.storageModeShared',
    '.rgba8Unorm_srgb',
    'storageMode = .private',
    'didReceiveMemoryWarningNotification',
    'currentCoverTextures',
    'makePlaceholderCoverTexture',
    'makeSyntheticTestCoverTexture',
    'renderBinding(',
  ]) {
    assert.ok(
      coverStoreSrc.includes(requiredCoverStoreToken),
      `DeckCoverTextureStore.swift missing required Part 2 symbol: ${requiredCoverStoreToken}`
    );
  }
  assert.ok(
    !/MTLStorageMode\.managed|\.storageMode\s*=\s*\.managed\b/.test(coverStoreSrc),
    'DeckCoverTextureStore.swift must NEVER use MTLStorageMode.managed'
  );
  assert.ok(
    coverStoreSrc.includes('device: MTLDevice? = nil')
      && coverStoreSrc.includes('#if !targetEnvironment(simulator)'),
    'DeckCoverTextureStore must defer GPU resource creation on iOS Simulator'
  );

  const pickerBridgeSrc = stripComments(readText('ios/App/App/DesignSystem/DeckCoverPickerBridge.swift'));
  for (const requiredPickerToken of [
    'import PhotosUI',
    'struct DeckCoverPickerView: UIViewControllerRepresentable',
    'PHPickerViewController',
    'config.filter = .images',
    'config.selectionLimit = 1',
  ]) {
    assert.ok(
      pickerBridgeSrc.includes(requiredPickerToken),
      `DeckCoverPickerBridge.swift missing required Part 2 symbol: ${requiredPickerToken}`
    );
  }
  assert.ok(
    !/AppShellThemeStore|AppShellThemeVariant/.test(pickerBridgeSrc),
    'DeckCoverPickerBridge.swift must remain decoupled from AppShellTheme'
  );

  const uniformsSrcP2 = stripComments(readText('ios/App/App/Rendering/JogRenderUniforms.swift'));
  assert.ok(
    /kJogFlagHasCustomCover\s*:\s*UInt32\s*=\s*1\s*<<\s*5/.test(uniformsSrcP2),
    'JogRenderUniforms.swift missing kJogFlagHasCustomCover = 1 << 5'
  );
  assert.ok(
    /kJogFlagCoverTintEnabled\s*:\s*UInt32\s*=\s*1\s*<<\s*6/.test(uniformsSrcP2),
    'JogRenderUniforms.swift missing kJogFlagCoverTintEnabled = 1 << 6'
  );
  for (const requiredFlagToken of [
    'hasCustomCover',
    'coverTintEnabled',
    'expectedByteStride = 96',
  ]) {
    assert.ok(
      uniformsSrcP2.includes(requiredFlagToken),
      `JogRenderUniforms.swift missing required Part 2 token: ${requiredFlagToken}`
    );
  }

  const shadersSrcP2 = stripComments(readText('ios/App/App/Rendering/Shaders/JogShaders.metal'));
  for (const requiredShaderCoverToken of [
    'kJogFlagHasCustomCover',
    'kJogFlagCoverTintEnabled',
    'sampleRotatedDeckCover(',
    'coverTexture [[texture(1)]]',
  ]) {
    assert.ok(
      shadersSrcP2.includes(requiredShaderCoverToken),
      `JogShaders.metal missing required Part 2 token: ${requiredShaderCoverToken}`
    );
  }
  const coverTextureBindingCount = (shadersSrcP2.match(/coverTexture\s*\[\[texture\(1\)\]\]/g) ?? []).length;
  assert.equal(
    coverTextureBindingCount,
    4,
    `All 4 dynamic fragment shaders in JogShaders.metal must bind coverTexture [[texture(1)]], found ${coverTextureBindingCount}`
  );

  assert.ok(
    rendererSrc.includes('coverTextureStore.renderBinding(for: deckSide, device: device)')
      && m3BackendSrc.includes('setFragmentTexture(packet.coverTexture, index: 1)')
      && m4BackendSrc.includes('setTexture(packet.coverTexture.gpuResourceID, index: 1)'),
    'MetalJogRenderer + both Metal3/Metal4 backends must bind coverTexture at texture(1) via DeckCoverTextureStore'
  );

  const jogSlotSrcP2 = stripComments(readText('ios/App/App/DesignSystem/JogSkinSlot.swift'));
  for (const requiredCoverUiToken of [
    'ОБЛОЖКИ ДЕК',
    '+ ФОТО A',
    '+ ФОТО B',
    'СБРОС',
    'DeckCoverTintMode.allCases',
    'DeckCoverPickerView(',
  ]) {
    assert.ok(
      jogSlotSrcP2.includes(requiredCoverUiToken),
      `JogSkinSlot.swift missing required Part 2 deck cover UI token: ${requiredCoverUiToken}`
    );
  }
  assert.ok(
    !/AppShellThemeStore|AppShellThemeVariant/.test(jogSlotSrcP2),
    'JogSkinSlot.swift must remain strictly decoupled from AppShellThemeStore/AppShellThemeVariant'
  );

  assert.ok(
    pbxStage6.includes('DeckCoverTextureStore.swift') && pbxStage6.includes('DeckCoverPickerBridge.swift'),
    'project.pbxproj must register DeckCoverTextureStore.swift and DeckCoverPickerBridge.swift'
  );
  assert.ok(
    suite2.includes('testCustomDeckCoverRenderingPureAndTinted')
      && suite2.includes('encoder.setFragmentTexture(coverTexture, index: 1)'),
    'MetalShaderAuditTests.swift must include testCustomDeckCoverRenderingPureAndTinted and bind fragmentTexture(1)'
  );
  assert.ok(
    suite2.includes('throw XCTSkip(')
      && (suite2.match(/try requireAppleGPUMetalRuntime\(\)/g) ?? []).length === 4,
    'All Metal GPU audit tests must skip unsupported iOS Simulator GPU pipeline execution'
  );
  assert.ok(
    suite4.includes('throw XCTSkip(')
      && (suite4.match(/try requireAppleGPUMetalRuntime\(\)/g) ?? []).length === 2,
    'All GPU performance audits must skip unsupported iOS Simulator GPU execution'
  );
  assert.ok(
    suite4.includes('encoder.setFragmentTexture(coverTexture, index: 1)'),
    'PerformanceAndHitchTests.swift must bind coverTexture at fragmentTexture(1)'
  );

  // 9j. Part 3 of 6 — Tactile Performance Pads, Lock-Free Loop/Jump/Filter/EQ, CoreHaptics & Universal iPhone/iPad Pro Console
  const shellThemeSrcP3 = stripComments(readText('ios/App/App/DesignSystem/AppShellTheme.swift'));
  for (const requiredThemeToken of [
    'canvasPrimaryHex = "#FFFFFF"',
    'surfacePressedHex = "#F2F2F7"',
    'accentCueHex = "#FF9500"',
    'accentLoopHex = "#00C853"',
    'accentBeatJumpHex = "#00B0FF"',
    'accentFxHex = "#9D00FF"',
    'surfacePressed = Color(',
    'accentCue = Color(displayP3Hex:',
    'accentLoop = Color(displayP3Hex:',
    'accentBeatJump = Color(displayP3Hex:',
    'accentFx = Color(displayP3Hex:',
  ]) {
    assert.ok(
      shellThemeSrcP3.includes(requiredThemeToken),
      `AppShellTheme.swift missing required Part 3 token: ${requiredThemeToken}`
    );
  }

  const padBankSrcP3 = stripComments(readText('ios/App/App/DesignSystem/PerformancePadBankView.swift'));
  for (const requiredPadToken of [
    'enum PerformancePadMode',
    'case hotCue = "HOT CUE"',
    'case autoLoop = "LOOP"',
    'case beatJump = "JUMP"',
    'case fxMacro = "FX"',
    'enum PerformanceMacroAction',
    'ECHO OUT',
    'HPF AIR',
    'LPF WASH',
    'VINYL BRAKE',
    'BACKSPIN',
    'SLIP',
    'KEY LOCK',
    'BASS SWAP',
    'struct AutoLoopPadSpec',
    'struct BeatJumpPadSpec',
    'struct DeckPerformancePadState',
    'struct PerformancePadBankView: View',
    'height: 2.5',
    'minimumDuration: 0.45',
  ]) {
    assert.ok(
      padBankSrcP3.includes(requiredPadToken),
      `PerformancePadBankView.swift missing required Part 3 token: ${requiredPadToken}`
    );
  }
  assert.ok(
    !/UIVisualEffectView|UIBlurEffect|\.(ultraThinMaterial|thinMaterial|regularMaterial|thickMaterial|chromeMaterial|bar|glassEffect)\b|\bDragGesture\b/.test(
      padBankSrcP3
    ),
    'PerformancePadBankView.swift must contain 0 blur/materials and 0 DragGesture'
  );

  const hapticsSrcP3 = stripComments(readText('ios/App/App/Haptics/JogHapticsController.swift'));
  for (const requiredHapticToken of [
    'enum PadHapticStyle',
    'case cue',
    'case loop',
    'case jump',
    'case macro',
    'case clear',
    'func triggerPadImpact(style: PadHapticStyle)',
  ]) {
    assert.ok(
      hapticsSrcP3.includes(requiredHapticToken),
      `JogHapticsController.swift missing required Part 3 token: ${requiredHapticToken}`
    );
  }

  const physicsSrcP3 = stripComments(readText('ios/App/App/Physics/JogPhysicsEngine.swift'));
  for (const requiredPhysicsToken of [
    'tauMotor: Double = 0.1167',
    'tauBackspin: Double = 0.65',
    'func triggerVinylBrake()',
    'func triggerBackspinImpulse(',
  ]) {
    assert.ok(
      physicsSrcP3.includes(requiredPhysicsToken),
      `JogPhysicsEngine.swift missing required Part 3 token: ${requiredPhysicsToken}`
    );
  }

  const bridgeHP3 = stripComments(readText('ios/App/App/Audio/LockFreeAudioBridge.h'));
  const bridgeCP3 = stripComments(readText('ios/App/App/Audio/LockFreeAudioBridge.c'));
  for (const requiredC11Fn of [
    'artss_deck_set_loop',
    'artss_deck_jump_samples',
    'artss_deck_set_tone_filter',
    'artss_deck_set_eq_gains',
  ]) {
    assert.ok(
      bridgeHP3.includes(requiredC11Fn) && bridgeCP3.includes(requiredC11Fn),
      `LockFreeAudioBridge.h/.c missing required Part 3 lock-free function: ${requiredC11Fn}`
    );
  }

  const scratchEngineSrcP3 = stripComments(readText('ios/App/App/Audio/LockFreeScratchAudioEngine.swift'));
  for (const requiredEngineMethod of [
    'func currentPlayheadSample(for deck:',
    'func setLoop(enabled:',
    'func jumpSamples(_ deltaSamples:',
    'func setToneFilter(_ normalized:',
    'func setEQGains(low:',
    'func setCrossfaderPosition(_ position:',
  ]) {
    assert.ok(
      scratchEngineSrcP3.includes(requiredEngineMethod),
      `LockFreeScratchAudioEngine.swift missing required Part 3 method: ${requiredEngineMethod}`
    );
  }

  const studioShellSrcP3 = stripComments(readText('ios/App/App/DesignSystem/StudioShellRootView.swift'));
  for (const requiredShellToken of [
    '@Environment(\\.horizontalSizeClass)',
    'horizontalSizeClass == .regular',
    'PerformancePadBankView(',
    'BASS SWAP',
    'FILTER',
    'HIGH',
    'MID',
    'LOW',
    'crossfaderControlRow',
    'iPadDualPerformancePadsRow',
  ]) {
    assert.ok(
      studioShellSrcP3.includes(requiredShellToken),
      `StudioShellRootView.swift missing required Part 3 universal layout token: ${requiredShellToken}`
    );
  }
  assert.ok(
    !/UIVisualEffectView|UIBlurEffect|\.(ultraThinMaterial|thinMaterial|regularMaterial|thickMaterial|chromeMaterial|bar|glassEffect)\b|\bDragGesture\b/.test(
      studioShellSrcP3
    ),
    'StudioShellRootView.swift must remain free of blur/materials and DragGesture'
  );

  assert.ok(
    pbxStage6.includes('PerformancePadBankView.swift'),
    'project.pbxproj must register PerformancePadBankView.swift'
  );
  assert.ok(
    pbxStage6.includes('TARGETED_DEVICE_FAMILY = "1,2";'),
    'project.pbxproj must keep TARGETED_DEVICE_FAMILY = "1,2"; for universal iPhone + iPad'
  );
  assert.ok(
    appPlist.includes('UISupportedInterfaceOrientations~ipad')
      && appPlist.includes('UIInterfaceOrientationLandscapeLeft')
      && appPlist.includes('UIInterfaceOrientationLandscapeRight'),
    'Info.plist must declare UISupportedInterfaceOrientations~ipad with landscape orientations'
  );

  const suite3P3 = stripComments(readText('ios/App/AppTests/PureWhiteShellAndDecouplingTests.swift'));
  assert.ok(
    suite3P3.includes('testIPadRegularLayoutAndPerformancePadsStayPureWhite')
      && suite3P3.includes('PerformancePadMode.allCases.count')
      && suite3P3.includes('horizontalSizeClass: .regular'),
    'PureWhiteShellAndDecouplingTests.swift must include testIPadRegularLayoutAndPerformancePadsStayPureWhite'
  );

  // 9k. Part 4 of 6 — Dual-Tier Apple Metal 4 (Metal4JogBackend) + Metal 3 Fallback (Metal3JogBackend) & OS 27 API Audit
  const backendProtoSrcP4 = stripComments(readText('ios/App/App/Rendering/JogRenderBackend.swift'));
  for (const requiredProtoToken of [
    'enum JogBackendKind',
    'case metal4 = "Metal 4"',
    'case metal3 = "Metal 3"',
    'struct JogRenderFramePacket',
    'protocol JogRenderBackend: AnyObject',
    'func updateResidency(textures: [MTLTexture], buffers: [MTLBuffer])',
    'func encodeAndPresentFrame(',
    'func renderOffscreen(',
    'func shutdown()',
    'class MetalBackendPreferences: ObservableObject',
    'GPU: METAL 4',
    'GPU: METAL 3 (FALLBACK)',
  ]) {
    assert.ok(
      backendProtoSrcP4.includes(requiredProtoToken),
      `JogRenderBackend.swift missing required Part 4 symbol: ${requiredProtoToken}`
    );
  }

  for (const requiredM3Token of [
    'class Metal3JogBackend: JogRenderBackend',
    'MTLCommandQueue',
    'MTLRenderPassDescriptor',
    '.multisampleResolve',
    'renderOffscreen(',
    'waitUntilCompleted()',
  ]) {
    assert.ok(
      m3BackendSrc.includes(requiredM3Token),
      `Metal3JogBackend.swift missing required Part 4 symbol: ${requiredM3Token}`
    );
  }

  assert.ok(
    m4BackendSrc.startsWith('#if ARTSS_METAL4_SDK_AVAILABLE')
      && m4BackendSrc.trimEnd().endsWith('}\n#endif')
      && (m4BackendSrc.match(/^#if\b/gm) ?? []).length === 1
      && (m4BackendSrc.match(/^#endif\b/gm) ?? []).length === 1,
    'Metal4JogBackend must be SDK-gated so SDKs without MTL4 declarations can compile the Metal 3 fallback'
  );
  assert.ok(
    buildScriptSrc.includes('MTL4CommandQueue')
      && buildScriptSrc.includes('APP_METAL4_SWIFT_CONDITION')
      && !buildScriptSrc.includes('SWIFT_ACTIVE_COMPILATION_CONDITIONS="${TEST_SWIFT_FLAGS}"')
      && !buildScriptSrc.includes('SWIFT_ACTIVE_COMPILATION_CONDITIONS="${ARCHIVE_SWIFT_FLAGS}"'),
    'Release build script must type-check Metal 4 and scope its condition to the App target'
  );
  assert.ok(
    pbxproj.includes('SWIFT_ACTIVE_COMPILATION_CONDITIONS = "DEBUG $(APP_METAL4_SWIFT_CONDITION)";')
      && pbxproj.includes('SWIFT_ACTIVE_COMPILATION_CONDITIONS = "$(APP_METAL4_SWIFT_CONDITION)";'),
    'Only the App target should receive the SDK-dependent Metal 4 condition'
  );

  for (const requiredM4Token of [
    '@available(iOS 26.0, *)',
    'class Metal4JogBackend: JogRenderBackend',
    'device.supportsFamily(.metal4)',
    'MTL4CommandQueue',
    'makeMTL4CommandQueue()',
    'MTL4CommandBuffer',
    'makeCommandBuffer()',
    'MTL4CommandAllocator',
    'makeCommandAllocator()',
    'allocator.reset()',
    'beginCommandBuffer(allocator: allocator)',
    'MTL4ArgumentTable',
    'MTL4ArgumentTableDescriptor',
    'makeArgumentTable(descriptor:',
    'setArgumentTable(argTable, stages: .fragment)',
    'MTLResidencySet',
    'addResidencySets(',
    'removeAllAllocations()',
    'addAllocations(',
    'MTL4RenderPassDescriptor',
    'barrier(',
    'endCommandBuffer()',
    'waitForDrawable(drawable)',
    'commandQueue.commit([commandBuffer])',
    'signalDrawable(drawable)',
    'signalEvent(',
    'drawable.present()',
    'renderOffscreen(',
  ]) {
    assert.ok(
      m4BackendSrc.includes(requiredM4Token),
      `Metal4JogBackend.swift missing required Part 4 Metal 4 primitive: ${requiredM4Token}`
    );
  }
  assert.ok(
    !m4BackendSrc.includes('afterMinimumDuration') && !m3BackendSrc.includes('afterMinimumDuration'),
    'Metal4JogBackend and Metal3JogBackend must NEVER call present(afterMinimumDuration:) when using CAMetalDisplayLink'
  );

  for (const requiredPipelineM4Token of [
    'MTL4Compiler',
    'MTL4CompilerDescriptor',
    'makeCompiler(descriptor:',
    'MTL4RenderPipelineDescriptor',
    'MTL4LibraryFunctionDescriptor',
    'blendingState = .disabled',
  ]) {
    assert.ok(
      pipelineLibSrc.includes(requiredPipelineM4Token),
      `JogPipelineLibrary.swift missing required Part 4 Metal 4 compiler symbol: ${requiredPipelineM4Token}`
    );
  }

  for (const requiredRendererM4Token of [
    'activeBackendKind: JogBackendKind',
    'setPreferMetal4(',
    'Metal4JogBackend(',
    'Metal3JogBackend(',
    'backend.updateResidency(',
    'backend.encodeAndPresentFrame(',
    'backend.shutdown()',
  ]) {
    assert.ok(
      rendererSrc.includes(requiredRendererM4Token),
      `MetalJogRenderer.swift missing required Part 4 dual-tier wiring token: ${requiredRendererM4Token}`
    );
  }

  const personalizationSrcP4 = stripComments(readText('ios/App/App/DesignSystem/AppShellPersonalizationView.swift'));
  for (const requiredDiagToken of [
    'MetalBackendPreferences',
    'statusDisplayText',
    'Metal 4 (iOS 26+)',
    'preferMetal4',
  ]) {
    assert.ok(
      personalizationSrcP4.includes(requiredDiagToken),
      `AppShellPersonalizationView.swift missing required Part 4 GPU diagnostic token: ${requiredDiagToken}`
    );
  }

  // Register check for all 3 new Part 4 Swift files in all 4 pbxproj sections
  for (const p4File of [
    'JogRenderBackend.swift',
    'Metal3JogBackend.swift',
    'Metal4JogBackend.swift',
  ]) {
    const count = pbxproj.split(p4File).length - 1;
    assert.ok(
      count >= 4,
      `${p4File} must appear in PBXBuildFile, PBXFileReference, PBXGroup, and PBXSourcesBuildPhase (found ${count})`
    );
  }

  // Strict OS 27 deprecated API audit across entire ios/App/ directory
  const forbiddenOs27Re = /\b(MTLStorageMode\.managed|MTKView|displaySyncEnabled)\b|\.storageMode\s*=\s*\.managed\b|\.(mac2|common3)\b/;
  for (const iosFile of [
    ...listFilesRecursive('ios/App/App', ['.swift', '.metal']),
    ...listFilesRecursive('ios/App/AppTests', ['.swift']),
  ]) {
    const iosCode = stripComments(readText(iosFile));
    assert.ok(
      !forbiddenOs27Re.test(iosCode),
      `Forbidden deprecated OS 27 Metal/UIKit API found in ${iosFile}`
    );
  }

  // 9l. Part 5 of 6 — AppTests Expansion (8 Collector MD, Cover PURE/TINTED + EDR, Metal 4 vs Metal 3 Parity < 1e-3, 1,000+ Fuzz & Zero Stubs/Auto Tokens)
  const collectorEditionsP5 = [
    '.crystalFrost',
    '.goldPro',
    '.deepCobalt',
    '.ultraviolet74',
    '.cyberCyan',
    '.acidEmerald',
    '.solarTangerine',
    '.rubyCrimson',
  ];
  for (const editionToken of collectorEditionsP5) {
    assert.ok(
      suite2.includes(editionToken),
      `MetalShaderAuditTests.swift missing Part 5 MiniDiscCollector edition: ${editionToken}`
    );
    assert.ok(
      suite3P3.includes(editionToken),
      `PureWhiteShellAndDecouplingTests.swift missing Part 5 MiniDiscCollector edition: ${editionToken}`
    );
  }

  for (const requiredParityToken of [
    'testMetal4AndMetal3OffscreenParity',
    '@available(iOS 26.0, *)',
    'device.supportsFamily(.metal4)',
    'Metal4JogBackend(',
    'Metal3JogBackend(',
    'metal4Backend.renderOffscreen(',
    'metal3Backend.renderOffscreen(',
    '1e-3',
    'family: .silverCarbon',
    'family: .miniDiscCollector',
    'family: .miniDiscObsidian',
    'SilverCarbon.CustomCover.PURE [EDR=2.0]',
    'SilverCarbon.CustomCover.TINTED [EDR=2.0]',
    'expectWideGamutP3: true',
    'expectEDRLift: true',
  ]) {
    assert.ok(
      suite2.includes(requiredParityToken),
      `MetalShaderAuditTests.swift missing Part 5 parity/cover token: ${requiredParityToken}`
    );
  }

  for (const requiredShellTestToken of [
    '[.silverCarbon, .silkFlow, .miniDiscCollector, .miniDiscObsidian]',
    'MiniDiscCollectorEdition.allCases.count, 8',
    'testZeroAutomotiveSpeedometerTokensAcrossCatalogAndUI',
    '[.hotCue, .autoLoop, .beatJump, .fxMacro]',
    'UIVisualEffectView',
    'AppShellThemePreview',
  ]) {
    assert.ok(
      suite3P3.includes(requiredShellTestToken),
      `PureWhiteShellAndDecouplingTests.swift missing Part 5 token: ${requiredShellTestToken}`
    );
  }

  for (const requiredFuzzP5Token of [
    'testPitchBendDeltaReturnsToZeroWithin150Ms',
    '0..<100',
    '150.0',
    '.pitchBendZeroDetent',
  ]) {
    assert.ok(
      suite1.includes(requiredFuzzP5Token),
      `JogPhysicsFuzzTests.swift missing Part 5 pitch-bend return token: ${requiredFuzzP5Token}`
    );
  }

  const forbiddenPart5TestAutoRe = /\b(km\/h|ECO PRO|SPORT|autoCluster|AutoCluster|autoEcoPro|autoSport|miniDiscNeon|MiniDiscNeonColor|mdSonicCyan)\b|1\/min/;
  for (const appTestRel of listFilesRecursive('ios/App/AppTests', ['.swift'])) {
    const rawTest = readText(appTestRel);
    const cleanTest = stripComments(rawTest);
    assert.ok(
      !forbiddenPart5TestAutoRe.test(rawTest),
      `Part 5 audit: forbidden automotive or legacy collector token found in ${appTestRel}`
    );
    assert.ok(
      !/XCTAssertTrue\s*\(\s*true\s*\)/.test(cleanTest),
      `Part 5 audit: forbidden stub XCTAssertTrue(true) found in ${appTestRel}`
    );
    assert.ok(
      !/\/\/\s*TODO\b/.test(rawTest),
      `Part 5 audit: forbidden TODO marker found in ${appTestRel}`
    );
  }

  // 9m. Part 6 of 6 — Unified Clean Unsigned IPA Script & Two-Stage workflow_run IPA Release Drop
  for (const requiredP6ScriptToken of [
    'BUILD_TS="$(date -u +%Y%m%d%H%M%S)"',
    'BUILD_UUID="$(uuidgen | cut -c1-8 | tr \'[:upper:]\' \'[:lower:]\')"',
    'FULL_GIT_SHA=',
    'SHORT_SHA=',
    'BUILD_FINGERPRINT="${BUILD_TS}-${SHORT_SHA}-${BUILD_UUID}"',
    'build_release_*',
    'CODE_SIGN_ENTITLEMENTS=""',
    'unzip -tq "${IPA_PATH}"',
    'lipo -archs',
    'lipo -info',
    'UIDesignRequiresCompatibility',
    'embedded.mobileprovision',
    'ls -lhT "${IPA_PATH}"',
    'SHA256SUMS.txt',
    'release-manifest.json',
    'IPA_PASSPORT.md',
    '"git_sha"',
    '"short_sha"',
    '"build_timestamp"',
    '"build_uuid"',
    '"cf_bundle_version"',
    '"app_build_fingerprint"',
    '"ipa_filename"',
    '"ipa_sha256"',
    '"ipa_size_bytes"',
    '"metal4_supported"',
    '"device_families"',
    '"tests_passed"',
  ]) {
    assert.ok(
      buildScriptSrc.includes(requiredP6ScriptToken),
      `scripts/build_unsigned_ipa.sh missing required Part 6 token: ${requiredP6ScriptToken}`
    );
  }

  const wfDirP6 = path.resolve(process.cwd(), '.github/workflows');
  const workflowFilesP6 = fs
    .readdirSync(wfDirP6)
    .filter((f) => /\.ya?ml$/i.test(f))
    .sort();
  assert.deepEqual(
    workflowFilesP6,
    ['ci-build-test-ipa.yml', 'release-on-workflow-complete.yml'],
    `Part 6 audit: .github/workflows/ must contain strictly 2 linked workflows, found: ${workflowFilesP6.join(', ')}`
  );

  const ciWfP6 = readText('.github/workflows/ci-build-test-ipa.yml');
  const relWfP6 = readText('.github/workflows/release-on-workflow-complete.yml');
  assert.ok(!ciWfP6.includes('\t'), 'ci-build-test-ipa.yml must contain 0 tab characters');
  assert.ok(!relWfP6.includes('\t'), 'release-on-workflow-complete.yml must contain 0 tab characters');

  for (const requiredCiToken of [
    'name: CI Build Test Unsigned IPA',
    'push:',
    'workflow_dispatch:',
    'runs-on: macos-26',
    'xcodebuild -version',
    'contents: read',
    'npx tsc --noEmit',
    'npx eslint .',
    'npm run build',
    'npm run test:invariants',
    'npx cap sync ios',
    'UIUserInterfaceStyle',
    'CADisableMinimumFrameDurationOnPhone',
    'AppBuildFingerprint',
    'CFBundleVersion',
    'PureWhiteShellHostingController',
    'Metal4JogBackend',
    'JogShaders.metal',
    'PerformancePadBankView',
    './scripts/build_unsigned_ipa.sh',
    'unsigned-ipa-release-drop',
    'release/ios/SHA256SUMS.txt',
    'release/ios/release-manifest.json',
    'release/ios/IPA_PASSPORT.md',
    'GITHUB_STEP_SUMMARY',
  ]) {
    assert.ok(
      ciWfP6.includes(requiredCiToken),
      `.github/workflows/ci-build-test-ipa.yml missing required Part 6 token: ${requiredCiToken}`
    );
  }

  for (const requiredReleaseToken of [
    'name: Release Unsigned IPA on Workflow Complete',
    'workflow_run:',
    'workflows: ["CI Build Test Unsigned IPA"]',
    'types: [completed]',
    'branches: [main]',
    "github.event.workflow_run.conclusion == 'success'",
    'contents: write',
    'actions/download-artifact@v4',
    'unsigned-ipa-release-drop',
    'github.event.workflow_run.id',
    'shasum -a 256 -c SHA256SUMS.txt',
    'github.event.workflow_run.head_sha',
    'unzip -tq',
    '_CodeSignature',
    'embedded\\.mobileprovision',
    'gh release create',
    'IPA_PASSPORT.md',
    'SHA256SUMS.txt',
    'release-manifest.json',
  ]) {
    assert.ok(
      relWfP6.includes(requiredReleaseToken),
      `.github/workflows/release-on-workflow-complete.yml missing required Part 6 token: ${requiredReleaseToken}`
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
