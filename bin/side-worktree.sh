#!/usr/bin/env bash
set -euo pipefail

name="${1:-}"
base="${2:-main}"
[[ "$name" =~ ^[A-Za-z0-9][A-Za-z0-9._-]*$ ]] || { echo "usage: bin/side-worktree.sh <name> [base]" >&2; exit 2; }

root="$(git rev-parse --show-toplevel)"
source "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/lib/hookwire.sh"
hookwire_wire "$root"
dest="$root/.scratch/$name"
mkdir -p "$root/.scratch"
git -C "$root" worktree add --lock --reason "side worktree $name: never prune" -b "work/$name" "$dest" "$base" >&2
[[ ! -d "$root/.githooks" ]] || hookwire_wired "$dest" || { echo "core.hooksPath does not resolve to .githooks in $dest — run: git config core.hooksPath .githooks" >&2; exit 1; }
echo "$dest"
