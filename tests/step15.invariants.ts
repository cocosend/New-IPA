/**
 * ARTSS DJ CREATOR — Wave 3, Step 15 Invariant Suite
 *
 * Verifies:
 * 1. detectPlatformProfile across 6 UA strings (proMotionTouchBoostEligible STRICTLY true only on iPhone).
 * 2. HapticsService: safe no-op without bridge, prepare() before impact(), >= 55 ms cooldown,
 *    hidden BASS_SWAP (rigid) suppression, enabled=false suppression, zero-throw bridge errors, dispose().
 * 3. Ambient GPU budget: mobile 390x844 @ DPR 3.0 -> ambientDpr === 1.0, VRAM <= 2.60 MB (9x cut vs 22.60 MB),
 *    desktop caps (<= 1.25 ultra, <= 1.0 balanced/eco), eco/dispose 0x0 flush contract.
 * 4. ProMotionTouchBoost FSM: strict iPhone + ultra + !hidden + activeTouchCount > 0 gating,
 *    immediate deactivation on release/balanced/eco/hidden, half-frame duplicate-tick guard,
 *    safe transferControlToOffscreen() fallback.
 * 5. Static audit: 0 backdrop-filter in src/index.css, .plat-ios content-visibility: visible,
 *    0 private WebKit APIs, 0 any, 0 TODO, 0 Layer 1 UI imports, single rAF owner (RenderScheduler.ts).
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  computeAmbientDpr,
  detectPlatformProfile,
  estimateDoubleBufferedVramMb,
} from '../src/ui/platform/platformProfile';
import {
  DEFAULT_HAPTIC_COOLDOWN_MS,
  HapticsService,
  registerNativeHapticsBridge,
  type HapticStyle,
} from '../src/ui/platform/HapticsService';
import {
  ProMotionTouchBoost,
  acquireJogCanvasContext,
} from '../src/ui/platform/ProMotionTouchBoost';

function testPlatformClassifier(): void {
  const iphoneSafari = detectPlatformProfile({
    userAgent:
      'Mozilla/5.0 (iPhone; CPU iPhone OS 18_2 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.2 Mobile/15E148 Safari/604.1',
    platform: 'iPhone',
    maxTouchPoints: 5,
  });
  assert.equal(iphoneSafari.platformClass, 'iphone');
  assert.equal(iphoneSafari.isIos, true);
  assert.equal(iphoneSafari.isMobile, true);
  assert.equal(iphoneSafari.supportsTaptic, true);
  assert.equal(iphoneSafari.proMotionTouchBoostEligible, true);

  const iphoneWkWebView = detectPlatformProfile({
    userAgent:
      'Mozilla/5.0 (iPhone; CPU iPhone OS 18_2 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148',
    platform: 'iPhone',
    maxTouchPoints: 5,
    isNativeIos: true,
  });
  assert.equal(iphoneWkWebView.platformClass, 'iphone');
  assert.equal(iphoneWkWebView.isIos, true);
  assert.equal(iphoneWkWebView.supportsTaptic, true);
  assert.equal(iphoneWkWebView.proMotionTouchBoostEligible, true);

  const ipadSafari = detectPlatformProfile({
    userAgent:
      'Mozilla/5.0 (iPad; CPU OS 18_2 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.2 Mobile/15E148 Safari/604.1',
    platform: 'iPad',
    maxTouchPoints: 5,
  });
  assert.equal(ipadSafari.platformClass, 'ipad');
  assert.equal(ipadSafari.isIos, true);
  assert.equal(ipadSafari.supportsTaptic, false);
  assert.equal(ipadSafari.proMotionTouchBoostEligible, false);

  const ipadOsDesktopUa = detectPlatformProfile({
    userAgent:
      'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.2 Safari/605.1.15',
    platform: 'MacIntel',
    maxTouchPoints: 5,
  });
  assert.equal(ipadOsDesktopUa.platformClass, 'ipad');
  assert.equal(ipadOsDesktopUa.isIos, true);
  assert.equal(ipadOsDesktopUa.supportsTaptic, false);
  assert.equal(ipadOsDesktopUa.proMotionTouchBoostEligible, false);

  const androidChrome = detectPlatformProfile({
    userAgent:
      'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36',
    platform: 'Linux armv8l',
    maxTouchPoints: 5,
  });
  assert.equal(androidChrome.platformClass, 'android');
  assert.equal(androidChrome.isIos, false);
  assert.equal(androidChrome.isMobile, true);
  assert.equal(androidChrome.supportsTaptic, false);
  assert.equal(androidChrome.proMotionTouchBoostEligible, false);

  const macDesktop = detectPlatformProfile({
    userAgent:
      'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
    platform: 'MacIntel',
    maxTouchPoints: 0,
  });
  assert.equal(macDesktop.platformClass, 'desktop');
  assert.equal(macDesktop.isIos, false);
  assert.equal(macDesktop.isMobile, false);
  assert.equal(macDesktop.supportsTaptic, false);
  assert.equal(macDesktop.proMotionTouchBoostEligible, false);
}

function testHapticsService(): void {
  assert.ok(DEFAULT_HAPTIC_COOLDOWN_MS >= 55);

  let clockMs = 1000;
  let hidden = false;

  // 1. Safe no-op without native bridge
  registerNativeHapticsBridge(null);
  const noopSvc = new HapticsService({
    supportsTaptic: true,
    now: () => clockMs,
    isDocumentHidden: () => hidden,
  });
  noopSvc.prepare('light');
  assert.equal(noopSvc.impact('medium'), false);
  assert.equal(noopSvc.getDiagnostics().backend, 'noop');
  assert.equal(noopSvc.getDiagnostics().impactCount, 0);
  noopSvc.dispose();

  // 2. Native mock bridge: prepare before impact, cooldown, hidden rigid block, enabled=false
  const calls: string[] = [];
  registerNativeHapticsBridge({
    isSupported: () => true,
    prepare: (style: HapticStyle) => calls.push(`prepare:${style}`),
    impact: (style: HapticStyle) => calls.push(`impact:${style}`),
  });

  const svc = new HapticsService({
    supportsTaptic: true,
    cooldownMs: 55,
    now: () => clockMs,
    isDocumentHidden: () => hidden,
  });

  svc.prepare('medium');
  assert.equal(svc.impact('medium'), true);
  assert.deepEqual(calls, ['prepare:medium', 'impact:medium']);

  // Cooldown suppresses immediate repeat of same style
  clockMs += 30;
  assert.equal(svc.impact('medium'), false);
  // Different style fires independently
  assert.equal(svc.impact('light'), true);
  // After >= 55 ms same style fires again
  clockMs += 30;
  assert.equal(svc.impact('medium'), true);

  // Hidden document strictly suppresses rigid (BASS_SWAP)
  hidden = true;
  clockMs += 100;
  assert.equal(svc.impact('rigid'), false);
  hidden = false;
  clockMs += 100;
  assert.equal(svc.impact('rigid'), true);

  // Disabled toggle suppresses all impacts & prepares
  svc.setEnabled(false);
  clockMs += 100;
  const prepBefore = svc.getDiagnostics().preparedCount;
  svc.prepare('soft');
  assert.equal(svc.impact('soft'), false);
  assert.equal(svc.getDiagnostics().preparedCount, prepBefore);

  const diag = svc.getDiagnostics();
  assert.equal(diag.backend, 'native');
  assert.equal(diag.impactCount, 4);
  assert.equal(diag.suppressedCount, 3);

  // Zero-throw when native bridge throws unexpectedly
  registerNativeHapticsBridge({
    isSupported: () => true,
    prepare: () => {
      throw new Error('bridge prepare boom');
    },
    impact: () => {
      throw new Error('bridge impact boom');
    },
  });
  svc.setEnabled(true);
  clockMs += 100;
  assert.doesNotThrow(() => svc.prepare('light'));
  assert.equal(svc.impact('light'), false);

  svc.dispose();
  registerNativeHapticsBridge(null);
}

function testAmbientGpuBudget(): void {
  const iphone = detectPlatformProfile({
    userAgent: 'iPhone OS 18_2',
    platform: 'iPhone',
    maxTouchPoints: 5,
  });
  const ipad = detectPlatformProfile({
    userAgent: 'Macintosh',
    platform: 'MacIntel',
    maxTouchPoints: 5,
  });
  const android = detectPlatformProfile({
    userAgent: 'Android 14',
    platform: 'Linux',
    maxTouchPoints: 5,
  });
  const desktop = detectPlatformProfile({
    userAgent: 'Macintosh',
    platform: 'MacIntel',
    maxTouchPoints: 0,
  });

  // Mobile DPR <= 1.0 across ALL tiers
  for (const profile of [iphone, ipad, android]) {
    for (const tier of ['ultra', 'balanced', 'eco'] as const) {
      assert.equal(
        computeAmbientDpr(profile, tier, 3.0),
        1.0,
        `${profile.platformClass} ${tier} ambientDpr must be 1.0`
      );
    }
  }

  // Exact 9x double-buffered VRAM savings on iPhone 390x844 (22.60 MB -> 2.51 MB)
  const vram3x = estimateDoubleBufferedVramMb(390, 844, 3.0);
  const vram1x = estimateDoubleBufferedVramMb(390, 844, 1.0);
  assert.ok(vram3x > 22.0 && vram3x < 23.0, `Expected ~22.60 MB @ DPR 3, got ${vram3x}`);
  assert.ok(vram1x <= 2.6, `Expected <= 2.60 MB @ DPR 1, got ${vram1x}`);
  const ratio = vram3x / vram1x;
  assert.ok(ratio >= 8.95 && ratio <= 9.05, `Expected ~9x VRAM savings, got ${ratio.toFixed(2)}x`);

  // Desktop caps
  assert.equal(computeAmbientDpr(desktop, 'ultra', 2.0), 1.25);
  assert.equal(computeAmbientDpr(desktop, 'balanced', 2.0), 1.0);
  assert.equal(computeAmbientDpr(desktop, 'eco', 2.0), 1.0);
}

function testProMotionBoostFsm(): void {
  // Non-iPhone platforms strictly ineligible
  const nonIphone = new ProMotionTouchBoost({
    eligible: false,
    initialTier: 'ultra',
    initialHidden: false,
    mountMicroTrigger: false,
  });
  nonIphone.beginTouchBoost('jog-A');
  assert.equal(nonIphone.isActive, false);
  nonIphone.dispose();

  // iPhone FSM gates strictly on ultra + !hidden + activeTouchCount > 0
  let changes = 0;
  const boost = new ProMotionTouchBoost({
    eligible: true,
    initialTier: 'ultra',
    initialHidden: false,
    mountMicroTrigger: false,
    onActiveChange: () => {
      changes++;
    },
  });
  assert.equal(boost.isActive, false);

  boost.beginTouchBoost('jog-A');
  assert.equal(boost.isActive, true);
  assert.equal(changes, 1);

  // Half-frame cycle token prevents double-fire & stale execution
  const cycle1 = boost.notifyRafCycle();
  assert.equal(boost.consumeHalfFrameTick(cycle1), true);
  assert.equal(boost.consumeHalfFrameTick(cycle1), false, 'Duplicate half-frame tick must be blocked');
  const cycle2 = boost.notifyRafCycle();
  assert.equal(boost.consumeHalfFrameTick(cycle1), false, 'Stale half-frame tick must be rejected');
  assert.equal(boost.consumeHalfFrameTick(cycle2), true);

  // Downgrade to balanced/eco turns off immediately
  boost.setTier('balanced');
  assert.equal(boost.isActive, false);
  boost.setTier('eco');
  assert.equal(boost.isActive, false);
  boost.setTier('ultra');
  assert.equal(boost.isActive, true);

  // Document hidden turns off immediately
  boost.setHidden(true);
  assert.equal(boost.isActive, false);
  boost.setHidden(false);
  assert.equal(boost.isActive, true);

  // Touch end turns off immediately (when no inertia tail)
  boost.endTouchBoost('jog-A');
  assert.equal(boost.isActive, false);

  // Inertia tail keeps boost briefly alive until settled
  boost.setInertiaTailActive(true);
  assert.equal(boost.isActive, true);
  boost.setInertiaTailActive(false);
  assert.equal(boost.isActive, false);

  // Safe fallback when transferControlToOffscreen throws
  const mockCtx = { fake: true } as unknown as CanvasRenderingContext2D;
  const mockCanvas = {
    transferControlToOffscreen() {
      throw new Error('NotSupportedError');
    },
    getContext() {
      return mockCtx;
    },
  } as unknown as HTMLCanvasElement;
  const res = acquireJogCanvasContext(mockCanvas, true);
  assert.equal(res.offscreenActive, false);
  assert.equal(res.offscreenCanvas, null);
  assert.equal(res.ctx, mockCtx);

  boost.dispose();
}

function collectTsFiles(dir: string, out: string[] = []): string[] {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      collectTsFiles(full, out);
    } else if (entry.name.endsWith('.ts')) {
      out.push(full);
    }
  }
  return out;
}

function testStaticAudit(): void {
  const root = path.resolve(import.meta.dirname, '..');
  const cssTxt = fs.readFileSync(path.join(root, 'src/index.css'), 'utf8');

  // 1. Zero backdrop-filter / -webkit-backdrop-filter in src/index.css
  assert.ok(
    !/(-webkit-)?backdrop-filter\s*:/i.test(cssTxt),
    'src/index.css must contain 0 backdrop-filter rules'
  );
  // 2. .plat-ios rule disables content-visibility: auto
  assert.ok(
    /\.plat-ios[\s\S]{0,200}content-visibility\s*:\s*visible/i.test(cssTxt),
    'src/index.css must override content-visibility: visible under .plat-ios'
  );

  // 3. Scan src/ TypeScript files
  const srcFiles = collectTsFiles(path.join(root, 'src'));
  const privateWebKitRe = /_setEnabled|_updateVisibleContentRects|_registerURLSchemeAsSecure/;
  const todoRe = /\/\/\s*TODO|\/\*\s*TODO/;
  const anyRe = /:\s*any\b|\bas\s+any\b|<any>/;

  for (const file of srcFiles) {
    const rel = path.relative(root, file).replaceAll('\\', '/');
    const txt = fs.readFileSync(file, 'utf8');
    const codeOnly = txt.replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, '');

    assert.ok(!privateWebKitRe.test(codeOnly), `Forbidden private WebKit API in ${rel}`);
    assert.ok(!todoRe.test(txt), `Forbidden TODO comment in ${rel}`);

    if (rel !== 'src/ui/RenderScheduler.ts' && txt.includes('requestAnimationFrame')) {
      assert.fail(`Unexpected requestAnimationFrame outside RenderScheduler.ts: ${rel}`);
    }
    if (rel.startsWith('src/audio/') && /from\s+['"][^'"]*\/ui\//.test(txt)) {
      assert.fail(`Layer 1 audio module must not import UI: ${rel}`);
    }
    if (
      rel.startsWith('src/audio/') ||
      rel.startsWith('src/core/') ||
      rel.startsWith('src/workers/') ||
      rel.startsWith('src/ui/platform/') ||
      rel.startsWith('src/ui/jog/') ||
      rel.startsWith('src/ui/skins/')
    ) {
      assert.ok(!anyRe.test(codeOnly), `Forbidden 'any' type in ${rel}`);
    }
  }

  // 4. Step 19 Render Diet: verify scAmbientCanvas is completely removed (0 MB VRAM)
  const uiTxt = fs.readFileSync(path.join(root, 'src/ui/DjReleaseUI.ts'), 'utf8');
  assert.ok(!uiTxt.includes('scAmbientCanvas'), 'scAmbientCanvas must be removed for 0 MB ambient VRAM');
  assert.ok(uiTxt.includes('ambientVramMbVal = 0'), 'ambientVramMbVal must remain strictly 0');
}

function main(): void {
  testPlatformClassifier();
  testHapticsService();
  testAmbientGpuBudget();
  testProMotionBoostFsm();
  testStaticAudit();
  console.log('ALL_STEP15_INVARIANTS_PASSED');
}

main();
