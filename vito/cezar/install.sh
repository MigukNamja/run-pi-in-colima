#!/usr/bin/env bash
set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)"
VITO_ROOT="$(cd "$HERE/../.." && pwd -P)"

usage() {
  printf '%s\n' "usage: bash vito/cezar/install.sh [--check] <target-repo>" >&2
  exit 2
}

mode=install
TARGET=""
while [ "$#" -gt 0 ]; do
  case "$1" in
    --check) mode=check ;;
    -*) usage ;;
    *) [ -z "$TARGET" ] || usage; TARGET="$1" ;;
  esac
  shift
done
[ -n "$TARGET" ] || usage
[ -d "$TARGET" ] || { printf '%s\n' "install: $TARGET is not a directory" >&2; exit 2; }
TARGET="$(cd "$TARGET" && pwd -P)"

[ "$mode" = install ] && for gate in vito/cezar/cezar-gate.sh .github/scripts/verify-local.sh; do
  [ -f "$TARGET/$gate" ] || {
    printf '%s\n' "install: $TARGET is not a clone of this repo ($gate is absent); vito start supports only clones of this repo" >&2
    exit 2
  }
done

. "$VITO_ROOT/bin/lib/platform.sh"
. "$VITO_ROOT/bin/lib/gitleakspin.sh"
. "$VITO_ROOT/bin/lib/repowisepin.sh"
. "$VITO_ROOT/bin/lib/zanitynotice.sh"
. "$HERE/lib/report.sh"
. "$HERE/lib/tools.sh"
. "$HERE/lib/probes.sh"
. "$HERE/lib/scripts.sh"
. "$HERE/lib/setup.sh"

export PATH="${CEZAR_BIN_DIR:-$HOME/.local/bin}:$PATH"

RW_VERSION="$(repowise_pin)"

run_checks() {
  check_workflow
  tools_host_checks
  ZANITY_MANIFEST="$TARGET/vito/cezar/lib/tools.list" zanitynotice_report || echo "install: the zanity notice report did not run" >&2
  check_plain gh
  check_plain jq
  check_git
  check_node
  check_bash
  check_libs
  check_lifecycle
  check_esbuild
  check_memory
  check_proxy_warning
  check_scripts
}

if [ "$mode" = install ]; then
  install_workflow
  install_libs
  install_lifecycle
fi

run_checks
if [ "$MISSING" -gt 0 ]; then
  printf '%s\n' "$MISSING gap(s) found" >&2
  exit 1
fi
printf '%s\n' "all ok"
