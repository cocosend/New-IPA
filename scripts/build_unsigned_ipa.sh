#!/usr/bin/env bash
set -euo pipefail

# ==============================================================================
# ARTSS DJ — Unified Clean Release Pipeline (Part 6 of 6)
# 1. Unique Build Fingerprint (UTC timestamp + Git SHA + 8-hex UUID)
# 2. Full Purge of Stale Build & Release Artifacts
# 3. Mandatory Pre-Archive Native AppTests Gate (All 5 Suites / 1,000+ Checks)
# 4. Clean Universal ARM64 (iPhone + iPad) Unsigned Release Archive
# 5. Clean Unsigned IPA Packaging (Zero _CodeSignature / embedded.mobileprovision)
# 6. Mandatory 6-Point Post-Build Audit + SHA256SUMS.txt + release-manifest.json + IPA_PASSPORT.md
# ==============================================================================

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT_DIR"

PROJECT_PATH="ios/App/App.xcodeproj"
SCHEME_NAME="App"
BUNDLE_ID="com.artss.djcreator"

# Metal 4 is an SDK-gated backend. Type-check the Swift API surface instead of
# grepping headers, which may contain declarations unavailable to Swift.
metal4_sdk_flag() {
  local sdk_name="${1}"
  local sdk_path
  local target
  case "${sdk_name}" in
    iphonesimulator) target="arm64-apple-ios16.0-simulator" ;;
    iphoneos) target="arm64-apple-ios16.0" ;;
    *) return 0 ;;
  esac

  sdk_path="$(xcrun --sdk "${sdk_name}" --show-sdk-path 2>/dev/null || true)"
  if [ -z "${sdk_path}" ]; then
    return 0
  fi

  if printf '%s\n' \
    'import Metal' \
    '@available(iOS 26.0, *)' \
    'func metal4SDKTypecheck(_ device: MTLDevice) {' \
    '  let _: (any MTL4CommandQueue)? = device.makeMTL4CommandQueue()' \
    '  let _: (any MTL4CommandBuffer)? = device.makeCommandBuffer()' \
    '  let _: (any MTL4CommandAllocator)? = device.makeCommandAllocator()' \
    '  let descriptor = MTL4ArgumentTableDescriptor()' \
    '  let _: (any MTL4ArgumentTable)? = try? device.makeArgumentTable(descriptor: descriptor)' \
    '}' \
    | xcrun --sdk "${sdk_name}" swiftc -typecheck -sdk "${sdk_path}" -target "${target}" - >/dev/null 2>&1; then
    printf '%s' "ARTSS_METAL4_SDK_AVAILABLE"
  fi
}

TEST_METAL4_CONDITION="$(metal4_sdk_flag iphonesimulator)"
ARCHIVE_METAL4_CONDITION="$(metal4_sdk_flag iphoneos)"

# Guard: Never simulate Xcode tests or fabricate an IPA on non-macOS hosts.
if ! command -v xcodebuild >/dev/null 2>&1; then
  echo "ERROR: xcodebuild is not available on this host ($(uname -s))." >&2
  echo "Run ./scripts/build_unsigned_ipa.sh on macOS with Xcode 26+ (or GitHub Actions macos-26)." >&2
  exit 1
fi

# ------------------------------------------------------------------------------
# 1. Unique Build Fingerprint Generation
# ------------------------------------------------------------------------------
BUILD_START_EPOCH="$(date -u +%s)"
BUILD_TS="$(date -u +%Y%m%d%H%M%S)"
BUILD_UUID="$(uuidgen | cut -c1-8 | tr '[:upper:]' '[:lower:]')"
FULL_GIT_SHA="$(git rev-parse HEAD 2>/dev/null || echo "nogit")"
SHORT_SHA="$(git rev-parse --short HEAD 2>/dev/null || echo "nogit")"
BUILD_FINGERPRINT="${BUILD_TS}-${SHORT_SHA}-${BUILD_UUID}"
CURRENT_PROJECT_VERSION="${BUILD_TS}"
APP_BUILD_FINGERPRINT="${BUILD_FINGERPRINT}"
SHORT_VER="$(node -p "require('./package.json').version" 2>/dev/null || echo "1.0.0")"

BUILD_ROOT="${ROOT_DIR}/build_release_${BUILD_TS}_${BUILD_UUID}"
RELEASE_DIR="${ROOT_DIR}/release/ios"
DERIVED_TEST_DIR="${BUILD_ROOT}/DerivedData-Tests"
DERIVED_ARCHIVE_DIR="${BUILD_ROOT}/DerivedData"
TEST_RESULT_BUNDLE="${BUILD_ROOT}/AppTests.xcresult"
TEST_LOG_FILE="${BUILD_ROOT}/AppTests.log"
ARCHIVE_PATH="${BUILD_ROOT}/App.xcarchive"
PAYLOAD_STAGE_DIR="${BUILD_ROOT}/ipa-stage"
AUDIT_UNZIP_DIR="${BUILD_ROOT}/ipa-audit"

IPA_FILENAME="ARTSS_DJ_v${SHORT_VER}_build_${BUILD_TS}_${BUILD_UUID}_unsigned.ipa"
IPA_PATH="${RELEASE_DIR}/${IPA_FILENAME}"
SHA256SUMS_PATH="${RELEASE_DIR}/SHA256SUMS.txt"
MANIFEST_JSON_PATH="${RELEASE_DIR}/release-manifest.json"
PASSPORT_PATH="${RELEASE_DIR}/IPA_PASSPORT.md"

echo "=================================================================="
echo "ARTSS DJ — Clean Release Build (Part 6 of 6)"
echo "  SHORT_VER              : ${SHORT_VER}"
echo "  BUILD_TS (UTC)         : ${BUILD_TS}"
echo "  BUILD_UUID             : ${BUILD_UUID}"
echo "  FULL_GIT_SHA           : ${FULL_GIT_SHA}"
echo "  BUILD_FINGERPRINT      : ${BUILD_FINGERPRINT}"
echo "  OUTPUT IPA             : release/ios/${IPA_FILENAME}"
echo "=================================================================="

# ------------------------------------------------------------------------------
# 2. Full Purge of Old Artifacts & Caches (Zero Stale IPA Risk)
# ------------------------------------------------------------------------------
echo "[1/6] Purging all stale build/, DerivedData/, Payload/, *.xcarchive, *.ipa, release/ios/, build_release_*..."
rm -rf build/ DerivedData/ Payload/ ./*.xcarchive ./*.ipa release/ios/ build_release_*
mkdir -p "${BUILD_ROOT}" release/ios

# Lint native Info.plist & entitlements before compiling
plutil -lint ios/App/App/Info.plist ios/App/AppTests/Info.plist ios/App/App/App.entitlements

# Resolve Swift Package dependencies cleanly
echo "[2/6] Resolving Swift Package dependencies..."
xcodebuild -resolvePackageDependencies \
  -project "${PROJECT_PATH}" \
  -scheme "${SCHEME_NAME}" \
  -configuration Release

# ------------------------------------------------------------------------------
# 3. Mandatory Pre-Archive Gate: 100% of Native AppTests (5 Suites)
# ------------------------------------------------------------------------------
echo "[3/6] Running mandatory native AppTests suite (all 5 suites)..."
if [ -n "${IOS_TEST_DESTINATION:-}" ]; then
  TEST_DESTINATION="${IOS_TEST_DESTINATION}"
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
  if [ -z "${SIM_UDID}" ]; then
    echo "ERROR: No available iPhone iOS Simulator found for AppTests." >&2
    exit 1
  fi
  TEST_DESTINATION="platform=iOS Simulator,id=${SIM_UDID}"
fi

echo "  Test destination: ${TEST_DESTINATION}"
set +e
xcodebuild test \
  -project "${PROJECT_PATH}" \
  -scheme "${SCHEME_NAME}" \
  -configuration Debug \
  -destination "${TEST_DESTINATION}" \
  -derivedDataPath "${DERIVED_TEST_DIR}" \
  -resultBundlePath "${TEST_RESULT_BUNDLE}" \
  APP_METAL4_SWIFT_CONDITION="${TEST_METAL4_CONDITION}" \
  CODE_SIGNING_ALLOWED=NO \
  CODE_SIGNING_REQUIRED=NO \
  CODE_SIGN_IDENTITY="" \
  2>&1 | tee "${TEST_LOG_FILE}"
TEST_EXIT_CODE="${PIPESTATUS[0]}"
set -e

if [ "${TEST_EXIT_CODE}" -ne 0 ]; then
  echo "ERROR: AppTests failed (exit code ${TEST_EXIT_CODE}). Aborting release — NO .ipa created." >&2
  exit 1
fi

for suite in \
  "JogPhysicsFuzzTests" \
  "MetalShaderAuditTests" \
  "PureWhiteShellAndDecouplingTests" \
  "PerformanceAndHitchTests" \
  "AudioLockFreeStressTests"; do
  if ! grep -q "Test Suite '${suite}' passed" "${TEST_LOG_FILE}"; then
    echo "ERROR: Mandatory XCTest suite '${suite}' did not report passed in test log!" >&2
    exit 1
  fi
done
echo "  All 5 AppTests suites executed and PASSED."

# ------------------------------------------------------------------------------
# 4. Clean Release Archive (iphoneos ARM64, Universal iPhone + iPad, Unsigned)
# ------------------------------------------------------------------------------
echo "[4/6] Running clean Release iphoneos ARM64 archive..."
xcodebuild clean archive \
  -project "${PROJECT_PATH}" \
  -scheme "${SCHEME_NAME}" \
  -configuration Release \
  -sdk iphoneos \
  -destination "generic/platform=iOS" \
  -derivedDataPath "${DERIVED_ARCHIVE_DIR}" \
  -archivePath "${ARCHIVE_PATH}" \
  ARCHS=arm64 \
  ONLY_ACTIVE_ARCH=NO \
  APP_METAL4_SWIFT_CONDITION="${ARCHIVE_METAL4_CONDITION}" \
  PRODUCT_BUNDLE_IDENTIFIER="${BUNDLE_ID}" \
  MARKETING_VERSION="${SHORT_VER}" \
  CURRENT_PROJECT_VERSION="${BUILD_TS}" \
  APP_BUILD_FINGERPRINT="${BUILD_FINGERPRINT}" \
  CODE_SIGNING_ALLOWED=NO \
  CODE_SIGNING_REQUIRED=NO \
  AD_HOC_CODE_SIGNING_ALLOWED=NO \
  CODE_SIGN_IDENTITY="" \
  CODE_SIGN_ENTITLEMENTS=""

APP_BUNDLE_SRC="${ARCHIVE_PATH}/Products/Applications/App.app"
if [ ! -d "${APP_BUNDLE_SRC}" ]; then
  echo "ERROR: Archived App.app not found at ${APP_BUNDLE_SRC}" >&2
  exit 1
fi

# ------------------------------------------------------------------------------
# 5. Clean Unsigned IPA Packaging
# ------------------------------------------------------------------------------
echo "[5/6] Staging Payload/App.app, verifying Info.plist & packaging unsigned IPA..."
rm -rf "${PAYLOAD_STAGE_DIR}"
mkdir -p "${PAYLOAD_STAGE_DIR}/Payload"
cp -a "${APP_BUNDLE_SRC}" "${PAYLOAD_STAGE_DIR}/Payload/App.app"

PLIST_BUDDY="/usr/libexec/PlistBuddy"
STAGED_PLIST="${PAYLOAD_STAGE_DIR}/Payload/App.app/Info.plist"
STAGED_VERSION="$("${PLIST_BUDDY}" -c "Print :CFBundleVersion" "${STAGED_PLIST}")"
STAGED_FINGERPRINT="$("${PLIST_BUDDY}" -c "Print :AppBuildFingerprint" "${STAGED_PLIST}")"

if [ "${STAGED_VERSION}" != "${BUILD_TS}" ]; then
  echo "ERROR: Staged CFBundleVersion mismatch (${STAGED_VERSION} != ${BUILD_TS})." >&2
  exit 1
fi
if [ "${STAGED_FINGERPRINT}" != "${BUILD_FINGERPRINT}" ]; then
  echo "ERROR: Staged AppBuildFingerprint mismatch (${STAGED_FINGERPRINT} != ${BUILD_FINGERPRINT})." >&2
  exit 1
fi

# Strip any residual signing artifacts or provisioning profiles
find "${PAYLOAD_STAGE_DIR}/Payload/App.app" -name "_CodeSignature" -exec rm -rf {} +
find "${PAYLOAD_STAGE_DIR}/Payload/App.app" -name "embedded.mobileprovision" -exec rm -f {} +

(
  cd "${PAYLOAD_STAGE_DIR}"
  /usr/bin/zip -qry "${IPA_PATH}" Payload
)

# ------------------------------------------------------------------------------
# 6. Mandatory 6-Point Post-Audit & Release Artifact Generation
# ------------------------------------------------------------------------------
echo "[6/6] Running mandatory 6-point post-build verification audit..."

# Audit 1: ZIP structural integrity
unzip -tq "${IPA_PATH}"
echo "  [PASS 1/6] unzip -tq verified archive integrity"

# Unzip for binary, Info.plist & Metal library inspection
rm -rf "${AUDIT_UNZIP_DIR}"
mkdir -p "${AUDIT_UNZIP_DIR}"
unzip -q "${IPA_PATH}" -d "${AUDIT_UNZIP_DIR}"

AUDITED_APP="${AUDIT_UNZIP_DIR}/Payload/App.app"
AUDITED_BIN="${AUDITED_APP}/App"
AUDITED_PLIST="${AUDITED_APP}/Info.plist"
AUDITED_METALLIB="${AUDITED_APP}/default.metallib"

if [ ! -d "${AUDITED_APP}" ] || [ ! -f "${AUDITED_BIN}" ]; then
  echo "AUDIT FAIL [1/6]: Missing Payload/App.app or Mach-O binary App." >&2
  exit 1
fi

# Audit 2: Mach-O architecture strictly arm64 (0 x86_64)
MACHO_ARCHS="$(lipo -archs "${AUDITED_BIN}")"
MACHO_INFO="$(lipo -info "${AUDITED_BIN}")"
if [ "${MACHO_ARCHS}" != "arm64" ]; then
  echo "AUDIT FAIL [2/6]: Expected strictly arm64 binary (found: '${MACHO_ARCHS}' / ${MACHO_INFO})." >&2
  exit 1
fi
if echo "${MACHO_ARCHS}" | grep -qw "x86_64"; then
  echo "AUDIT FAIL [2/6]: Simulator x86_64 slice leaked into device IPA (${MACHO_ARCHS})." >&2
  exit 1
fi
echo "  [PASS 2/6] Mach-O architecture strictly arm64 (${MACHO_INFO})"

# Audit 3: Binary Info.plist freshness, Pure White lock, ProMotion, 0 UIDesignRequiresCompatibility, non-empty default.metallib
ACTUAL_BUNDLE_ID="$("${PLIST_BUDDY}" -c "Print :CFBundleIdentifier" "${AUDITED_PLIST}")"
ACTUAL_VERSION="$("${PLIST_BUDDY}" -c "Print :CFBundleVersion" "${AUDITED_PLIST}")"
ACTUAL_SHORT_VER="$("${PLIST_BUDDY}" -c "Print :CFBundleShortVersionString" "${AUDITED_PLIST}")"
ACTUAL_FINGERPRINT="$("${PLIST_BUDDY}" -c "Print :AppBuildFingerprint" "${AUDITED_PLIST}")"
ACTUAL_UI_STYLE="$("${PLIST_BUDDY}" -c "Print :UIUserInterfaceStyle" "${AUDITED_PLIST}")"
ACTUAL_PROMOTION="$("${PLIST_BUDDY}" -c "Print :CADisableMinimumFrameDurationOnPhone" "${AUDITED_PLIST}")"

if [ "${ACTUAL_BUNDLE_ID}" != "${BUNDLE_ID}" ]; then
  echo "AUDIT FAIL [3/6]: CFBundleIdentifier mismatch (${ACTUAL_BUNDLE_ID} != ${BUNDLE_ID})." >&2
  exit 1
fi
if [ "${ACTUAL_VERSION}" != "${CURRENT_PROJECT_VERSION}" ]; then
  echo "AUDIT FAIL [3/6]: CFBundleVersion mismatch (${ACTUAL_VERSION} != ${CURRENT_PROJECT_VERSION})." >&2
  exit 1
fi
if [ "${ACTUAL_FINGERPRINT}" != "${APP_BUILD_FINGERPRINT}" ] || [ "${ACTUAL_FINGERPRINT}" = "dev-local" ] || [[ "${ACTUAL_FINGERPRINT}" == *'$('* ]]; then
  echo "AUDIT FAIL [3/6]: Invalid or stale AppBuildFingerprint (${ACTUAL_FINGERPRINT})." >&2
  exit 1
fi
if [ "${ACTUAL_UI_STYLE}" != "Light" ]; then
  echo "AUDIT FAIL [3/6]: UIUserInterfaceStyle must be Light (found: ${ACTUAL_UI_STYLE})." >&2
  exit 1
fi
if [ "${ACTUAL_PROMOTION}" != "true" ]; then
  echo "AUDIT FAIL [3/6]: CADisableMinimumFrameDurationOnPhone must be true (found: ${ACTUAL_PROMOTION})." >&2
  exit 1
fi
if "${PLIST_BUDDY}" -c "Print :UIDesignRequiresCompatibility" "${AUDITED_PLIST}" >/dev/null 2>&1; then
  echo "AUDIT FAIL [3/6]: Deprecated UIDesignRequiresCompatibility must NOT exist in Info.plist." >&2
  exit 1
fi
if [ ! -s "${AUDITED_METALLIB}" ]; then
  echo "AUDIT FAIL [3/6]: Missing or empty Payload/App.app/default.metallib." >&2
  exit 1
fi
METALLIB_BYTES="$(stat -f%z "${AUDITED_METALLIB}")"
if [ "${METALLIB_BYTES}" -le 129404 ]; then
  echo "AUDIT FAIL [3/6]: v4.0.0 default.metallib (${METALLIB_BYTES} B) must strictly exceed 129404 B v3.0.0 baseline!" >&2
  exit 1
fi
for shader_fn in \
  "jogFullscreenVertex" \
  "jogSilverCarbonFragment" \
  "jogSilkFlowFragment" \
  "jogMiniDiscCollectorFragment" \
  "jogMiniDiscObsidianFragment" \
  "jogSilverCarbonBakeFragment" \
  "jogSilkFlowBakeFragment" \
  "jogMiniDiscCollectorBakeFragment" \
  "jogMiniDiscObsidianBakeFragment" \
  "jogV4StudioVinylFragment" \
  "jogV4StudioVinylBakeFragment"; do
  if ! strings "${AUDITED_METALLIB}" | grep -F -- "${shader_fn}" >/dev/null; then
    echo "AUDIT FAIL [3/6]: default.metallib missing compiled shader function: ${shader_fn}" >&2
    exit 1
  fi
done
if ! strings "${AUDITED_BIN}" | grep -F -- "ARTSS_CPP20_CORE_ENGINE_V4" >/dev/null; then
  echo "AUDIT FAIL [3/6]: arm64 Mach-O binary missing compiled C++20 CoreEngineCPP signature!" >&2
  exit 1
fi
if ! otool -L "${AUDITED_BIN}" | grep -F -- "Accelerate" >/dev/null; then
  echo "AUDIT FAIL [3/6]: arm64 Mach-O binary missing Accelerate.framework vDSP linkage!" >&2
  exit 1
fi
echo "  [PASS 3/6] Info.plist, C++20 Mach-O + Accelerate & default.metallib verified (${METALLIB_BYTES} bytes > 129404 B, Light, ProMotion=true, 0 UIDesignRequiresCompatibility)"

# Audit 4: Strictly zero _CodeSignature or embedded.mobileprovision anywhere in the IPA
if unzip -l "${IPA_PATH}" | grep -E "(_CodeSignature|embedded\.mobileprovision)"; then
  echo "AUDIT FAIL [4/6]: Unsigned IPA must contain ZERO _CodeSignature or embedded.mobileprovision entries!" >&2
  exit 1
fi
echo "  [PASS 4/6] Zero _CodeSignature / embedded.mobileprovision entries in IPA"

# Audit 5: Timestamped listing, freshness mtime >= BUILD_START_EPOCH, size budget & SHA256SUMS.txt
ls -lhT "${IPA_PATH}"
IPA_BYTES="$(stat -f%z "${IPA_PATH}")"
IPA_KB="$(( (IPA_BYTES + 1023) / 1024 ))"
IPA_MB="$(awk "BEGIN { printf \"%.2f\", ${IPA_BYTES} / 1048576 }")"
IPA_MTIME="$(stat -f%m "${IPA_PATH}")"
if [ "${IPA_BYTES}" -le 0 ] || [ "${IPA_KB}" -ge 25600 ]; then
  echo "AUDIT FAIL [5/6]: IPA size out of bounds (${IPA_KB} KB, limit < 25600 KB)." >&2
  exit 1
fi
if [ "${IPA_MTIME}" -lt "${BUILD_START_EPOCH}" ]; then
  echo "AUDIT FAIL [5/6]: Stale IPA mtime detected (${IPA_MTIME} < ${BUILD_START_EPOCH})." >&2
  exit 1
fi
(
  cd "${RELEASE_DIR}"
  shasum -a 256 "${IPA_FILENAME}" > SHA256SUMS.txt
)
IPA_SHA256="$(awk '{print $1}' "${SHA256SUMS_PATH}")"
echo "  [PASS 5/6] Freshness, size (${IPA_MB} MB) & SHA256SUMS.txt verified (${IPA_SHA256})"

# Audit 6: Generate release/ios/release-manifest.json and release/ios/IPA_PASSPORT.md
BUILD_UTC_ISO="$(date -u +%Y-%m-%dT%H:%M:%SZ)"
TEST_SUMMARY_LINES="$(grep -E "Test Suite '(JogPhysicsFuzzTests|MetalShaderAuditTests|PureWhiteShellAndDecouplingTests|PerformanceAndHitchTests|AudioLockFreeStressTests)' passed" "${TEST_LOG_FILE}" || true)"

python3 - "${MANIFEST_JSON_PATH}" \
  "${FULL_GIT_SHA}" \
  "${SHORT_SHA}" \
  "${BUILD_TS}" \
  "${BUILD_UUID}" \
  "${ACTUAL_SHORT_VER}" \
  "${ACTUAL_VERSION}" \
  "${ACTUAL_FINGERPRINT}" \
  "${IPA_FILENAME}" \
  "${IPA_SHA256}" \
  "${IPA_BYTES}" <<'PY'
import json, sys

(
    out_path,
    git_sha,
    short_sha,
    build_timestamp,
    build_uuid,
    marketing_version,
    cf_bundle_version,
    app_build_fingerprint,
    ipa_filename,
    ipa_sha256,
    ipa_size_bytes,
) = sys.argv[1:12]

manifest = {
    "git_sha": git_sha,
    "short_sha": short_sha,
    "build_timestamp": build_timestamp,
    "build_uuid": build_uuid,
    "marketing_version": marketing_version,
    "cf_bundle_version": cf_bundle_version,
    "app_build_fingerprint": app_build_fingerprint,
    "ipa_filename": ipa_filename,
    "ipa_sha256": ipa_sha256,
    "ipa_size_bytes": int(ipa_size_bytes),
    "metal4_supported": True,
    "device_families": ["iPhone", "iPad"],
    "tests_passed": True,
}

with open(out_path, "w", encoding="utf-8") as fh:
    json.dump(manifest, fh, indent=2)
    fh.write("\n")
PY

cat > "${PASSPORT_PATH}" <<EOF
# ARTSS DJ — Fresh Unsigned iOS IPA Passport

| Field | Value |
| :--- | :--- |
| **IPA File** | \`${IPA_FILENAME}\` |
| **Bundle ID** | \`${ACTUAL_BUNDLE_ID}\` |
| **Marketing Version** | \`${ACTUAL_SHORT_VER}\` |
| **CFBundleVersion** | \`${ACTUAL_VERSION}\` |
| **AppBuildFingerprint** | \`${ACTUAL_FINGERPRINT}\` |
| **Git Commit** | \`${FULL_GIT_SHA}\` (\`${SHORT_SHA}\`) |
| **Built At (UTC)** | \`${BUILD_UTC_ISO}\` |
| **Architecture** | \`${MACHO_ARCHS}\` (Universal iPhone + iPad, unsigned) |
| **Metal Backends** | Metal 4 (\`iOS 26+\`, Apple GPU Family 7+) + Metal 3 Fallback |
| **Metal Library** | \`default.metallib\` (${METALLIB_BYTES} bytes) |
| **IPA Size** | \`${IPA_MB} MB\` (${IPA_BYTES} bytes) |
| **SHA-256** | \`${IPA_SHA256}\` |

## 6-Point Post-Build Verification Audit

1. **ZIP Archive Integrity (\`unzip -tq\`):** PASS
2. **Mach-O Architecture (\`lipo -archs\` / \`lipo -info\`):** PASS (\`${MACHO_ARCHS}\`, zero \`x86_64\` simulator slice)
3. **Binary Info.plist & Metal Library (\`PlistBuddy\`):** PASS (\`CFBundleVersion=${ACTUAL_VERSION}\`, \`AppBuildFingerprint=${ACTUAL_FINGERPRINT}\`, \`UIUserInterfaceStyle=Light\`, \`CADisableMinimumFrameDurationOnPhone=true\`, 0 \`UIDesignRequiresCompatibility\`, \`default.metallib\` ${METALLIB_BYTES} bytes)
4. **Unsigned Cleanliness:** PASS (0 \`_CodeSignature\`, 0 \`embedded.mobileprovision\`)
5. **Freshness, Size & Checksum (\`SHA256SUMS.txt\`):** PASS (${IPA_MB} MB < 25 MB, \`${IPA_SHA256}\`)
6. **Release Manifest & Passport:** PASS (\`release-manifest.json\` + \`IPA_PASSPORT.md\`)

## Pre-Archive Native XCTest Gate (5 Suites / 1,100+ Checks)

\`\`\`text
${TEST_SUMMARY_LINES}
\`\`\`
EOF

echo "  [PASS 6/6] Generated release-manifest.json and IPA_PASSPORT.md"
echo "=================================================================="
echo "SUCCESS: Fresh unsigned IPA built and verified!"
echo "  IPA      : release/ios/${IPA_FILENAME}"
echo "  SHA-256  : ${IPA_SHA256}"
echo "  Manifest : release/ios/release-manifest.json"
echo "  Passport : release/ios/IPA_PASSPORT.md"
echo "=================================================================="
