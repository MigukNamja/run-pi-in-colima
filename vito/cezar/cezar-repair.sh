#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
. "$SCRIPT_DIR/lib/gate-common.sh"
cd "${CEZAR_ROOT:-$SCRIPT_DIR/../..}"

usage() {
  printf '%s\n' "usage: bash vito/cezar/cezar-repair.sh snapshot|progress|context|indeterminate" >&2
  exit 2
}

state() {
  { git rev-parse 'HEAD^{tree}'; git status --porcelain --untracked-files=no; } | cksum
}

snapshot() {
  mkdir -p tmp
  state > tmp/repair-state.txt
  rm -f tmp/repair-indeterminate
}

progress() {
  [ -f tmp/repair-state.txt ] || { printf '%s\n' "cezar-repair: tmp/repair-state.txt is missing; snapshot writes it" >&2; exit 2; }
  [ "$(state)" = "$(cat tmp/repair-state.txt)" ] || { rm -f tmp/repair-indeterminate; return 0; }
  rerun_failed_gates && return 0
  case $? in
    2)
      : > tmp/repair-indeterminate
      printf '%s\n' "the repair session ended with no diff and no gate recorded a failure to re-run; nothing shows the refusal persists, so the pipeline re-runs every gate and the push"
      return 0
      ;;
  esac
  printf '%s\n' "the repair session ended with no diff and the failed gate still fails"
  return 1
}

indeterminate() {
  [ -f tmp/repair-indeterminate ] || { echo "not indeterminate: the last repair did not end without a diff and without evidence"; return 1; }
  [ -s tmp/push-out.txt ] || { echo "not indeterminate: no refused push output to classify"; return 1; }
  grep -aq 'test timed out after [0-9]*ms\|exceeded [0-9]*s' tmp/push-out.txt || { echo "not indeterminate: the refusal names no timeout"; return 1; }
  ! grep -aq "failureType: 'testCodeFailure'" tmp/push-out.txt || { echo "not indeterminate: the refusal carries an assertion failure"; return 1; }
  echo "indeterminate, not a code failure: the refused push timed out under load and the repair session found nothing to change"
}

rerun_failed_gates() {
  local f step found=2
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
  local chosen
  chosen="$(grep -a '^chosen=' tmp/gate-scratch.log 2>/dev/null | tail -n 1 | cut -d= -f2)" || chosen=""
  printf '%s\n' "$chosen"
}

fingerprint() {
  local dir
  for dir in "${TMPDIR:-/tmp}" "$(chosen_scratch)"; do
    [ -n "$dir" ] && [ -d "$dir" ] || continue
    echo "-- $dir"
    findmnt -T "$dir" 2>&1 | tail -n 2 || echo "findmnt could not read the mount holding $dir"
    df -Pk "$dir" 2>&1 | tail -n 1 || echo "df could not read the space on $dir"
  done
}

buckets() {
  local f found matches=""
  for f in tmp/wholetree-out.txt tmp/capture-out.txt; do
    [ -f "$f" ] || continue
    found="$(grep -aE '^ *(not ok|FAIL)|^   failed:|Error|EACCES|EPERM|ENOSPC|noexec|Permission denied' "$f")" || found=""
    if [ -n "$found" ]; then matches="${matches:+$matches$'\n'}$found"; fi
  done
  if [ -z "$matches" ]; then return 0; fi
  printf '%s\n' "$matches" | grep -avE "^ *(FAIL|failed:) +($(tolerated_pattern))( |$)" | sed -E 's#(/[^ /:]+){2,}#<path>#g; s/[0-9]+/N/g' | sort | uniq -c | sort -rn | head -n 15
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
  indeterminate) indeterminate ;;
  *) usage ;;
esac
