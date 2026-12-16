#!/usr/bin/env bash
set -uo pipefail

VL_DIR="${BASH_SOURCE[0]%/*}"
[ "$VL_DIR" = "${BASH_SOURCE[0]}" ] && VL_DIR=.
VL_DIR="$(cd "$VL_DIR" && pwd)"

STEP_REGISTRY="$VL_DIR/verifylocallib/steps.tsv"
STEPS=()
declare -A STEP_FUNC=()
declare -A STEP_CLASS=()
declare -A STEP_HINT=()
ONLY=()
LIST=0
CLASS=""
STRICT=0
ALL=0
STAGED=0
DEPS_HINT=""

step_row_fields() {
  local field
  for field in "$@"; do [ -n "$field" ] || return 1; done
  return 0
}

step_registry_load() {
  local line name class func hint
  [ -r "$STEP_REGISTRY" ] || { printf 'verify-local: %s is missing or unreadable\n' "$STEP_REGISTRY" >&2; return 1; }
  while IFS= read -r line || [ -n "$line" ]; do
    [ -n "$line" ] || continue
    IFS=$'\x1f' read -r name class func hint <<< "${line//$'\t'/$'\x1f'}"
    step_row_fields "$name" "$class" "$func" "$hint" || {
      printf 'verify-local: registry row "%s" is not four tab-separated fields\n' "$line" >&2
      return 1
    }
    [ "$func" = "step_$name" ] || {
      printf 'verify-local: registry row "%s" routes %s to %s, not step_%s\n' "$line" "$name" "$func" "$name" >&2
      return 1
    }
    [ -z "${STEP_FUNC[$name]+set}" ] || { printf 'verify-local: the registry names %s twice\n' "$name" >&2; return 1; }
    STEPS+=("$name")
    STEP_FUNC["$name"]="$func"
    STEP_CLASS["$name"]="$class"
    STEP_HINT["$name"]="$hint"
  done < "$STEP_REGISTRY"
  [ "${#STEPS[@]}" -gt 0 ] || { printf 'verify-local: %s declares no steps\n' "$STEP_REGISTRY" >&2; return 1; }
  return 0
}

step_registry_load || exit 1

source "$VL_DIR/verifylocallib/tools.sh"
source "$VL_DIR/verifylocallib/hints.sh"
source "$VL_DIR/verifylocallib/deps.sh"
source "$VL_DIR/verifylocallib/steps.sh"
source "$VL_DIR/verifylocallib/prefixgroup.sh"
source "$VL_DIR/verifylocallib/zanity.sh"
source "$VL_DIR/verifylocallib/gatecopy.sh"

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

for s in ${ONLY[@]+"${ONLY[@]}"}; do
  known=0
  for k in "${STEPS[@]}"; do [ "$s" = "$k" ] && known=1; done
  if [ "$known" -eq 0 ]; then
    printf 'verify-local: unknown step %s (known: %s)\n' "$s" "${STEPS[*]}" >&2
    exit 2
  fi
done

if [ -n "$CLASS" ] && [ "$LIST" -eq 0 ]; then
  printf 'verify-local: --class narrows --list, which was not asked for\n' >&2
  usage >&2
  exit 2
fi

if [ "$LIST" -eq 1 ]; then
  listed=0
  for s in "${STEPS[@]}"; do
    if [ -z "$CLASS" ] || [ "${STEP_CLASS[$s]}" = "$CLASS" ]; then
      printf '%s\n' "$s"
      listed=1
    fi
  done
  [ "$listed" -eq 1 ] || { printf 'verify-local: no step is in class %s — see %s\n' "$CLASS" "$STEP_REGISTRY" >&2; exit 2; }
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
declare -A SKIP_WHY=()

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

dispatch() {
  local func rc=0
  func="${STEP_FUNC[$1]:-}"
  if [ -z "$func" ] || ! declare -F "$func" >/dev/null 2>&1; then
    printf 'verify-local: step %s has no routing arm\n' "$1" >&2
    return 1
  fi
  "$func" || rc=$?
  return $rc
}

LANE_STEPS=(health reachability complexity suite)
LANE_ON=0

in_lane() {
  [ "$LANE_ON" -eq 1 ] || return 1
  local s
  for s in "${LANE_STEPS[@]}"; do [ "$s" = "$1" ] && return 0; done
  return 1
}

dispatch_here() {
  local s="$1"
  if [ -n "$GATECOPY_DIR" ] && gatecopy_judges "$s"; then
    ( cd "$GATECOPY_DIR" && dispatch "$s" )
  else
    dispatch "$s"
  fi
}

run_lane_step() {
  local started=$SECONDS rc
  dispatch_here "$1" > "$LOG.lane.$1.out" 2>&1
  rc=$?
  printf '%s %s\n' "$rc" "$((SECONDS - started))" > "$LOG.lane.$1.rc.tmp"
  mv "$LOG.lane.$1.rc.tmp" "$LOG.lane.$1.rc"
}

run_repowise_lane() {
  local s
  for s in health reachability complexity; do
    want "$s" && run_lane_step "$s"
  done
}

stream_lane_step() {
  local out="$LOG.lane.$1.out" seen=0 size done=0
  while [ "$done" -eq 0 ]; do
    [ -f "$LOG.lane.$1.rc" ] && done=1
    size=$(wc -c < "$out")
    if [ "$size" -gt "$seen" ]; then
      tail -c +"$((seen + 1))" "$out" | head -c "$((size - seen))"
      seen=$size
    fi
    [ "$done" -eq 0 ] && sleep 1
  done
}

gatecopy_setup

if [ "$ALL" -eq 1 ] && want suite; then
  LANE_ON=1
  rm -f "$LOG".lane.*
  for s in "${LANE_STEPS[@]}"; do : > "$LOG.lane.$s.out"; done
  run_repowise_lane &
  want suite && run_lane_step suite &
fi

for step in "${STEPS[@]}"; do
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
    SKIPPED+=("$step")
    SKIP_WHY["$step"]="the tool is missing: $step_hint"
    printf '   SKIP %s — %s\n' "$step" "$step_hint"
  elif [ "$rc" -eq 4 ]; then
    step_reason="$(verdict_reason "$step")"
    [ -n "$step_reason" ] || step_reason="no reason recorded in its gate-verdict line"
    SKIPPED+=("$step")
    SKIP_WHY["$step"]="the gate skipped by design: $step_reason (a skip is never a pass)"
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
  for step in "${SKIPPED[@]}"; do
    printf '   skipped: %s — %s\n' "$step" "${SKIP_WHY[$step]}"
  done
fi
printf '   local only — the hooks and this script are the executor; the macOS divergences still need a Mac\n'
exit 0
