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

  // 2. SceneDelegate.swift (Pure White Studio Light Mode root)
  const sceneDelegate = stripComments(readText('ios/App/App/SceneDelegate.swift'));
  assert.ok(
    sceneDelegate.includes('PureWhiteShellHostingController()'),
    'SceneDelegate must mount PureWhiteShellHostingController()'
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

  // 9c. Stage 2 JogCatalog (strictly 4 families + 7 MiniDisc colors) & Apple Metal TBDR invariants
  const catalogSrc = stripComments(readText('ios/App/App/JogCatalog/JogSkinCatalog.swift'));
  for (const fam of ['case silkFlow', 'case autoCluster', 'case miniDiscNeon', 'case miniDiscObsidian']) {
    assert.ok(catalogSrc.includes(fam), `JogSkinCatalog missing family: ${fam}`);
  }
  for (const neon of [
    'case hotPink',
    'case electricCyan',
    'case acidEmerald',
    'case ultravioletPurple',
    'case solarYellow',
    'case crimsonRed',
    'case tangerineOrange',
  ]) {
    assert.ok(catalogSrc.includes(neon), `JogSkinCatalog missing MiniDisc neon color: ${neon}`);
  }

  const metalFiles = listFilesRecursive('ios/App/App/Rendering', ['.swift', '.metal']);
  for (const rel of metalFiles) {
    const code = stripComments(readText(rel));
    assert.ok(!code.includes('displaySyncEnabled'), `Forbidden macOS-only displaySyncEnabled in ${rel}`);
    assert.ok(!/\bUIGraphics|\bdraw\s*\(\s*_\s+rect|\bCanvas\s*\(/.test(code), `Forbidden CPU jog drawing in ${rel}`);
  }
  const rendererSrc = stripComments(readText('ios/App/App/Rendering/MetalJogRenderer.swift'));
  assert.ok(rendererSrc.includes('storageMode = .memoryless'), 'MetalJogRenderer must use .memoryless MSAA');
  assert.ok(rendererSrc.includes('.multisampleResolve'), 'MetalJogRenderer must use .multisampleResolve');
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
  assert.ok(studioRootSrc.includes('.allowsHitTesting(false)'), 'StudioJogTelemetryOverlay must enforce .allowsHitTesting(false)');
  assert.ok(studioRootSrc.includes('.monospacedDigit()'), 'StudioJogTelemetryOverlay must use .monospacedDigit()');
  assert.ok(studioRootSrc.includes('ECO PRO • READY'), 'AutoCluster overlay must include ECO PRO • READY readout');
  assert.ok(studioRootSrc.includes('SPORT • P'), 'AutoCluster overlay must include SPORT • P readout');

  // 9d. Stage 3 StaticSkinBaker (.private GPU cache) + Full Physical JogShaders.metal
  const bakerSrc = stripComments(readText('ios/App/App/Rendering/StaticSkinBaker.swift'));
  assert.ok(bakerSrc.includes('storageMode = .private'), 'StaticSkinBaker must allocate MTLStorageMode.private textures');
  assert.ok(bakerSrc.includes('didReceiveMemoryWarningNotification'), 'StaticSkinBaker must observe didReceiveMemoryWarningNotification');
  assert.ok(bakerSrc.includes('cachedTexture = nil'), 'StaticSkinBaker must deterministically release previous texture before re-baking');

  assert.ok(rendererSrc.includes('StaticSkinBaker'), 'MetalJogRenderer must integrate StaticSkinBaker');
  assert.ok(rendererSrc.includes('obtainBakedTexture('), 'MetalJogRenderer must call staticSkinBaker.obtainBakedTexture(...)');
  assert.ok(rendererSrc.includes('setFragmentTexture(staticSkinTexture, index: 0)'), 'MetalJogRenderer must bind staticSkinTexture at index 0');
  assert.ok(rendererSrc.includes('setFragmentSamplerState(linearSampler, index: 0)'), 'MetalJogRenderer must bind linearSampler at index 0');
  assert.ok(rendererSrc.includes('setFragmentBuffer(waveformBuffer, offset: 0, index: 1)'), 'MetalJogRenderer must bind waveformBuffer at index 1');

  const shaderSrc = stripComments(readText('ios/App/App/Rendering/Shaders/JogShaders.metal'));
  for (const requiredToken of [
    '0.08f',
    '0.42f',
    'D_GGX_Aniso',
    'G_Smith_Aniso',
    'F_Schlick',
    'seamlessPolarScratchNoise',
    'spectral_zucconi6',
    '1600.0f',
    'n <= 8',
    'applyEDREmissive',
    'evaluateCircularWaveform',
    'evaluateCarbon2x2',
    'jogBakeSilkFlowFragment',
    'jogBakeAutoClusterFragment',
    'jogBakeMiniDiscNeonFragment',
    'jogBakeMiniDiscObsidianFragment',
    'jogSilkFlowFragment',
    'jogAutoClusterFragment',
    'jogMiniDiscNeonFragment',
    'jogMiniDiscObsidianFragment',
    'const half3 pureWhite = half3(1.0h, 1.0h, 1.0h);',
    'return half4(pureWhite, 1.0h);',
  ]) {
    assert.ok(shaderSrc.includes(requiredToken), `JogShaders.metal missing required Stage 3 symbol/constant: ${requiredToken}`);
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

  const suite2 = stripComments(readText('ios/App/AppTests/MetalShaderAuditTests.swift'));
  for (const token of ['default.metallib', 'rgba16Float', 'getBytes', '0.995', '1.05', 'bakePipelineState', 'halfBitsToFloat', 'XCTAssertGreaterThan']) {
    assert.ok(suite2.includes(token), `MetalShaderAuditTests.swift missing Stage 6 assertion token: ${token}`);
  }

  const suite3 = stripComments(readText('ios/App/AppTests/PureWhiteShellAndDecouplingTests.swift'));
  for (const token of ['UIVisualEffectView', 'AppShellThemePreview', '254', '.dark', 'JogSkinCatalog.allFamilies', 'MiniDiscNeonColor.allCases']) {
    assert.ok(suite3.includes(token), `PureWhiteShellAndDecouplingTests.swift missing Stage 6 assertion token: ${token}`);
  }

  const suite4 = stripComments(readText('ios/App/AppTests/PerformanceAndHitchTests.swift'));
  for (const token of [
    'com.artss.djcreator.perf',
    'DualDeckScratchAndSkinSwitch',
    'os_signpost(.animationBegin',
    'os_signpost(.animationEnd',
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

  // 9h. Stage 7 Clean Release Pipeline (scripts/build-unsigned-ipa.sh), Workflow & Cold-Start Pure White Audit
  const buildScriptRel = 'scripts/build-unsigned-ipa.sh';
  const buildScriptAbs = path.resolve(process.cwd(), buildScriptRel);
  const buildScriptSrc = readText(buildScriptRel);
  const buildScriptMode = fs.statSync(buildScriptAbs).mode;
  assert.ok((buildScriptMode & 0o111) !== 0, 'scripts/build-unsigned-ipa.sh must have executable (+x) bit set');
  execFileSync('bash', ['-n', buildScriptAbs], { stdio: 'pipe' });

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
    'CURRENT_PROJECT_VERSION="$CURRENT_PROJECT_VERSION"',
    'APP_BUILD_FINGERPRINT="$APP_BUILD_FINGERPRINT"',
    '_CodeSignature',
    'lipo -archs',
    'x86_64',
    'PlistBuddy',
    'CADisableMinimumFrameDurationOnPhone',
    'default.metallib',
    'jogFullscreenVertex',
    'BUILD_START_EPOCH',
    'shasum -a 256',
    'IPA_PASSPORT.md',
  ]) {
    assert.ok(
      buildScriptSrc.includes(requiredScriptToken),
      `scripts/build-unsigned-ipa.sh missing required Stage 7 token: ${requiredScriptToken}`
    );
  }

  // Cold-start iPhone entry point guarantees: PureWhiteShellHostingController mounted directly, 0 WebView override
  const appPlist = readText('ios/App/App/Info.plist');
  assert.ok(appPlist.includes('<string>$(CURRENT_PROJECT_VERSION)</string>'), 'Info.plist CFBundleVersion must use $(CURRENT_PROJECT_VERSION)');
  assert.ok(appPlist.includes('<string>$(APP_BUILD_FINGERPRINT)</string>'), 'Info.plist AppBuildFingerprint must use $(APP_BUILD_FINGERPRINT)');
  assert.ok(appPlist.includes('<string>Light</string>'), 'Info.plist UIUserInterfaceStyle must be Light');
  assert.ok(appPlist.includes('<string>arm64</string>'), 'Info.plist UIRequiredDeviceCapabilities must require arm64');
  assert.ok(!appPlist.includes('UIMainStoryboardFile'), 'Info.plist must NOT specify legacy UIMainStoryboardFile');

  const sceneDelegateSrc = stripComments(readText('ios/App/App/SceneDelegate.swift'));
  assert.ok(
    sceneDelegateSrc.includes('win.rootViewController = PureWhiteShellHostingController()'),
    'SceneDelegate must mount PureWhiteShellHostingController() as window rootViewController on cold start'
  );
  assert.ok(
    !/\b(MainViewController|CapacitorView|WKWebView)\b/.test(sceneDelegateSrc),
    'SceneDelegate must never mount legacy WebView/Capacitor controllers'
  );

  // Ensure zero read-only SwiftUI EnvironmentValues.backgroundMaterial writes remain anywhere in ios/App/App
  for (const swiftRel of listFilesRecursive('ios/App/App', ['.swift'])) {
    const swiftCode = stripComments(readText(swiftRel));
    assert.ok(
      !swiftCode.includes('\\.backgroundMaterial'),
      `Invalid read-only SwiftUI .environment(\\.backgroundMaterial, ...) found in ${swiftRel}`
    );
  }

  // GitHub Actions macos-26 release workflow checks
  const workflowSrc = readText('.github/workflows/ios-ipa-release.yml');
  for (const requiredWorkflowToken of [
    'runs-on: macos-26',
    'npm run test:invariants',
    'npx cap sync ios',
    'UIUserInterfaceStyle',
    'CADisableMinimumFrameDurationOnPhone',
    'AppBuildFingerprint',
    'PureWhiteShellHostingController',
    './scripts/build-unsigned-ipa.sh',
    'IPA_PASSPORT.md',
    'GITHUB_STEP_SUMMARY',
    'actions/upload-artifact@v4',
  ]) {
    assert.ok(
      workflowSrc.includes(requiredWorkflowToken),
      `.github/workflows/ios-ipa-release.yml missing required Stage 7 token: ${requiredWorkflowToken}`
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
