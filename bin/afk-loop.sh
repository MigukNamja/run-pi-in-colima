#!/usr/bin/env bash
set -euo pipefail

AFKLOOP_SELF="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$AFKLOOP_SELF/.." && pwd)"

failures=0
for i in {1..20}; do
  printf 'afk-loop: run %d/20\n' "$i"
  "$REPO_ROOT/bin/afk.sh" || failures=$((failures + 1))
done

if (( failures > 0 )); then
  printf 'afk-loop: %d of 20 runs failed\n' "$failures"
  exit 1
fi

printf 'afk-loop: all 20 runs finished\n'
