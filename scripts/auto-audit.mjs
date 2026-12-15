/**
 * ARTSS DJ — Autonomous Nightly Build, Security & Improvement Audit
 * Runs inside GitHub Actions (.github/workflows/auto-improve.yml).
 * Uses process.env.GEMINI_API_KEY (optional) and process.env.GITHUB_TOKEN (optional)
 * strictly from GitHub Actions Secrets — never hardcoded.
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';

function runStep(cmd, args) {
  try {
    const out = execFileSync(cmd, args, {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      timeout: 180_000,
    });
    return { ok: true, output: out.trim().slice(-2500) };
  } catch (err) {
    const e = err;
    const combined = `${e.stdout || ''}\n${e.stderr || ''}`.trim().slice(-2500);
    return { ok: false, output: combined || String(err) };
  }
}

async function generateAiRecommendations(summaryMarkdown) {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey || apiKey.trim().length < 8) {
    return '_GEMINI_API_KEY не задан в GitHub Secrets — показан только автоматический технический отчёт._';
  }
  try {
    const { GoogleGenAI } = await import('@google/genai');
    const ai = new GoogleGenAI({ apiKey });
    const response = await ai.models.generateContent({
      model: 'gemini-4-hydrogen',
      contents: [
        'Ты ведущий инженер-аудитор ARTSS DJ CREATOR.',
        'На основе результатов ночной сборки, TypeScript-проверки и npm audit дай 3–5 конкретных, коротких и практичных шагов по улучшению на русском языке.',
        '',
        summaryMarkdown,
      ].join('\n'),
    });
    return response.text?.trim() || '_Нет дополнительных рекомендаций._';
  } catch (err) {
    return `_Gemini audit skipped: ${err instanceof Error ? err.message : String(err)}_`;
  }
}

async function postGithubIssueIfConfigured(title, body) {
  const token = process.env.GITHUB_TOKEN;
  const repo = process.env.GITHUB_REPOSITORY;
  if (!token || !repo || !repo.includes('/')) return;

  const res = await fetch(`https://api.github.com/repos/${repo}/issues`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: 'application/vnd.github+json',
      'Content-Type': 'application/json',
      'User-Agent': 'artss-nightly-audit',
    },
    body: JSON.stringify({
      title,
      body,
      labels: ['automation'],
    }),
  });
  if (!res.ok) {
    console.warn(`[ARTSS Audit] Could not open GitHub Issue (${res.status}).`);
  }
}

async function main() {
  const lint = runStep('npm', ['run', 'lint']);
  const build = runStep('npm', ['run', 'build']);
  const audit = runStep('npm', ['audit', '--omit=dev', '--audit-level=high']);

  const dateStr = new Date().toISOString().slice(0, 10);
  const rawSummary = [
    `## ARTSS DJ — Ночной авто-аудит (${dateStr})`,
    `- **TypeScript Lint**: ${lint.ok ? 'PASS' : 'FAIL'}`,
    `- **Production Build**: ${build.ok ? 'PASS' : 'FAIL'}`,
    `- **High-Severity Security Audit**: ${audit.ok ? 'PASS' : 'ISSUES FOUND'}`,
    '',
    !lint.ok ? `### Lint Output\n\`\`\`\n${lint.output}\n\`\`\`` : '',
    !build.ok ? `### Build Output\n\`\`\`\n${build.output}\n\`\`\`` : '',
    !audit.ok ? `### Audit Output\n\`\`\`\n${audit.output}\n\`\`\`` : '',
  ]
    .filter(Boolean)
    .join('\n');

  const aiNotes = await generateAiRecommendations(rawSummary);
  const fullReport = `${rawSummary}\n\n### Рекомендации по улучшению\n${aiNotes}\n`;

  console.log(fullReport);

  if (process.env.GITHUB_STEP_SUMMARY) {
    fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${fullReport}\n`);
  }

  // Only open a GitHub Issue automatically when build/lint/security fails
  if (!lint.ok || !build.ok || !audit.ok) {
    await postGithubIssueIfConfigured(
      `[Auto-Audit ${dateStr}] Найдены проблемы сборки или безопасности`,
      fullReport
    );
  }

  if (!lint.ok || !build.ok) {
    process.exitCode = 1;
  }
}

void main();
