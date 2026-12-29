#!/usr/bin/env node
/**
 * Builds a clean, 100% conflict-free Google AI Studio Gemini web-only drop under `releases/aistudio/`.
 *
 * Eliminates every known GitHub -> Google AI Studio Build conflict:
 *  - Excludes `ios/`, `public/assets/aistudio/` (85 MB), `bun.lock`, `capacitor*`, `.github/`, `firebase*`.
 *  - Emits standard Vite 6 + TypeScript 5.8 `package.json` (no Bun / TS 7 / Vite 8 / PWA SW conflicts).
 *  - Emits clean `vite.config.ts` with `base: '/'`.
 */
import { execSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = process.cwd();
const OUT_DIR = path.join(ROOT, 'releases', 'aistudio');
const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));

fs.mkdirSync(OUT_DIR, { recursive: true });

for (const cleanTarget of ['src', 'public', 'dist', 'index.html', 'tsconfig.json', 'types.d.ts', 'vite.config.ts', 'package.json']) {
  fs.rmSync(path.join(OUT_DIR, cleanTarget), { recursive: true, force: true });
}

// Copy web source tree
fs.cpSync(path.join(ROOT, 'src'), path.join(OUT_DIR, 'src'), { recursive: true });
fs.copyFileSync(path.join(ROOT, 'index.html'), path.join(OUT_DIR, 'index.html'));
if (fs.existsSync(path.join(ROOT, 'tsconfig.json'))) {
  fs.copyFileSync(path.join(ROOT, 'tsconfig.json'), path.join(OUT_DIR, 'tsconfig.json'));
}
if (fs.existsSync(path.join(ROOT, 'types.d.ts'))) {
  fs.copyFileSync(path.join(ROOT, 'types.d.ts'), path.join(OUT_DIR, 'types.d.ts'));
}

// Copy strictly lightweight web public assets (skins + icons + manifest), NEVER public/assets/aistudio
const pubDst = path.join(OUT_DIR, 'public');
fs.mkdirSync(pubDst, { recursive: true });
const pubSrc = path.join(ROOT, 'public');
if (fs.existsSync(pubSrc)) {
  for (const entry of fs.readdirSync(pubSrc, { withFileTypes: true })) {
    if (entry.name === 'assets') continue;
    const srcPath = path.join(pubSrc, entry.name);
    const dstPath = path.join(pubDst, entry.name);
    fs.cpSync(srcPath, dstPath, { recursive: true });
  }
}

let gitSha = 'unknown';
try {
  gitSha = execSync('git rev-parse --short HEAD', { cwd: ROOT, encoding: 'utf8' }).trim();
} catch {
  // ignore
}

// Clean, standard Vite 6 + TS 5 package.json compatible with Google AI Studio Gemini Build
const aiStudioPkg = {
  name: 'artss-dj-creator-aistudio',
  private: true,
  version: pkg.version,
  type: 'module',
  scripts: {
    dev: 'vite --port=3000 --host=0.0.0.0',
    build: 'vite build',
    preview: 'vite preview --port=3000 --host=0.0.0.0',
  },
  devDependencies: {
    typescript: '^5.8.3',
    vite: '^6.3.5',
  },
};
fs.writeFileSync(path.join(OUT_DIR, 'package.json'), JSON.stringify(aiStudioPkg, null, 2) + '\n');

// Clean, standard vite.config.ts with base: '/' and __BUILD_META__
const viteCfg = `import { defineConfig } from 'vite';

export default defineConfig({
  base: '/',
  define: {
    __BUILD_META__: JSON.stringify({
      version: ${JSON.stringify(pkg.version)},
      commit: ${JSON.stringify(gitSha)},
      channel: 'aistudio',
      builtAt: ${JSON.stringify(new Date().toISOString())},
    }),
  },
  build: {
    outDir: 'dist',
    target: 'es2022',
    sourcemap: false,
  },
});
`;
fs.writeFileSync(path.join(OUT_DIR, 'vite.config.ts'), viteCfg);

const info = {
  channel: 'aistudio',
  version: pkg.version,
  gitSha,
  generatedAt: new Date().toISOString(),
  excluded: ['ios/', 'public/assets/aistudio/', 'bun.lock', 'capacitor.config.json', '.github/'],
};
fs.writeFileSync(path.join(OUT_DIR, 'RELEASE_INFO.json'), JSON.stringify(info, null, 2) + '\n');

console.log(`[release:aistudio] Ready at ${path.relative(ROOT, OUT_DIR)} (v${pkg.version}, ${gitSha})`);
