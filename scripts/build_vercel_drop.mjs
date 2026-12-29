#!/usr/bin/env node
/**
 * Builds an isolated, self-contained Vercel release drop under `releases/vercel/`.
 * Never touches `ios/`, `release/ios/`, or `releases/aistudio/`.
 */
import { execSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = process.cwd();
const OUT_DIR = path.join(ROOT, 'releases', 'vercel');
const DIST_SRC = path.join(ROOT, 'dist');
const DIST_DST = path.join(OUT_DIR, 'dist');

const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));

if (!fs.existsSync(DIST_SRC)) {
  execSync('npm run build', { cwd: ROOT, stdio: 'inherit' });
}

fs.mkdirSync(OUT_DIR, { recursive: true });
fs.rmSync(DIST_DST, { recursive: true, force: true });
fs.cpSync(DIST_SRC, DIST_DST, { recursive: true });
fs.copyFileSync(path.join(ROOT, 'vercel.json'), path.join(OUT_DIR, 'vercel.json'));

let gitSha = 'unknown';
try {
  gitSha = execSync('git rev-parse --short HEAD', { cwd: ROOT, encoding: 'utf8' }).trim();
} catch {
  // ignore
}

const info = {
  channel: 'vercel',
  version: pkg.version,
  gitSha,
  generatedAt: new Date().toISOString(),
  outputDirectory: 'dist',
};
fs.writeFileSync(path.join(OUT_DIR, 'RELEASE_INFO.json'), JSON.stringify(info, null, 2) + '\n');
console.log(`[release:vercel] Ready at ${path.relative(ROOT, OUT_DIR)} (v${pkg.version}, ${gitSha})`);
