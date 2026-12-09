#!/usr/bin/env bash
set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)"

for name in GITLEAKS_VERSION GITLEAKS_SHA256_X64 GITLEAKS_SHA256_ARM64 RW_VERSION MARKDOWN_VERSION; do
  [ -n "${!name:-}" ] || { printf '%s\n' "image-install: $name is not set" >&2; exit 2; }
done

. "$HERE/lib/tools.sh"
. "$HERE/lib/release.sh"

export CEZAR_BIN_DIR="${CEZAR_BIN_DIR:-/usr/local/bin}"

tools_install_all || { printf '%s\n' "image-install: a tool install failed" >&2; exit 1; }
tools_census || { printf '%s\n' "image-install: the tool census failed" >&2; exit 1; }
printf '%s\n' "image tools ok"
