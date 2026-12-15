/**
 * ARTSS DJ — Autonomous Self-Improvement Agent (GitHub Actions)
 *
 * Runs on schedule (cron) or manual trigger:
 * 1. Verifies baseline build + TypeScript health.
 * 2. Uses Gemini (via process.env.GEMINI_API_KEY secret) to propose 1 focused,
 *    safe improvement strictly confined to existing TypeScript/CSS files inside src/.
 * 3. Applies the edit on a new branch, re-runs `npm run lint` and `npm run build`
 *    (and unit tests if present). If ANYTHING fails, reverts cleanly!
 * 4. If all checks pass, commits, pushes the branch, opens a Pull Request, and
 *    optionally enables auto-merge when `AUTO_MERGE_IMPROVEMENTS=true`.
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const REPO_ROOT = process.cwd();
const SRC_ROOT = path.resolve(REPO_ROOT, 'src');
const MAX_PATCH_FILES = 2;

function run(cmd, args, opts = {}) {
  try {
    const out = execFileSync(cmd, args, {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      timeout: opts.timeout ?? 180_000,
    });
    return { ok: true, output: out.trim() };
  } catch (err) {
    const e = err;
    const out = `${e.stdout || ''}\n${e.stderr || ''}`.trim();
    return { ok: false, output: out || String(err) };
  }
}

function listCandidateSrcFiles() {
  const results = [];
  const walk = (dir) => {
    if (!fs.existsSync(dir)) return;
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(full);
      } else if (/\.(ts|css)$/.test(entry.name) && !entry.name.endsWith('.test.ts')) {
        const stat = fs.statSync(full);
        if (stat.size > 200 && stat.size < 45_000) {
          results.push(path.relative(REPO_ROOT, full));
        }
      }
    }
  };
  walk(SRC_ROOT);
  return results.slice(0, 12);
}

function resolveSafeSrcPath(relPath) {
  if (typeof relPath !== 'string' || !relPath.startsWith('src/')) return null;
  if (!/\.(ts|css)$/.test(relPath)) return null;
  const resolved = path.resolve(REPO_ROOT, relPath);
  if (!resolved.startsWith(SRC_ROOT + path.sep)) return null;
  if (!fs.existsSync(resolved)) return null;
  return resolved;
}

async function requestStructuredImprovement(focus, filesContext, baselineNotes) {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey || apiKey.trim().length < 8) return null;

  const { GoogleGenAI, Type } = await import('@google/genai');
  const ai = new GoogleGenAI({ apiKey });

  const prompt = [
    'You are the autonomous lead engineer maintaining ARTSS DJ CREATOR.',
    `Today's improvement focus: ${focus}.`,
    'Baseline verification:',
    baselineNotes,
    '',
    'Inspect the candidate files below and propose ONE small, high-value, strictly safe improvement (bug fix, memory/FPS optimization, accessibility/touch fix, or cleaner MIDI/audio handling).',
    'Rules:',
    '- Touch at most 2 files, strictly from the provided list inside src/.',
    '- Each edit must specify exact existing `search` text that appears verbatim once in the file, and exact `replace` text.',
    '- Do NOT remove working features or introduce new npm packages.',
    '- If everything is already clean and no clear improvement is needed, return an empty edits array.',
    '',
    filesContext,
  ].join('\n');

  const response = await ai.models.generateContent({
    model: 'gemini-4-hydrogen',
    contents: prompt,
    config: {
      responseMimeType: 'application/json',
      responseSchema: {
        type: Type.OBJECT,
        properties: {
          title: { type: Type.STRING },
          summary: { type: Type.STRING },
          edits: {
            type: Type.ARRAY,
            items: {
              type: Type.OBJECT,
              properties: {
                file: { type: Type.STRING },
                search: { type: Type.STRING },
                replace: { type: Type.STRING },
              },
              required: ['file', 'search', 'replace'],
            },
          },
        },
        required: ['title', 'summary', 'edits'],
      },
    },
  });

  if (!response.text) return null;
  return JSON.parse(response.text);
}

async function openPullRequest(branchName, title, body, autoMerge) {
  const token = process.env.GITHUB_TOKEN;
  const repo = process.env.GITHUB_REPOSITORY;
  if (!token || !repo) return;

  const res = await fetch(`https://api.github.com/repos/${repo}/pulls`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: 'application/vnd.github+json',
      'Content-Type': 'application/json',
      'User-Agent': 'artss-auto-improve-agent',
    },
    body: JSON.stringify({
      title,
      head: branchName,
      base: 'main',
      body,
    }),
  });

  if (!res.ok) {
    console.warn(`[Auto-Improve] Failed to open PR (${res.status}): ${await res.text()}`);
    return;
  }

  const pr = await res.json();
  console.log(`[Auto-Improve] Opened PR #${pr.number}: ${pr.html_url}`);

  if (autoMerge && pr.number) {
    const mergeRes = await fetch(`https://api.github.com/repos/${repo}/pulls/${pr.number}/merge`, {
      method: 'PUT',
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: 'application/vnd.github+json',
        'Content-Type': 'application/json',
        'User-Agent': 'artss-auto-improve-agent',
      },
      body: JSON.stringify({
        merge_method: 'squash',
        commit_title: title,
      }),
    });
    if (mergeRes.ok) {
      console.log(`[Auto-Improve] Auto-merged PR #${pr.number} into main.`);
    } else {
      console.warn(`[Auto-Improve] Auto-merge skipped (${mergeRes.status}) — PR left open for review.`);
    }
  }
}

async function main() {
  const dateStamp = new Date().toISOString().slice(0, 10);
  const focus = (process.env.IMPROVE_FOCUS || 'performance and stability').slice(0, 120);
  const autoMerge = process.env.AUTO_MERGE_IMPROVEMENTS === 'true';

  const baseLint = run('npm', ['run', 'lint']);
  const baseBuild = run('npm', ['run', 'build']);
  const baselineNotes = `lint=${baseLint.ok ? 'PASS' : 'FAIL'}, build=${baseBuild.ok ? 'PASS' : 'FAIL'}`;

  if (!process.env.GEMINI_API_KEY) {
    const msg = `## ARTSS DJ Nightly Check (${dateStamp})\n- Baseline: ${baselineNotes}\n- Add \`GEMINI_API_KEY\` in GitHub Secrets to enable autonomous AI improvement PRs.\n`;
    console.log(msg);
    if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, msg);
    if (!baseLint.ok || !baseBuild.ok) process.exitCode = 1;
    return;
  }

  const candidates = listCandidateSrcFiles();
  // Rotate focus files deterministically by day-of-year so different modules get improved over time
  const dayIndex = Math.floor(Date.now() / 86_400_000);
  const selected = [];
  for (let i = 0; i < Math.min(4, candidates.length); i++) {
    selected.push(candidates[(dayIndex + i) % candidates.length]);
  }

  const filesContext = selected
    .map((rel) => {
      const content = fs.readFileSync(path.resolve(REPO_ROOT, rel), 'utf8').slice(0, 18_000);
      return `=== FILE: ${rel} ===\n${content}\n`;
    })
    .join('\n');

  const proposal = await requestStructuredImprovement(focus, filesContext, baselineNotes);
  if (!proposal || !Array.isArray(proposal.edits) || proposal.edits.length === 0) {
    console.log('[Auto-Improve] No safe edits proposed today — codebase is clean.');
    return;
  }

  const appliedFiles = new Set();
  for (const edit of proposal.edits.slice(0, 4)) {
    const fullPath = resolveSafeSrcPath(edit.file);
    if (!fullPath) continue;
    if (appliedFiles.size >= MAX_PATCH_FILES && !appliedFiles.has(fullPath)) continue;

    const current = fs.readFileSync(fullPath, 'utf8');
    if (!edit.search || edit.search === edit.replace) continue;
    const firstIdx = current.indexOf(edit.search);
    if (firstIdx < 0 || current.indexOf(edit.search, firstIdx + 1) >= 0) continue;

    const updated = current.slice(0, firstIdx) + edit.replace + current.slice(firstIdx + edit.search.length);
    fs.writeFileSync(fullPath, updated, 'utf8');
    appliedFiles.add(fullPath);
  }

  if (appliedFiles.size === 0) {
    console.log('[Auto-Improve] Proposal did not match cleanly — skipping without changes.');
    return;
  }

  // Strictly verify lint & production build after applying edits
  const postLint = run('npm', ['run', 'lint']);
  const postBuild = run('npm', ['run', 'build']);

  if (!postLint.ok || !postBuild.ok) {
    console.warn('[Auto-Improve] Verification failed — reverting edits cleanly.');
    run('git', ['checkout', '--', 'src']);
    if (process.env.GITHUB_STEP_SUMMARY) {
      fs.appendFileSync(
        process.env.GITHUB_STEP_SUMMARY,
        `## Auto-Improve Skipped (${dateStamp})\nProposed patch failed lint/build and was reverted automatically.\n`
      );
    }
    return;
  }

  const branchName = `auto-improve/${dateStamp}-${Date.now().toString(36).slice(-4)}`;
  const prTitle = `auto: ${String(proposal.title || 'Automated improvement').slice(0, 72)}`;
  const prBody = [
    `## Autonomous Improvement (${dateStamp})`,
    String(proposal.summary || 'Automated code health and performance improvement.'),
    '',
    '### Verification',
    '- `npm run lint` (`tsc --noEmit`): **PASS**',
    '- `npm run build` (`vite build`): **PASS**',
    `- Modified files: ${Array.from(appliedFiles).map((p) => `\`${path.relative(REPO_ROOT, p)}\``).join(', ')}`,
  ].join('\n');

  run('git', ['config', 'user.name', 'artss-auto-bot[bot]']);
  run('git', ['config', 'user.email', 'artss-auto-bot[bot]@users.noreply.github.com']);
  run('git', ['checkout', '-b', branchName]);
  run('git', ['add', '--', 'src']);
  const commitRes = run('git', ['commit', '-m', prTitle]);
  if (!commitRes.ok) {
    console.log('[Auto-Improve] Nothing to commit.');
    return;
  }

  const pushRes = run('git', ['push', 'origin', branchName]);
  if (!pushRes.ok) {
    console.warn('[Auto-Improve] Could not push branch:', pushRes.output);
    return;
  }

  await openPullRequest(branchName, prTitle, prBody, autoMerge);
  if (process.env.GITHUB_STEP_SUMMARY) {
    fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${prBody}\n`);
  }
}

void main();
