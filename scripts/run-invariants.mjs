import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const SUITES = [
  'step2',
  'step3',
  'step5',
  'step6',
  'step7',
  'step8',
  'step9',
  'step10',
  'step11',
  'step12',
  'step13',
  'step14',
  'step15',
  'step16',
  'step17',
  'step18',
  'step19',
  'step20_01_contracts',
  'step20_02_storage_memory',
  'step20_03_audio_context_host',
  'step20_04_lr4_isolator',
  'step20_05_dual_deck_engine',
  'step20_06_quantize_scheduler',
  'step20_07_master_phrase_bus',
  'step20_08_mir_phrase_engine',
  'step20_09_canvas_engine',
  'step20_10_theme_artwork',
  'step20_11_multitouch_haptics',
  'step20_12_phrase_pads',
];

const root = process.cwd();
const localEsbuild = path.join(
  root,
  'node_modules',
  '.bin',
  process.platform === 'win32' ? 'esbuild.cmd' : 'esbuild'
);
const esbuildBin = fs.existsSync(localEsbuild) ? localEsbuild : 'npx';
const esbuildPrefix = fs.existsSync(localEsbuild) ? [] : ['esbuild'];

let passed = 0;

for (const suite of SUITES) {
  const entry = path.join('tests', `${suite}.invariants.ts`);
  const tmpOut = path.join('tests', `.${suite}.tmp.mjs`);

  if (!fs.existsSync(path.resolve(root, entry))) {
    console.error(`[FAIL] Missing suite file: ${entry}`);
    process.exit(1);
  }

  try {
    const buildRes = spawnSync(
      esbuildBin,
      [
        ...esbuildPrefix,
        entry,
        '--bundle',
        '--platform=node',
        '--format=esm',
        `--outfile=${tmpOut}`,
        '--log-level=error',
      ],
      { cwd: root, stdio: 'inherit', shell: process.platform === 'win32' }
    );
    if (buildRes.status !== 0) {
      console.error(`[FAIL] Build failed for ${suite}`);
      process.exit(buildRes.status ?? 1);
    }

    const runRes = spawnSync(process.execPath, [tmpOut], {
      cwd: root,
      encoding: 'utf8',
    });
    if (runRes.stdout) process.stdout.write(runRes.stdout);
    if (runRes.stderr) process.stderr.write(runRes.stderr);

    const expectedToken = `ALL_${suite.toUpperCase()}_INVARIANTS_PASSED`;
    if (runRes.status !== 0 || !(runRes.stdout || '').includes(expectedToken)) {
      console.error(`[FAIL] Suite ${suite} did not emit ${expectedToken}`);
      process.exit(runRes.status || 1);
    }

    passed += 1;
    console.log(`[PASS] ${suite} (${expectedToken})`);
  } finally {
    const absTmp = path.resolve(root, tmpOut);
    if (fs.existsSync(absTmp)) {
      fs.rmSync(absTmp, { force: true });
    }
  }
}

console.log(`ALL_${passed}_OF_${SUITES.length}_INVARIANT_SUITES_PASSED`);
