#!/usr/bin/env bash
set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
source "$REPO_ROOT/bin/lib/storebootstrap.sh" || { printf '%s\n' "ERROR: bin/lib/storebootstrap.sh missing — re-pull (git pull) or re-clone, then re-run bin/bootstrap-store.sh." >&2; exit 1; }
sb_bootstrap_main "$REPO_ROOT" "$@"
