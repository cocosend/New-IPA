/**
 * ARTSS DJ CREATOR — Step 20.01 (Modernization Step 1 of 15) Invariant Suite
 *
 * Verifies:
 * 1. Canonical `docs/ARCHITECTURE_CONTRACTS.md` manifest + all mandatory sections + `REPO DEPRECATION MAP`.
 * 2. Strict `src/contracts/*.ts` type layer: 0 `: any`, 0 `as any`, 0 `@ts-ignore`, 0 circular imports.
 * 3. Exact numerical invariants in `ARCHITECTURE_LIMITS` & strict `RelativeMediaPath` guards.
 * 4. Hardened `capacitor.config.json`, `index.html`, `vite.config.ts`, and `tsconfig.json`.
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import {
  ARCHITECTURE_LIMITS,
  PHRASE_ARCHETYPE_LABELS,
  asRelativeMediaPath,
  isValidRelativeMediaPath,
} from '../src/contracts';

const ROOT = process.cwd();

function readUtf8(relPath: string): string {
  return fs.readFileSync(path.join(ROOT, relPath), 'utf8');
}

function testArchitectureManifest(): void {
  const manifestPath = path.join(ROOT, 'docs/ARCHITECTURE_CONTRACTS.md');
  assert.ok(fs.existsSync(manifestPath), 'docs/ARCHITECTURE_CONTRACTS.md must exist');

  const md = fs.readFileSync(manifestPath, 'utf8');
  const requiredMarkers = [
    'Single Shared `AudioContext`',
    'Release-Before-Decode',
    'decodeLock',
    'MAX_PINNED_POOL_BYTES',
    'Directory.Data',
    'Capacitor.convertFileSrc',
    'True LR4 Isolator',
    '-3.010299956639812',
    'cancelAndHoldAtTime',
    '-75 dBFS',
    'Zero-Latency',
    'DynamicsCompressorNode',
    '11,025 Hz',
    'ВОКАЛ',
    'ХУК',
    'РАЗГОН',
    'ГРУВ',
    '110 Hz',
    'A Tale of Two Clocks',
    'OffscreenCanvas',
    'ImageBitmap.close()',
    'CREATOR_PRINT',
    'WCAG 2.1 AA',
    '#0A0A0C',
    'Service Worker',
    'REPO DEPRECATION MAP',
    'src/ui/jogPlatterEngine.ts',
    'src/audio/FxSendRack.ts',
    'src/audio/DeckAudioChannel.ts',
    'src/automix/AutoHookSuggester.ts',
    'src/ui/DjReleaseUI.ts',
  ];

  for (const marker of requiredMarkers) {
    assert.ok(
      md.includes(marker),
      `docs/ARCHITECTURE_CONTRACTS.md missing required section/marker: ${marker}`
    );
  }
}

function testContractsHygieneAndAcyclicGraph(): void {
  const contractsDir = path.join(ROOT, 'src/contracts');
  assert.ok(fs.existsSync(contractsDir), 'src/contracts/ directory must exist');

  const expectedFiles = ['audio.ts', 'index.ts', 'mir.ts', 'storage.ts', 'ui.ts'];
  const actualFiles = fs
    .readdirSync(contractsDir)
    .filter((f) => f.endsWith('.ts'))
    .sort();
  assert.deepEqual(actualFiles, expectedFiles, `Unexpected files in src/contracts/: ${actualFiles.join(', ')}`);

  const forbiddenAnyRe = /:\s*any\b|\bas\s+any\b|<any>|@ts-ignore/;
  const importRe = /(?:import|export)\s+(?:type\s+)?(?:[\s\S]*?\s+from\s+)?['"](\.[^'"]+)['"]/g;
  const graph = new Map<string, string[]>();

  for (const file of actualFiles) {
    const abs = path.join(contractsDir, file);
    const raw = fs.readFileSync(abs, 'utf8');
    const codeOnly = raw.replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, '');

    assert.ok(
      !forbiddenAnyRe.test(raw),
      `Forbidden any / @ts-ignore found in src/contracts/${file}`
    );
    assert.ok(
      !/from\s+['"]\.\.\//.test(codeOnly),
      `src/contracts/${file} must not import outside src/contracts/ (zero cross-layer leakage)`
    );

    const deps: string[] = [];
    let match: RegExpExecArray | null;
    while ((match = importRe.exec(codeOnly)) !== null) {
      const spec = match[1];
      if (!spec) continue;
      const target = `${spec.replace(/^\.\//, '')}.ts`;
      assert.ok(
        expectedFiles.includes(target),
        `src/contracts/${file} references unknown contract file: ${target}`
      );
      deps.push(target);
    }
    graph.set(file, deps);
  }

  // DFS cycle detection across src/contracts/*.ts
  const visiting = new Set<string>();
  const visited = new Set<string>();
  const dfs = (node: string, stack: string[]): void => {
    if (visiting.has(node)) {
      assert.fail(`Circular import detected in src/contracts: ${[...stack, node].join(' -> ')}`);
    }
    if (visited.has(node)) return;
    visiting.add(node);
    for (const dep of graph.get(node) ?? []) {
      dfs(dep, [...stack, node]);
    }
    visiting.delete(node);
    visited.add(node);
  };

  for (const file of actualFiles) {
    dfs(file, []);
  }
}

function testArchitectureLimitsAndPathGuards(): void {
  assert.equal(ARCHITECTURE_LIMITS.MAX_AUDIO_CONTEXTS, 1);
  assert.equal(ARCHITECTURE_LIMITS.MAX_PINNED_POOL_BYTES, 32 * 1024 * 1024);
  assert.equal(ARCHITECTURE_LIMITS.LR4_CROSSOVER_HZ.lowMid, 250);
  assert.equal(ARCHITECTURE_LIMITS.LR4_CROSSOVER_HZ.midHigh, 2800);
  assert.equal(ARCHITECTURE_LIMITS.LR4_ISOLATOR_NODES_PER_DECK, 13);
  assert.ok(
    Math.abs(ARCHITECTURE_LIMITS.BUTTERWORTH_Q_DB - -3.010299956639812) < 1e-12,
    `BUTTERWORTH_Q_DB mismatch: ${ARCHITECTURE_LIMITS.BUTTERWORTH_Q_DB}`
  );
  assert.equal(ARCHITECTURE_LIMITS.PHRASE_HPF_HZ, 110);
  assert.equal(ARCHITECTURE_LIMITS.MASTER_PRE_GAIN, 0.5);
  assert.equal(ARCHITECTURE_LIMITS.SOFT_CLIP_KNEE, 0.8);
  assert.equal(ARCHITECTURE_LIMITS.SOFT_CLIP_CEILING, 0.98);
  assert.equal(ARCHITECTURE_LIMITS.QUANTIZER_TICK_MS, 25);
  assert.equal(ARCHITECTURE_LIMITS.QUANTIZER_LOOKAHEAD_MS, 100);
  assert.equal(ARCHITECTURE_LIMITS.LATE_TAP_GRACE_SEC, 0.03);
  assert.equal(ARCHITECTURE_LIMITS.WCAG_MIN_CONTRAST, 4.5);
  assert.equal(ARCHITECTURE_LIMITS.BASE_BG_HEX, '#0A0A0C');

  assert.deepEqual(PHRASE_ARCHETYPE_LABELS, {
    vocal: 'ВОКАЛ',
    hook: 'ХУК',
    riser: 'РАЗГОН',
    groove: 'ГРУВ',
  });

  // RelativeMediaPath strict guard
  assert.equal(isValidRelativeMediaPath('tracks/set-01/demo.wav'), true);
  assert.equal(asRelativeMediaPath('skins/deck-a.jpg'), 'skins/deck-a.jpg');
  for (const bad of [
    '',
    '  ',
    '/tracks/a.wav',
    '../tracks/a.wav',
    'tracks/../a.wav',
    'file:///var/mobile/a.wav',
    'capacitor://localhost/tracks/a.wav',
    'https://example.com/a.wav',
    'data:audio/wav;base64,AAAA',
    'tracks\\a.wav',
  ]) {
    assert.equal(isValidRelativeMediaPath(bad), false, `Expected invalid RelativeMediaPath: ${bad}`);
    assert.throws(() => asRelativeMediaPath(bad), /Invalid RelativeMediaPath/);
  }
}

function testHardenedIosAndBuildConfigs(): void {
  // 1. capacitor.config.json
  const cap = JSON.parse(readUtf8('capacitor.config.json')) as {
    appId?: string;
    appName?: string;
    webDir?: string;
    server?: { hostname?: string; url?: string };
    ios?: {
      scrollEnabled?: boolean;
      allowsLinkPreview?: boolean;
      contentInset?: string;
      backgroundColor?: string;
      preferredContentMode?: string;
      webContentsDebuggingEnabled?: boolean;
    };
  };

  assert.equal(cap.webDir, 'dist', 'capacitor.config.json webDir must be "dist"');
  assert.equal(cap.server?.url, undefined, 'capacitor.config.json must NOT set server.url');
  assert.equal(cap.ios?.scrollEnabled, false, 'ios.scrollEnabled must be false');
  assert.equal(cap.ios?.allowsLinkPreview, false, 'ios.allowsLinkPreview must be false');
  assert.equal(cap.ios?.contentInset, 'never', 'ios.contentInset must be "never"');
  assert.equal(cap.ios?.backgroundColor, '#FFFFFF', 'ios.backgroundColor must be "#FFFFFF"');
  assert.equal(cap.ios?.preferredContentMode, 'mobile', 'ios.preferredContentMode must be "mobile"');

  // 2. index.html
  const html = readUtf8('index.html');
  assert.ok(html.includes('viewport-fit=cover'), 'index.html must include viewport-fit=cover');
  assert.ok(html.includes('maximum-scale=1.0'), 'index.html must include maximum-scale=1.0');
  assert.ok(html.includes('user-scalable=no'), 'index.html must include user-scalable=no');
  assert.ok(html.includes('#0A0A0C'), 'index.html must include #0A0A0C dark boot background');

  // 3. vite.config.ts
  const viteCfg = readUtf8('vite.config.ts');
  assert.ok(viteCfg.includes("base: './'"), "vite.config.ts must set relative base: './'");
  assert.ok(viteCfg.includes("target: 'safari15'"), "vite.config.ts must set build.target: 'safari15'");
  assert.ok(viteCfg.includes("format: 'es'"), "vite.config.ts must keep worker.format: 'es'");
  assert.ok(viteCfg.includes('__BUILD_META__'), 'vite.config.ts must define __BUILD_META__');
  assert.ok(
    viteCfg.includes('CAPACITOR_IOS_BUILD') && viteCfg.includes('DISABLE_PWA'),
    'vite.config.ts must support CAPACITOR_IOS_BUILD=1 / DISABLE_PWA=1 to disable VitePWA on iOS'
  );

  // 4. tsconfig.json
  const tsconfig = JSON.parse(readUtf8('tsconfig.json')) as {
    compilerOptions?: { strict?: boolean };
  };
  assert.equal(tsconfig.compilerOptions?.strict, true, 'tsconfig.json must enable strict: true');
}

function main(): void {
  testArchitectureManifest();
  testContractsHygieneAndAcyclicGraph();
  testArchitectureLimitsAndPathGuards();
  testHardenedIosAndBuildConfigs();
  console.log('ALL_STEP20_01_CONTRACTS_INVARIANTS_PASSED');
}

main();
