#!/usr/bin/env bash
set -uo pipefail

VL_DIR="${BASH_SOURCE[0]%/*}"
[ "$VL_DIR" = "${BASH_SOURCE[0]}" ] && VL_DIR=.
VL_DIR="$(cd "$VL_DIR" && pwd)"

source "$VL_DIR/verifylocallib/registry.sh"
ONLY=()
LIST=0
CLASS=""
STRICT=0
ALL=0
STAGED=0
DEPS_HINT=""

step_registry_load || exit 1

source "$VL_DIR/verifylocallib/tools.sh"
source "$VL_DIR/verifylocallib/hints.sh"
source "$VL_DIR/verifylocallib/deps.sh"
source "$VL_DIR/verifylocallib/steps.sh"
source "$VL_DIR/verifylocallib/prefixgroup.sh"
source "$VL_DIR/verifylocallib/zanity.sh"
source "$VL_DIR/verifylocallib/gatecopy.sh"
source "$VL_DIR/verifylocallib/lanes.sh"

repo_location_scrub || exit 1

usage() {
  printf '%s\n' "$(<"$VL_DIR/verifylocallib/usage.txt")"
}

while [ "$#" -gt 0 ]; do
  case "$1" in
    --list) LIST=1 ;;
    --class)
      if [ "$#" -lt 2 ] || [ -z "$2" ]; then printf 'verify-local: --class needs a class name\n' >&2; exit 2; fi
      CLASS="$2"
      shift
      ;;
    --strict) STRICT=1 ;;
    --all) ALL=1 ;;
    --staged) STAGED=1 ;;
    --only)
      if [ "$#" -lt 2 ] || [ -z "$2" ]; then printf 'verify-local: --only needs a step name\n' >&2; exit 2; fi
      ONLY+=("$2")
      shift
      ;;
    --only=*)
      if [ -z "${1#--only=}" ]; then printf 'verify-local: --only needs a step name\n' >&2; exit 2; fi
      ONLY+=("${1#--only=}")
      ;;
    -h|--help) usage; exit 0 ;;
    *) printf 'verify-local: unknown argument %s\n' "$1" >&2; usage >&2; exit 2 ;;
  esac
  shift
done

want() {
  [ "${#ONLY[@]}" -eq 0 ] && return 0
  local s
  for s in "${ONLY[@]}"; do [ "$s" = "$1" ] && return 0; done
  return 1
}

reg_check_unknown ${ONLY[@]+"${ONLY[@]}"} || exit 2

if [ -n "$CLASS" ] && [ "$LIST" -eq 0 ]; then
  printf 'verify-local: --class narrows --list, which was not asked for\n' >&2
  usage >&2
  exit 2
fi

if [ "$LIST" -eq 1 ]; then
  reg_list "$CLASS" || exit 2
  exit 0
fi

ROOT="$(git rev-parse --show-toplevel 2>/dev/null)" || { printf 'verify-local: not inside a git worktree\n' >&2; exit 1; }
cd "$ROOT" || exit 1

source "$VL_DIR/verifylocallib/tmpdir.sh"
resolve_tmpdir || exit 75

BASE="${VERIFY_BASE:-origin/main}"
HEAD_REF="${VERIFY_HEAD:-HEAD}"
find "${TMPDIR:-/tmp}" -maxdepth 1 -name 'verify-local-*' -mmin +60 -exec rm -rf {} + 2>/dev/null
find "${TMPDIR:-/tmp}" -maxdepth 1 -name 'zanity-index-*' -mmin +60 -exec rm -rf {} + 2>/dev/null
find /tmp -maxdepth 1 -name 'verify-local-gatecopy-*' -mmin +120 -exec rm -rf {} + 2>/dev/null
LOG="${VERIFY_LOG:-$(mktemp -t verify-local-XXXXXX.log)}"
mkdir -p "$(dirname "$LOG")"
FAILED=()
PASSED=()
SKIPPED=()

SOFT_OUT="${VERIFY_SOFT_FILE:-$LOG.soft}"
rm -f "$SOFT_OUT"
print_soft_block() {
  [ -n "${VERIFY_SOFT_FILE:-}" ] && return 0
  [ -s "$SOFT_OUT" ] && { printf '\n'; cat "$SOFT_OUT"; }
  rm -f "$SOFT_OUT"
  return 0
}
exit_report() {
  print_soft_block
  gatecopy_teardown
}
trap exit_report EXIT

pass() { PASSED+=("$1"); printf '   PASS %s\n' "$1"; }
fail_run() { FAILED+=("$1"); printf '   FAIL %s\n' "$1"; }

verdict_reason() {
  node -e '
    const fs = require("fs");
    let reason = "";
    try {
      const lines = fs.readFileSync(process.argv[1], "utf8").split("\n");
      for (const line of lines) {
        if (!line.startsWith("gate-verdict: ")) continue;
        let v = null;
        try { v = JSON.parse(line.slice("gate-verdict: ".length)); } catch { continue; }
        if (v && v.status === "skip" && v.reason) { reason = v.reason; break; }
      }
    } catch {}
    process.stdout.write(reason);
  ' "$LOG.$1" 2>/dev/null
}

gatecopy_setup

if [ "$ALL" -eq 1 ] && want suite; then
  LANE_ON=1
  rm -f "$LOG".lane.*
  for s in "${LANE_STEPS[@]}"; do : > "$LOG.lane.$s.out"; done
  run_repowise_lane &
  want suite && run_lane_step suite &
fi

for rec in "${STEPS[@]}"; do
  step="${rec%%$'\t'*}"
  want "$step" || continue
  printf '\n== %s\n' "$step"
  if in_lane "$step"; then
    stream_lane_step "$step"
    read -r rc took_secs < "$LOG.lane.$step.rc"
    printf '   took %s %ds\n' "$step" "$took_secs"
  else
    step_started=$SECONDS
    dispatch_here "$step"
    rc=$?
    printf '   took %s %ds\n' "$step" "$((SECONDS - step_started))"
  fi
  if [ "$rc" -eq 3 ] && [ "$STRICT" -eq 1 ]; then
    FAILED+=("$step")
    printf '   FAIL %s — the step cannot run here: %s\n' "$step" "$(hint_for "$step")"
  elif [ "$rc" -eq 3 ]; then
    step_hint="$(hint_for "$step")"
    SKIPPED+=("$step"$'\t'"the tool is missing: $step_hint")
    printf '   SKIP %s — %s\n' "$step" "$step_hint"
  elif [ "$rc" -eq 4 ]; then
    step_reason="$(verdict_reason "$step")"
    [ -n "$step_reason" ] || step_reason="no reason recorded in its gate-verdict line"
    SKIPPED+=("$step"$'\t'"the gate skipped by design: $step_reason (a skip is never a pass)")
    printf '   SKIP %s — the gate reported a skip verdict (policy: allowed, never a pass)\n' "$step"
  elif [ "$rc" -eq 0 ]; then
    pass "$step"
  else
    fail_run "$step"
  fi
done

printf '\n== summary\n'
printf '   %d passed, %d failed, %d skipped\n' "${#PASSED[@]}" "${#FAILED[@]}" "${#SKIPPED[@]}"
if [ "${#FAILED[@]}" -gt 0 ]; then
  printf '   failed: %s\n' "${FAILED[*]}"
  exit 1
fi
if [ "${#SKIPPED[@]}" -gt 0 ]; then
  for rec in "${SKIPPED[@]}"; do
    printf '   skipped: %s — %s\n' "${rec%%$'\t'*}" "${rec#*$'\t'}"
  done
fi
printf '   local only — the hooks and this script are the executor; the macOS divergences still need a Mac\n'
exit 0
