#!/usr/bin/env bash
# =============================================================================
# ARTSS DJ — Self-Hosted GitHub Actions Runner Installer for cocosend/New-IPA
# Supports macOS (Apple Silicon / Intel) & Linux (x64 / arm64) as a 24/7 service.
#
# Usage:
#   RUNNER_TOKEN="PASTE_TOKEN_HERE" bash scripts/setup-github-runner.sh
#
# Get your fresh token from:
#   https://github.com/cocosend/New-IPA/settings/actions/runners/new
# =============================================================================
set -euo pipefail

REPO_URL="${REPO_URL:-https://github.com/cocosend/New-IPA}"
RUNNER_DIR="${RUNNER_DIR:-$HOME/actions-runner-new-ipa}"
RUNNER_NAME="${RUNNER_NAME:-$(hostname)-artss-runner}"

if [[ -z "${RUNNER_TOKEN:-}" ]]; then
  echo "ERROR: RUNNER_TOKEN is empty."
  echo "1. Open: ${REPO_URL}/settings/actions/runners/new"
  echo "2. Copy the registration token (--token ...)"
  echo "3. Run:  RUNNER_TOKEN=\"<TOKEN>\" bash scripts/setup-github-runner.sh"
  exit 1
fi

OS="$(uname -s)"
ARCH="$(uname -m)"

# Dynamically resolve the latest official GitHub Actions Runner version
RUNNER_VERSION="${RUNNER_VERSION:-$(curl -fsSL https://api.github.com/repos/actions/runner/releases/latest | grep -oE '"tag_name":\s*"v[0-9.]+"' | head -n 1 | sed -E 's/.*"v([0-9.]+)"/\1/')}"
RUNNER_VERSION="${RUNNER_VERSION:-2.323.0}"

case "${OS}:${ARCH}" in
  Darwin:arm64)
    PKG="actions-runner-osx-arm64-${RUNNER_VERSION}.tar.gz"
    RUNNER_LABELS="${RUNNER_LABELS:-self-hosted,macOS,ARM64,artss-dj,ipa}"
    ;;
  Darwin:x86_64)
    PKG="actions-runner-osx-x64-${RUNNER_VERSION}.tar.gz"
    RUNNER_LABELS="${RUNNER_LABELS:-self-hosted,macOS,X64,artss-dj,ipa}"
    ;;
  Linux:x86_64)
    PKG="actions-runner-linux-x64-${RUNNER_VERSION}.tar.gz"
    RUNNER_LABELS="${RUNNER_LABELS:-self-hosted,Linux,X64,artss-dj}"
    ;;
  Linux:aarch64)
    PKG="actions-runner-linux-arm64-${RUNNER_VERSION}.tar.gz"
    RUNNER_LABELS="${RUNNER_LABELS:-self-hosted,Linux,ARM64,artss-dj}"
    ;;
  *)
    echo "Unsupported platform: ${OS}:${ARCH}"
    exit 1
    ;;
esac

mkdir -p "${RUNNER_DIR}"
cd "${RUNNER_DIR}"

if [[ ! -f "./config.sh" ]]; then
  echo "Downloading GitHub Actions Runner v${RUNNER_VERSION} (${PKG})..."
  curl -fsSL -o "${PKG}" "https://github.com/actions/runner/releases/download/v${RUNNER_VERSION}/${PKG}"
  tar xzf "${PKG}"
  rm -f "${PKG}"
fi

echo "Registering '${RUNNER_NAME}' (${RUNNER_LABELS}) to ${REPO_URL}..."
./config.sh \
  --unattended \
  --replace \
  --url "${REPO_URL}" \
  --token "${RUNNER_TOKEN}" \
  --name "${RUNNER_NAME}" \
  --labels "${RUNNER_LABELS}"

echo "Installing as persistent 24/7 background service..."
if [[ "${OS}" == "Darwin" ]]; then
  ./svc.sh install
  ./svc.sh start
else
  sudo ./svc.sh install
  sudo ./svc.sh start
fi

echo ""
echo "Runner '${RUNNER_NAME}' is ONLINE!"
echo "Enable it in GitHub -> Settings -> Secrets and variables -> Actions -> Variables:"
if [[ "${OS}" == "Darwin" ]]; then
  echo "  USE_SELF_HOSTED_MAC_RUNNER = true   (for iOS .IPA builds on this Mac)"
else
  echo "  USE_SELF_HOSTED_RUNNER     = true   (for CI & Auto-Improve on this server)"
fi
