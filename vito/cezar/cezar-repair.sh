#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
. "$SCRIPT_DIR/lib/gate-common.sh"
cd "${CEZAR_ROOT:-$SCRIPT_DIR/../..}"

usage() {
  printf '%s\n' "usage: bash vito/cezar/cezar-repair.sh snapshot|progress|context" >&2
  exit 2
}

state() {
  { git rev-parse 'HEAD^{tree}'; git status --porcelain --untracked-files=no; } | cksum
}

snapshot() {
  mkdir -p tmp
  state > tmp/repair-state.txt
}

progress() {
  [ -f tmp/repair-state.txt ] || { printf '%s\n' "cezar-repair: tmp/repair-state.txt is missing; snapshot writes it" >&2; exit 2; }
  [ "$(state)" = "$(cat tmp/repair-state.txt)" ] || return 0
  rerun_failed_gates && return 0
  printf '%s\n' "the repair session ended with no diff and the failed gate still fails"
  return 1
}

rerun_failed_gates() {
  local f step found=1
  for f in tmp/gate-failure.*.txt; do
    [ -f "$f" ] || continue
    step="$(sed -n 's/^step=//p' "$f" | head -1)"
    [ -n "$step" ] || continue
    found=0
    CEZAR_ROOT="$PWD" bash "${CEZAR_REPAIR_GATE:-$SCRIPT_DIR/cezar-gate.sh}" "$step" > /dev/null 2>&1 || return 1
  done
  return "$found"
}

chosen_scratch() {
  grep -a '^chosen=' tmp/gate-scratch.log 2>/dev/null | tail -n 1 | cut -d= -f2 || true
}

fingerprint() {
  local dir
  for dir in "${TMPDIR:-/tmp}" "$(chosen_scratch)"; do
    [ -n "$dir" ] && [ -d "$dir" ] || continue
    echo "-- $dir"
    findmnt -T "$dir" 2>&1 | tail -n 2 || true
    df -Pk "$dir" 2>&1 | tail -n 1 || true
  done
}

buckets() {
  local f
  for f in tmp/wholetree-out.txt tmp/capture-out.txt; do
    [ -f "$f" ] || continue
    grep -aE '^ *(not ok|FAIL)|^   failed:|Error|EACCES|EPERM|ENOSPC|noexec|Permission denied' "$f" || true
  done | grep -avE "^ *(FAIL|failed:) +($(tolerated_pattern))( |$)" | sed -E 's#(/[^ /:]+){2,}#<path>#g; s/[0-9]+/N/g' | sort | uniq -c | sort -rn | head -n 15
}

context() {
  echo "environment fingerprint:"
  fingerprint
  echo "gate failure records (the gate's own account of why it refused):"
  cat tmp/gate-failure.*.txt 2>/dev/null || echo "(none)"
  echo "failure signatures (count, signature):"
  buckets
}

case "${1:-}" in
  snapshot) snapshot ;;
  progress) progress ;;
  context) context ;;
  *) usage ;;
esac
