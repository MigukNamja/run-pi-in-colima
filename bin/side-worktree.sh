#!/usr/bin/env bash
set -euo pipefail

name="${1:-}"
base="${2:-main}"
[[ "$name" =~ ^[A-Za-z0-9][A-Za-z0-9._-]*$ ]] || { echo "usage: bin/side-worktree.sh <name> [base]" >&2; exit 2; }

root="$(git rev-parse --show-toplevel)"
dest="$root/.scratch/$name"
mkdir -p "$root/.scratch"
git -C "$root" worktree add --lock --reason "side worktree $name: never prune" -b "work/$name" "$dest" "$base" >&2
echo "$dest"
