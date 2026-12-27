---
name: autonomous-release-loop
description: End-to-end silent autonomous execution loop for cocosend/New-IPA covering multi-step implementation, 29/29 web invariants, Capacitor sync, 1,100+ AppTests, git push, macos-26 CI watching/self-healing, and workflow_run unsigned ARM64 IPA release verification. Use for all feature batches, bugfixes, CI repairs, and releases.
---

# Autonomous Closed-Loop Release Protocol (`cocosend/New-IPA`)

Execute all stages below silently without stopping for intermediate confirmation or step-by-step reporting.

## Stage 1 — Grounding
1. Inspect `package.json`, `scripts/`, `.github/workflows/`, and git status.
2. Verify `.github/workflows/` contains strictly 2 files (`ci-build-test-ipa.yml`, `release-on-workflow-complete.yml`).

## Stage 2 — Complete Multi-Step Implementation
1. Decompose the entire user request (all N steps) into an internal dependency-ordered queue.
2. Execute all edits sequentially while honoring all domain rules in `.agents/rules/`.

## Stage 3 — Local Pre-Push Verification Gates
1. Run the repository's web build and all 29/29 web invariant suites (including `tests/step16.invariants.ts`).
2. If web assets changed, run Capacitor sync (`npx cap sync ios`) and native integrity check.
3. Fix any local failure immediately before committing. Never weaken assertions or skip tests.

## Stage 4 — Autonomous Commit & Push
1. `git add -A && git commit -m "<type>(<scope>): <concise engineering summary>" && git push origin HEAD:main`.
2. Capture exact pushed SHA: `HEAD_SHA=$(git rev-parse HEAD)`.

## Stage 5 — Synchronous CI Monitoring & Self-Healing Loop (Max 5 Retries)
1. Poll up to 90s until a CI run registers for exact `$HEAD_SHA`:
   `RUN_ID=$(gh run list --workflow ci-build-test-ipa.yml --commit "$HEAD_SHA" --limit 5 --json databaseId --jq '.[0].databaseId // empty')`
2. Block until completion: `gh run watch "$RUN_ID" --exit-status`.
3. If exit code != 0:
   - Fetch failing step logs: `gh run view "$RUN_ID" --log-failed`.
   - Diagnose exact root cause, patch cleanly, re-run Stage 3 + Stage 4, increment retry counter, and loop.
   - Circuit-breaker: abort after 5 failed CI cycles or 2 identical recurring errors and emit the `<failure_protocol>` block.

## Stage 6 — `workflow_run` Release Verification & Final Passport
1. After `ci-build-test-ipa.yml` finishes with `conclusion == success`, poll up to 90s until `release-on-workflow-complete.yml` registers for `$HEAD_SHA`:
   `REL_RUN_ID=$(gh run list --workflow release-on-workflow-complete.yml --commit "$HEAD_SHA" --limit 5 --json databaseId --jq '.[0].databaseId // empty')`
   `gh run watch "$REL_RUN_ID" --exit-status`
2. Inspect the newly created non-draft release matching `$HEAD_SHA` and verify `.ipa`, `SHA256SUMS.txt`, and `release-manifest.json` assets:
   `LATEST_TAG=$(gh release list --limit 5 --json tagName,isDraft --jq '[.[] | select(.isDraft == false)][0].tagName')`
   `gh release view "$LATEST_TAG" --json tagName,isDraft,targetCommitish,url,assets,body`
3. Emit ONLY the single ultra-brief Russian summary specified in `AGENTS.md` `<output_contract>`.
