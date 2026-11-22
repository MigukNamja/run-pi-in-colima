#!/usr/bin/env bash
set -euo pipefail

path="${1:-}"
[[ -n "$path" ]] || { echo "usage: bin/worktree-rm.sh <worktree-path>" >&2; exit 2; }

root="$(git rev-parse --show-toplevel)"
git -C "$root" worktree unlock "$path" 2>/dev/null || true
git -C "$root" worktree remove --force --force "$path"
