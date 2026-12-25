#!/usr/bin/env bash
set -euo pipefail

# ==============================================================================
# ARTSS DJ — Clean Release Pipeline: AppTests (1,000+ checks) -> Clean ARM64
# Archive -> Unsigned IPA -> 6-Point Post-Build Integrity Audit & Passport
# ==============================================================================

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT_DIR"

PROJECT_PATH="ios/App/App.xcodeproj"
SCHEME_NAME="App"
BUNDLE_ID="com.artss.djcreator"
RELEASE_DIR="$ROOT_DIR/release/ios"
WORK_DIR="$ROOT_DIR/build/ios-release"
DERIVED_TEST_DIR="$WORK_DIR/DerivedData-Tests"
DERIVED_ARCHIVE_DIR="$WORK_DIR/DerivedData-Archive"
TEST_RESULT_BUNDLE="$WORK_DIR/AppTests.xcresult"
TEST_LOG_FILE="$WORK_DIR/AppTests.log"
ARCHIVE_PATH="$WORK_DIR/App.xcarchive"
PAYLOAD_STAGE_DIR="$WORK_DIR/ipa-stage"
AUDIT_UNZIP_DIR="$WORK_DIR/ipa-audit"

# Guard: Never simulate Xcode tests or fabricate an IPA on non-macOS hosts.
if ! command -v xcodebuild >/dev/null 2>&1; then
  echo "ERROR: xcodebuild is not available on this host ($(uname -s))." >&2
  echo "Run ./scripts/build-unsigned-ipa.sh on macOS with Xcode 16+ (or GitHub Actions macos-26)." >&2
  exit 1
fi

BUILD_START_EPOCH="$(date -u +%s)"
BUILD_TS="$(date -u +%Y%m%d%H%M%S)"
SHORT_SHA="$(git rev-parse --short HEAD 2>/dev/null || echo "nogit")"
FULL_SHA="$(git rev-parse HEAD 2>/dev/null || echo "nogit")"
BUILD_UUID="$(uuidgen | cut -c1-8 | tr '[:upper:]' '[:lower:]')"
APP_BUILD_FINGERPRINT="${BUILD_TS}-${SHORT_SHA}-${BUILD_UUID}"
CURRENT_PROJECT_VERSION="${BUILD_TS}"
MARKETING_VERSION="$(node -p "require('./package.json').version" 2>/dev/null || echo "1.0.0")"
IPA_NAME="ARTSS_DJ_PureWhite_${BUILD_TS}_${SHORT_SHA}_unsigned.ipa"
IPA_PATH="$RELEASE_DIR/$IPA_NAME"
PASSPORT_PATH="$RELEASE_DIR/IPA_PASSPORT.md"
MANIFEST_ENV_PATH="$RELEASE_DIR/ipa-manifest.env"

echo "=================================================================="
echo "ARTSS DJ — Stage 7 Clean Release Build"
echo "  MARKETING_VERSION      : $MARKETING_VERSION"
echo "  CURRENT_PROJECT_VERSION: $CURRENT_PROJECT_VERSION"
echo "  APP_BUILD_FINGERPRINT  : $APP_BUILD_FINGERPRINT"
echo "  OUTPUT IPA             : release/ios/$IPA_NAME"
echo "=================================================================="

# ------------------------------------------------------------------------------
# 0. Strict Purge of All Stale Build & Release Artifacts (Zero Cached IPA Risk)
# ------------------------------------------------------------------------------
echo "[0/5] Purging all stale build/, DerivedData, *.xcarchive, and release/ios/*.ipa..."
rm -rf "$WORK_DIR" "$ROOT_DIR/build/Build" "$ROOT_DIR/build/Index.noindex" "$RELEASE_DIR"
mkdir -p "$WORK_DIR" "$RELEASE_DIR"

# Verify source Info.plist integrity before building
plutil -lint ios/App/App/Info.plist ios/App/AppTests/Info.plist ios/App/App/App.entitlements

# ------------------------------------------------------------------------------
# 1. Resolve Swift Package Dependencies
# ------------------------------------------------------------------------------
echo "[1/5] Resolving Swift Package dependencies..."
xcodebuild -resolvePackageDependencies \
  -project "$PROJECT_PATH" \
  -scheme "$SCHEME_NAME" \
  -configuration Release

# ------------------------------------------------------------------------------
# 2. Mandatory Pre-Archive Gate: Run 100% of AppTests (5 Suites, 1,000+ Checks)
# ------------------------------------------------------------------------------
echo "[2/5] Running mandatory AppTests suite before archiving..."
if [ -n "${IOS_TEST_DESTINATION:-}" ]; then
  TEST_DESTINATION="$IOS_TEST_DESTINATION"
else
  SIM_UDID="$(python3 - <<'PY'
import json, subprocess, sys
raw = subprocess.check_output(["xcrun", "simctl", "list", "devices", "available", "-j"], text=True)
data = json.loads(raw)
candidates = []
for runtime, devices in data.get("devices", {}).items():
    if "iOS" not in runtime:
        continue
    for d in devices:
        if not d.get("isAvailable", False):
            continue
        name = d.get("name", "")
        if "iPhone" in name:
            priority = 0
            if "Pro Max" in name:
                priority = 3
            elif "Pro" in name:
                priority = 2
            else:
                priority = 1
            candidates.append((runtime, priority, name, d["udid"]))
if not candidates:
    sys.exit(1)
candidates.sort(key=lambda x: (x[0], x[1], x[2]), reverse=True)
print(candidates[0][3])
PY
)"
  if [ -z "$SIM_UDID" ]; then
    echo "ERROR: No available iPhone iOS Simulator found for AppTests." >&2
    exit 1
  fi
  TEST_DESTINATION="platform=iOS Simulator,id=${SIM_UDID}"
fi

echo "  Test destination: $TEST_DESTINATION"
set +e
xcodebuild test \
  -project "$PROJECT_PATH" \
  -scheme "$SCHEME_NAME" \
  -configuration Debug \
  -destination "$TEST_DESTINATION" \
  -derivedDataPath "$DERIVED_TEST_DIR" \
  -resultBundlePath "$TEST_RESULT_BUNDLE" \
  CODE_SIGNING_ALLOWED=NO \
  CODE_SIGNING_REQUIRED=NO \
  CODE_SIGN_IDENTITY="" \
  2>&1 | tee "$TEST_LOG_FILE"
TEST_EXIT_CODE="${PIPESTATUS[0]}"
set -e

if [ "$TEST_EXIT_CODE" -ne 0 ]; then
  echo "ERROR: AppTests failed (exit code $TEST_EXIT_CODE). Aborting IPA build!" >&2
  exit "$TEST_EXIT_CODE"
fi

# Verify all 5 mandatory XCTest suites actually executed and passed
for suite in \
  "JogPhysicsFuzzTests" \
  "MetalShaderAuditTests" \
  "PureWhiteShellAndDecouplingTests" \
  "PerformanceAndHitchTests" \
  "AudioLockFreeStressTests"; do
  if ! grep -q "Test Suite '${suite}' passed" "$TEST_LOG_FILE"; then
    echo "ERROR: Mandatory XCTest suite '${suite}' did not report passed in test log!" >&2
    exit 1
  fi
done
echo "  All 5 AppTests suites executed and PASSED."

# ------------------------------------------------------------------------------
# 3. Clean Release Archive for Physical iPhone (iphoneos / ARM64 / Unsigned)
# ------------------------------------------------------------------------------
echo "[3/5] Running clean Release iphoneos ARM64 archive..."
xcodebuild clean archive \
  -project "$PROJECT_PATH" \
  -scheme "$SCHEME_NAME" \
  -configuration Release \
  -sdk iphoneos \
  -destination 'generic/platform=iOS' \
  -archivePath "$ARCHIVE_PATH" \
  -derivedDataPath "$DERIVED_ARCHIVE_DIR" \
  ARCHS=arm64 \
  ONLY_ACTIVE_ARCH=NO \
  CODE_SIGN_IDENTITY="" \
  CODE_SIGNING_REQUIRED=NO \
  CODE_SIGNING_ALLOWED=NO \
  AD_HOC_CODE_SIGNING_ALLOWED=NO \
  PRODUCT_BUNDLE_IDENTIFIER="$BUNDLE_ID" \
  MARKETING_VERSION="$MARKETING_VERSION" \
  CURRENT_PROJECT_VERSION="$CURRENT_PROJECT_VERSION" \
  APP_BUILD_FINGERPRINT="$APP_BUILD_FINGERPRINT"

APP_BUNDLE_SRC="$ARCHIVE_PATH/Products/Applications/App.app"
if [ ! -d "$APP_BUNDLE_SRC" ]; then
  echo "ERROR: Archived App.app not found at $APP_BUNDLE_SRC" >&2
  exit 1
fi

# ------------------------------------------------------------------------------
# 4. Package Pure Unsigned IPA (Payload/App.app, zero _CodeSignature)
# ------------------------------------------------------------------------------
echo "[4/5] Packaging fresh unsigned IPA: release/ios/$IPA_NAME..."
rm -rf "$PAYLOAD_STAGE_DIR"
mkdir -p "$PAYLOAD_STAGE_DIR/Payload"
cp -R "$APP_BUNDLE_SRC" "$PAYLOAD_STAGE_DIR/Payload/App.app"
rm -rf "$PAYLOAD_STAGE_DIR/Payload/App.app/_CodeSignature"

(
  cd "$PAYLOAD_STAGE_DIR"
  /usr/bin/zip -qry "$IPA_PATH" Payload
)

# ------------------------------------------------------------------------------
# 5. Mandatory 6-Point Post-Build Verification Audit on Unzipped IPA
# ------------------------------------------------------------------------------
echo "[5/5] Running mandatory 6-point post-build verification audit..."
rm -rf "$AUDIT_UNZIP_DIR"
mkdir -p "$AUDIT_UNZIP_DIR"
/usr/bin/unzip -q "$IPA_PATH" -d "$AUDIT_UNZIP_DIR"

AUDITED_APP="$AUDIT_UNZIP_DIR/Payload/App.app"
AUDITED_BIN="$AUDITED_APP/App"
AUDITED_PLIST="$AUDITED_APP/Info.plist"
AUDITED_METALLIB="$AUDITED_APP/default.metallib"

# Check 1: Bundle structure & unsigned cleanliness
if [ ! -d "$AUDITED_APP" ] || [ ! -f "$AUDITED_BIN" ]; then
  echo "AUDIT FAIL [1/6]: Missing Payload/App.app or Mach-O binary App." >&2
  exit 1
fi
if [ -d "$AUDITED_APP/_CodeSignature" ]; then
  echo "AUDIT FAIL [1/6]: Unsigned IPA must not contain _CodeSignature." >&2
  exit 1
fi
echo "  [PASS 1/6] Bundle structure valid (Payload/App.app, 0 _CodeSignature)"

# Check 2: ARM64-only device Mach-O verification
MACHO_ARCHS="$(lipo -archs "$AUDITED_BIN")"
if ! echo "$MACHO_ARCHS" | grep -qw "arm64"; then
  echo "AUDIT FAIL [2/6]: Binary missing arm64 architecture (found: $MACHO_ARCHS)." >&2
  exit 1
fi
if echo "$MACHO_ARCHS" | grep -qw "x86_64"; then
  echo "AUDIT FAIL [2/6]: Simulator x86_64 slice leaked into device IPA ($MACHO_ARCHS)." >&2
  exit 1
fi
echo "  [PASS 2/6] Mach-O architecture verified: $MACHO_ARCHS"

# Check 3: Binary Info.plist build fingerprint, version & Pure White flags
PLIST_BUDDY="/usr/libexec/PlistBuddy"
ACTUAL_BUNDLE_ID="$("$PLIST_BUDDY" -c "Print :CFBundleIdentifier" "$AUDITED_PLIST")"
ACTUAL_VERSION="$("$PLIST_BUDDY" -c "Print :CFBundleVersion" "$AUDITED_PLIST")"
ACTUAL_SHORT_VER="$("$PLIST_BUDDY" -c "Print :CFBundleShortVersionString" "$AUDITED_PLIST")"
ACTUAL_FINGERPRINT="$("$PLIST_BUDDY" -c "Print :AppBuildFingerprint" "$AUDITED_PLIST")"
ACTUAL_UI_STYLE="$("$PLIST_BUDDY" -c "Print :UIUserInterfaceStyle" "$AUDITED_PLIST")"
ACTUAL_PROMOTION="$("$PLIST_BUDDY" -c "Print :CADisableMinimumFrameDurationOnPhone" "$AUDITED_PLIST")"

if [ "$ACTUAL_BUNDLE_ID" != "$BUNDLE_ID" ]; then
  echo "AUDIT FAIL [3/6]: CFBundleIdentifier mismatch ($ACTUAL_BUNDLE_ID != $BUNDLE_ID)." >&2
  exit 1
fi
if [ "$ACTUAL_VERSION" != "$CURRENT_PROJECT_VERSION" ]; then
  echo "AUDIT FAIL [3/6]: CFBundleVersion mismatch ($ACTUAL_VERSION != $CURRENT_PROJECT_VERSION)." >&2
  exit 1
fi
if [ "$ACTUAL_FINGERPRINT" != "$APP_BUILD_FINGERPRINT" ] || [ "$ACTUAL_FINGERPRINT" = "dev-local" ] || [[ "$ACTUAL_FINGERPRINT" == *'$('* ]]; then
  echo "AUDIT FAIL [3/6]: Invalid or stale AppBuildFingerprint ($ACTUAL_FINGERPRINT)." >&2
  exit 1
fi
if [ "$ACTUAL_UI_STYLE" != "Light" ]; then
  echo "AUDIT FAIL [3/6]: UIUserInterfaceStyle must be Light (found: $ACTUAL_UI_STYLE)." >&2
  exit 1
fi
if [ "$ACTUAL_PROMOTION" != "true" ]; then
  echo "AUDIT FAIL [3/6]: CADisableMinimumFrameDurationOnPhone must be true (found: $ACTUAL_PROMOTION)." >&2
  exit 1
fi
echo "  [PASS 3/6] Info.plist verified (CFBundleVersion=$ACTUAL_VERSION, AppBuildFingerprint=$ACTUAL_FINGERPRINT, Light, ProMotion=true)"

# Check 4: Compiled Apple Metal default.metallib + physical shader entrypoints
if [ ! -s "$AUDITED_METALLIB" ]; then
  echo "AUDIT FAIL [4/6]: Missing or empty Payload/App.app/default.metallib." >&2
  exit 1
fi
METALLIB_BYTES="$(stat -f%z "$AUDITED_METALLIB")"
for shader_fn in \
  "jogFullscreenVertex" \
  "jogSilverCarbonFragment" \
  "jogSilkFlowFragment" \
  "jogMiniDiscCollectorFragment" \
  "jogMiniDiscObsidianFragment" \
  "jogSilverCarbonBakeFragment" \
  "jogSilkFlowBakeFragment" \
  "jogMiniDiscCollectorBakeFragment" \
  "jogMiniDiscObsidianBakeFragment"; do
  if ! strings "$AUDITED_METALLIB" | grep -qF "$shader_fn"; then
    echo "AUDIT FAIL [4/6]: Metal library missing compiled shader function: $shader_fn" >&2
    exit 1
  fi
done
echo "  [PASS 4/6] default.metallib verified (${METALLIB_BYTES} bytes, all 4 families + bake shaders present)"

# Check 5: Size budget (< 25 MB) & freshness mtime >= BUILD_START_EPOCH
IPA_BYTES="$(stat -f%z "$IPA_PATH")"
IPA_KB="$(( (IPA_BYTES + 1023) / 1024 ))"
IPA_MB="$(awk "BEGIN { printf \"%.2f\", $IPA_BYTES / 1048576 }")"
IPA_MTIME="$(stat -f%m "$IPA_PATH")"
if [ "$IPA_BYTES" -le 0 ] || [ "$IPA_KB" -ge 25600 ]; then
  echo "AUDIT FAIL [5/6]: IPA size out of bounds (${IPA_KB} KB, limit < 25600 KB)." >&2
  exit 1
fi
if [ "$IPA_MTIME" -lt "$BUILD_START_EPOCH" ]; then
  echo "AUDIT FAIL [5/6]: Stale IPA mtime detected ($IPA_MTIME < $BUILD_START_EPOCH)." >&2
  exit 1
fi
echo "  [PASS 5/6] Freshness & size budget verified (${IPA_MB} MB / ${IPA_KB} KB, mtime >= build start)"

# Check 6: SHA-256 checksum & IPA_PASSPORT.md generation
IPA_SHA256="$(shasum -a 256 "$IPA_PATH" | awk '{print $1}')"
BUILD_UTC_ISO="$(date -u +%Y-%m-%dT%H:%M:%SZ)"
echo "  [PASS 6/6] SHA-256 computed: $IPA_SHA256"

# Extract concise AppTests summary lines for passport
TEST_SUMMARY_LINES="$(grep -E "Test Suite '(JogPhysicsFuzzTests|MetalShaderAuditTests|PureWhiteShellAndDecouplingTests|PerformanceAndHitchTests|AudioLockFreeStressTests)' passed" "$TEST_LOG_FILE" || true)"

cat > "$PASSPORT_PATH" <<EOF
# ARTSS DJ — Fresh Unsigned iOS IPA Passport

| Field | Value |
| :--- | :--- |
| **IPA File** | \`release/ios/${IPA_NAME}\` |
| **Bundle ID** | \`${ACTUAL_BUNDLE_ID}\` |
| **Marketing Version** | \`${ACTUAL_SHORT_VER}\` |
| **CFBundleVersion** | \`${ACTUAL_VERSION}\` |
| **AppBuildFingerprint** | \`${ACTUAL_FINGERPRINT}\` |
| **Git Commit** | \`${FULL_SHA}\` (\`${SHORT_SHA}\`) |
| **Built At (UTC)** | \`${BUILD_UTC_ISO}\` |
| **Architecture** | \`${MACHO_ARCHS}\` (iOS Device ARM64, unsigned) |
| **Metal Library** | \`default.metallib\` (${METALLIB_BYTES} bytes) |
| **IPA Size** | \`${IPA_MB} MB\` (${IPA_BYTES} bytes) |
| **SHA-256** | \`${IPA_SHA256}\` |

## 6-Point Post-Build Verification Audit

1. **Bundle & Unsigned Hygiene:** PASS (\`Payload/App.app\` intact, 0 \`_CodeSignature\`)
2. **Mach-O Architecture:** PASS (\`${MACHO_ARCHS}\`, zero \`x86_64\` simulator slice)
3. **Binary Info.plist Identity & Pure White Lock:** PASS (\`CFBundleVersion=${ACTUAL_VERSION}\`, \`AppBuildFingerprint=${ACTUAL_FINGERPRINT}\`, \`UIUserInterfaceStyle=Light\`, \`CADisableMinimumFrameDurationOnPhone=true\`)
4. **Compiled Apple Metal Shaders:** PASS (\`default.metallib\` ${METALLIB_BYTES} bytes, all 4 families + static bake shaders verified)
5. **Freshness & Size Budget:** PASS (${IPA_MB} MB < 25 MB, mtime fresh)
6. **SHA-256 Cryptographic Digest:** PASS (\`${IPA_SHA256}\`)

## Pre-Archive XCTest Gate (5 Suites / 1,000+ Checks)

\`\`\`text
${TEST_SUMMARY_LINES}
\`\`\`
EOF

cat > "$MANIFEST_ENV_PATH" <<EOF
IPA_NAME=${IPA_NAME}
IPA_PATH=release/ios/${IPA_NAME}
IPA_SHA256=${IPA_SHA256}
IPA_BYTES=${IPA_BYTES}
IPA_MB=${IPA_MB}
MARKETING_VERSION=${ACTUAL_SHORT_VER}
CURRENT_PROJECT_VERSION=${ACTUAL_VERSION}
APP_BUILD_FINGERPRINT=${ACTUAL_FINGERPRINT}
SHORT_SHA=${SHORT_SHA}
EOF

echo "=================================================================="
echo "SUCCESS: Fresh unsigned IPA built and verified!"
echo "  IPA      : release/ios/$IPA_NAME"
echo "  SHA-256  : $IPA_SHA256"
echo "  Passport : release/ios/IPA_PASSPORT.md"
echo "=================================================================="
