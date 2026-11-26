#!/usr/bin/env bash
set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)"

for name in GITLEAKS_VERSION GITLEAKS_SHA256_X64 GITLEAKS_SHA256_ARM64 RW_VERSION; do
  [ -n "${!name:-}" ] || { printf '%s\n' "image-install: $name is not set" >&2; exit 2; }
done

. "$HERE/lib/tools.sh"

export CEZAR_BIN_DIR="${CEZAR_BIN_DIR:-/usr/local/bin}"

install_gitleaks
install_repowise

tool_has gitleaks "$GITLEAKS_VERSION" version || { printf '%s\n' "image-install: gitleaks $GITLEAKS_VERSION is not installed" >&2; exit 1; }
tool_has repowise "$RW_VERSION" || { printf '%s\n' "image-install: repowise $RW_VERSION is not installed" >&2; exit 1; }
printf '%s\n' "image tools ok"
