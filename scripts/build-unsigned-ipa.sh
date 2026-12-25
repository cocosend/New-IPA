#!/usr/bin/env bash
set -euo pipefail

# Backward-compatible delegate to the canonical Part 6 release pipeline script.
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
exec "${SCRIPT_DIR}/build_unsigned_ipa.sh" "$@"
