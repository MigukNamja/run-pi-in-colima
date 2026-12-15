#!/usr/bin/env bash
set -euo pipefail

path="${1:-}"
[[ -n "$path" ]] || { echo "usage: bin/worktree-rm.sh <worktree-path>" >&2; exit 2; }

root="$(git rev-parse --show-toplevel)"
lockrc=0
git -C "$root" worktree unlock "$path" 2>/dev/null || lockrc=$?
if [[ $lockrc -ne 0 ]]; then
  printf 'worktree-rm: %s was not unlocked (rc %s) — the remove below fails if it is locked\n' "$path" "$lockrc" >&2
fi
git -C "$root" worktree remove --force --force "$path"
