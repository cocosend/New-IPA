import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import {
  STRICT_WEBCONTENT_BUDGET_MB,
  computeWebContentMemoryBudget,
} from '../src/audio/DjReleaseEngine';
import {
  SCHEDULER_HIDDEN_LOOKAHEAD_SEC,
  SCHEDULER_LOOKAHEAD_SEC,
} from '../src/audio/LookaheadScheduler';

function readText(relPath: string): string {
  return fs.readFileSync(path.resolve(process.cwd(), relPath), 'utf8');
}

function stripComments(src: string): string {
  return src
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|[^:])\/\/.*$/gm, '$1');
}

function listFilesRecursive(dir: string, exts?: string[]): string[] {
  const out: string[] = [];
  const full = path.resolve(process.cwd(), dir);
  if (!fs.existsSync(full)) return out;
  for (const entry of fs.readdirSync(full, { withFileTypes: true })) {
    const abs = path.join(full, entry.name);
    if (entry.isDirectory()) {
      out.push(...listFilesRecursive(path.relative(process.cwd(), abs), exts));
    } else if (!exts || exts.some((e) => entry.name.endsWith(e))) {
      out.push(path.relative(process.cwd(), abs));
    }
  }
  return out;
}

function directorySizeBytes(relDir: string): number {
  const full = path.resolve(process.cwd(), relDir);
  if (!fs.existsSync(full)) return 0;
  let total = 0;
  for (const entry of fs.readdirSync(full, { withFileTypes: true })) {
    const abs = path.join(full, entry.name);
    if (entry.isDirectory()) {
      total += directorySizeBytes(path.relative(process.cwd(), abs));
    } else {
      total += fs.statSync(abs).size;
    }
  }
  return total;
}

function runMemoryBudgetStressTest(): void {
  // Active CLUB_SWAP background lookahead horizon sanity (480 ms lock-screen spec)
  assert.ok(SCHEDULER_HIDDEN_LOOKAHEAD_SEC >= 0.48, 'Background lookahead horizon must cover >= 480 ms');
  assert.ok(SCHEDULER_LOOKAHEAD_SEC >= 0.1 && SCHEDULER_LOOKAHEAD_SEC <= 0.15, 'Foreground lookahead must be 100-150 ms');

  // Simultaneous Wave 3 worst-case WebContent memory budget
  const budget = computeWebContentMemoryBudget({
    audioBuffersMb: 80.0, // 2 x 40 MB uncompressed 48 kHz WAV in WavBufferPool
    streamingScratchMb: 4.0, // StreamingWavDecoder 4 MB chunk scratch
    analysisBufferMb: 17.66, // 11,025 Hz mono Float32 (~7 min track)
    wsolaMemoryKb: 112, // 2 x WSOLA Key-Lock (56 KB / deck)
    recorderPoolMemoryKb: 564, // 24-bit Set Recorder 8-buffer cyclic pool
    masterAndDelayDspMb: 2.0, // Master Limiter + Dub Delay DSP buffers
    jogSkinsMb: 2.0, // 2 x 512x512 RGBA ImageBitmap
    jogOverlayMb: 0.76, // SharedJogOverlayCache ultra tier
    ambientCanvasMb: 2.51, // scAmbientCanvas DPR 1.0
  });

  console.log(
    `  [BUDGET] total=${budget.totalEstimatedWebContentMb.toFixed(2)} MB / ${budget.strictModeBudgetMb} MB` +
      ` (wav=${budget.audioBuffersMb} scratch=${budget.streamingScratchMb} ana=${budget.analysisBufferMb}` +
      ` dsp=${budget.workletDspMb} skins=${budget.jogSkinsMb} jog=${budget.jogOverlayMb} amb=${budget.ambientCanvasMb})`
  );

  assert.equal(budget.strictModeBudgetMb, STRICT_WEBCONTENT_BUDGET_MB);
  assert.equal(STRICT_WEBCONTENT_BUDGET_MB, 255);
  assert.ok(
    budget.totalEstimatedWebContentMb <= 255.0,
    `Estimated WebContent RAM ${budget.totalEstimatedWebContentMb} MB exceeded 255 MB budget`
  );
  assert.equal(budget.withinStrictBudget, true);

  // Over-budget guard check
  const over = computeWebContentMemoryBudget({
    audioBuffersMb: 240,
    streamingScratchMb: 4,
    analysisBufferMb: 17.66,
    wsolaMemoryKb: 112,
    recorderPoolMemoryKb: 564,
    jogSkinsMb: 2,
    jogOverlayMb: 0.76,
    ambientCanvasMb: 2.51,
  });
  assert.equal(over.withinStrictBudget, false);
}

function runIosConfigAndEntitlementsChecks(): void {
  const infoPlist = readText('ios/App/App/Info.plist');
  assert.ok(
    /<key>UIBackgroundModes<\/key>\s*<array>\s*<string>audio<\/string>\s*<\/array>/.test(infoPlist),
    'Info.plist must enable UIBackgroundModes -> audio'
  );
  assert.ok(
    /<key>CADisableMinimumFrameDurationOnPhone<\/key>\s*<true\/>/.test(infoPlist),
    'Info.plist must enable CADisableMinimumFrameDurationOnPhone'
  );
  assert.ok(
    /<key>UIFileSharingEnabled<\/key>\s*<true\/>/.test(infoPlist),
    'Info.plist must enable UIFileSharingEnabled'
  );
  assert.ok(
    /<key>LSSupportsOpeningDocumentsInPlace<\/key>\s*<true\/>/.test(infoPlist),
    'Info.plist must enable LSSupportsOpeningDocumentsInPlace'
  );
  assert.ok(infoPlist.includes('UIApplicationSceneManifest'), 'Info.plist must declare UIApplicationSceneManifest');
  assert.ok(infoPlist.includes('SceneDelegate'), 'Info.plist must bind SceneDelegate');
  assert.ok(!infoPlist.includes('UISceneStoryboardFile'), 'Info.plist must NOT contain UISceneStoryboardFile');

  const entitlements = readText('ios/App/App/App.entitlements');
  assert.ok(
    /<key>com\.apple\.developer\.kernel\.increased-memory-limit<\/key>\s*<true\/>/.test(entitlements),
    'App.entitlements must enable increased-memory-limit'
  );
  assert.ok(
    /<key>com\.apple\.developer\.kernel\.extended-virtual-addressing<\/key>\s*<true\/>/.test(entitlements),
    'App.entitlements must enable extended-virtual-addressing'
  );

  const pbxproj = readText('ios/App/App.xcodeproj/project.pbxproj');
  assert.ok(pbxproj.includes('App.entitlements'), 'project.pbxproj must reference App.entitlements');
  assert.ok(!/COCOAPODS/i.test(pbxproj), 'project.pbxproj must NOT contain dead COCOAPODS flags');
  const codeSignMatches = pbxproj.match(/CODE_SIGN_ENTITLEMENTS\s*=\s*App\/App\.entitlements;/g) ?? [];
  assert.ok(
    codeSignMatches.length >= 2,
    `CODE_SIGN_ENTITLEMENTS must be bound in both Debug and Release (found ${codeSignMatches.length})`
  );
}

function runCiWorkflowChecks(): void {
  const wfDir = path.resolve(process.cwd(), '.github/workflows');
  const ymlFiles = fs.readdirSync(wfDir).filter((f) => /\.ya?ml$/.test(f)).sort();
  assert.deepEqual(
    ymlFiles,
    ['ci-build-test-ipa.yml', 'release-on-workflow-complete.yml'],
    `Expected strictly 2 linked Part 6 workflows, found: ${ymlFiles.join(', ')}`
  );

  const wf = readText('.github/workflows/ci-build-test-ipa.yml');
  assert.ok(!wf.includes('\t'), 'ci-build-test-ipa.yml must contain 0 tab characters');
  assert.ok(wf.includes('runs-on: macos-26'), 'CI workflow must run on macos-26');
  assert.ok(wf.includes('workflow_dispatch'), 'CI workflow must support manual workflow_dispatch');
  assert.ok(wf.includes('push:'), 'CI workflow must trigger on push to main');
  assert.ok(wf.includes('tsc --noEmit'), 'CI workflow must run tsc --noEmit');
  assert.ok(wf.includes('eslint'), 'CI workflow must run eslint');
  assert.ok(wf.includes('plutil -lint'), 'CI workflow must lint Info.plist and App.entitlements');
  assert.ok(wf.includes('COCOAPODS'), 'CI workflow must guard against dead COCOAPODS flags');
  assert.ok(wf.includes('test:invariants'), 'CI workflow must run test:invariants');
  const buildScript = readText('scripts/build_unsigned_ipa.sh');
  assert.ok(wf.includes('./scripts/build_unsigned_ipa.sh'), 'CI workflow must execute ./scripts/build_unsigned_ipa.sh');
  assert.ok(buildScript.includes('CODE_SIGNING_ALLOWED=NO'), 'Release script must build unsigned app');
  assert.ok(buildScript.includes('Payload'), 'Release script must package Payload/');
  assert.ok(
    buildScript.includes('_unsigned.ipa') && buildScript.includes('SHA256SUMS.txt') && buildScript.includes('release-manifest.json') && wf.includes('IPA_PASSPORT.md'),
    'Release pipeline must emit fresh timestamped *_unsigned.ipa, SHA256SUMS.txt, release-manifest.json, and IPA_PASSPORT.md'
  );
  assert.ok(wf.includes('dist/assets/aistudio'), 'CI workflow must verify dist/assets/aistudio absence');
  assert.ok(wf.includes('ios/App/App/public/assets/aistudio'), 'CI workflow must verify synced public/assets/aistudio absence');

  const releaseWf = readText('.github/workflows/release-on-workflow-complete.yml');
  assert.ok(!releaseWf.includes('\t'), 'release-on-workflow-complete.yml must contain 0 tab characters');
  assert.ok(releaseWf.includes('workflow_run:'), 'Release workflow must trigger strictly via workflow_run');
  assert.ok(releaseWf.includes('shasum -a 256 -c SHA256SUMS.txt'), 'Release workflow must independently verify SHA256SUMS.txt');
  assert.ok(releaseWf.includes('gh release create'), 'Release workflow must publish via gh release create');
}

function runDistAudit(): void {
  const distDir = path.resolve(process.cwd(), 'dist');
  assert.ok(fs.existsSync(distDir), 'dist/ must exist (run npm run build before step18)');
  assert.ok(
    !fs.existsSync(path.join(distDir, 'assets', 'aistudio')),
    'dist/assets/aistudio must NOT exist in production build'
  );

  const distBytes = directorySizeBytes('dist');
  const distMb = distBytes / (1024 * 1024);
  console.log(`  [DIST] total=${distMb.toFixed(2)} MB (${distBytes} bytes)`);
  assert.ok(distBytes <= 5 * 1024 * 1024, `dist/ exceeds 5 MB limit (${distMb.toFixed(2)} MB)`);

  const assetsDir = path.join(distDir, 'assets');
  const assetFiles = fs.readdirSync(assetsDir).sort();
  const requiredBundles = [
    'masterDsp.worklet',
    'wsolaKeyLock.worklet',
    'setRecorder.worklet',
    'analysis.worker',
    'recorder.worker',
    'skin.worker',
    'schedulerClock.worker',
  ];
  for (const prefix of requiredBundles) {
    assert.ok(
      assetFiles.some((f) => f.startsWith(`${prefix}-`) && f.endsWith('.js')),
      `Missing standalone bundle ${prefix}-*.js in dist/assets/`
    );
  }

  for (const f of assetFiles.filter((name) => name.endsWith('.js'))) {
    const content = fs.readFileSync(path.join(assetsDir, f), 'utf8');
    assert.ok(
      !/data:(application|text)\/javascript/i.test(content),
      `Forbidden data: URL JS/Worklet found in dist/assets/${f}`
    );
    assert.ok(
      !/firebase|googleapis\.com\/drive/i.test(content),
      `Forbidden Firebase/Drive reference found in dist/assets/${f}`
    );
  }
}

function runGlobalHygieneAudit(): void {
  const strictDirs = [
    'src/audio',
    'src/core',
    'src/workers',
    'src/platform',
    'src/ui/platform',
    'src/ui/jog',
    'src/ui/skins',
  ];
  const anyTypeRe = /:\s*any\b|\bas\s+any\b|<any>/;
  const todoRe = /\/\/\s*TODO\b/;
  const privateWebKitRe = /\b(_setEnabled|_updateVisibleContentRects|_registerURLSchemeAsSecure)\b/;

  for (const dir of strictDirs) {
    for (const rel of listFilesRecursive(dir, ['.ts'])) {
      const raw = readText(rel);
      const code = stripComments(raw);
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

  for (const rel of [...listFilesRecursive('src', ['.ts', '.css']), ...listFilesRecursive('ios', ['.swift'])]) {
    const raw = readText(rel);
    assert.ok(!privateWebKitRe.test(raw), `Forbidden private WebKit API in ${rel}`);
    if (rel.startsWith('src/') || rel.startsWith('src\\')) {
      assert.ok(!raw.includes('backdrop-filter'), `Forbidden backdrop-filter in ${rel}`);
    }
    if (rel.endsWith('.swift')) {
      assert.ok(!stripComments(raw).includes('.withSecurityScope'), `Forbidden .withSecurityScope in ${rel}`);
    }
  }

  const rafOwners: string[] = [];
  for (const rel of listFilesRecursive('src', ['.ts'])) {
    if (/\brequestAnimationFrame\s*\(/.test(stripComments(readText(rel)))) {
      rafOwners.push(rel.replace(/\\/g, '/'));
    }
  }
  assert.deepEqual(rafOwners, ['src/ui/RenderScheduler.ts']);
}

function main(): void {
  runMemoryBudgetStressTest();
  runIosConfigAndEntitlementsChecks();
  runCiWorkflowChecks();
  runDistAudit();
  runGlobalHygieneAudit();
  console.log('ALL_STEP18_INVARIANTS_PASSED');
}

main();
