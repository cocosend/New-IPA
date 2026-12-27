---
trigger: glob
globs: ".github/workflows/*.yml, scripts/*.sh, tests/*.ts, package.json"
description: 2-workflow CI/release contract on macos-26, 29/29 invariants, 1,100+ AppTests, and clean unsigned ARM64 IPA audit.
---

# CI/CD, 29/29 Invariants & Unsigned ARM64 IPA Release Contract

1. Strict 2-Workflow Invariant:
   - `.github/workflows/` MUST contain STRICTLY 2 files: `ci-build-test-ipa.yml` and `release-on-workflow-complete.yml` (`on: workflow_run: types: [completed]`). Adding any 3rd YAML breaks `tests/step16.invariants.ts` Gate 2.
   - Pin runner to `macos-26` (arm64); select latest stable Xcode `>= 26.4.1` (avoid Xcode `26.0.1` test discovery hangs). Set `timeout-minutes` on test jobs.
2. Clean Unsigned ARM64 IPA Requirements:
   - Build strictly with `-sdk iphoneos -destination "generic/platform=iOS" CODE_SIGNING_ALLOWED=NO CODE_SIGNING_REQUIRED=NO AD_HOC_CODE_SIGNING_ALLOWED=NO CODE_SIGN_IDENTITY="" CODE_SIGN_ENTITLEMENTS=""`.
   - Inject fresh `CFBundleVersion` and `AppBuildFingerprint` into `Info.plist`; clean stale `DerivedData/`, `Payload/`, `*.xcarchive`, `*.ipa`.
   - Strip ALL `_CodeSignature` directories and `embedded.mobileprovision` files before `zip -qry`.
   - Enforce 6-point audit: `unzip -tq`, `lipo -info` contains `arm64`, fresh `CFBundleVersion` & `AppBuildFingerprint`, `UIUserInterfaceStyle == Light`, `CADisableMinimumFrameDurationOnPhone == true`, zero `_CodeSignature`/`embedded.mobileprovision`, plus `SHA256SUMS.txt` and `release-manifest.json`.
3. Immutable `workflow_run` Release Gate:
   - Release workflow runs ONLY when `github.event.workflow_run.conclusion == 'success'` and verifies `manifest.git_sha == head_sha` + `shasum -a 256 -c SHA256SUMS.txt` before `gh release create`.
