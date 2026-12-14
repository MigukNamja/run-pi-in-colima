#!/usr/bin/env bash
set -uo pipefail

VL_DIR="${BASH_SOURCE[0]%/*}"
[ "$VL_DIR" = "${BASH_SOURCE[0]}" ] && VL_DIR=.
VL_DIR="$(cd "$VL_DIR" && pwd)"

STEPS=(deps comments secrets assertions padding docscope zanityledger agentsbudget health ccn filelength zanity prefixgroup depgraph reachability complexity suite soft)
ONLY=()
LIST=0
STRICT=0
ALL=0
STAGED=0
DEPS_HINT=""

source "$VL_DIR/verifylocallib/tools.sh"
source "$VL_DIR/verifylocallib/hints.sh"
source "$VL_DIR/verifylocallib/deps.sh"
source "$VL_DIR/verifylocallib/steps.sh"
source "$VL_DIR/verifylocallib/prefixgroup.sh"
source "$VL_DIR/verifylocallib/zanity.sh"

usage() {
  printf '%s\n' "$(<"$VL_DIR/verifylocallib/usage.txt")"
}

while [ "$#" -gt 0 ]; do
  case "$1" in
    --list) LIST=1 ;;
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

if [ "$LIST" -eq 1 ]; then
  printf '%s\n' "${STEPS[@]}"
  exit 0
fi

ROOT="$(git rev-parse --show-toplevel 2>/dev/null)" || { printf 'verify-local: not inside a git worktree\n' >&2; exit 1; }
cd "$ROOT" || exit 1

source "$VL_DIR/verifylocallib/tmpdir.sh"
resolve_tmpdir || exit 75

BASE="${VERIFY_BASE:-origin/main}"
HEAD_REF="${VERIFY_HEAD:-HEAD}"
find "${TMPDIR:-/tmp}" -maxdepth 1 -name 'verify-local-*' -mmin +60 -exec rm -rf {} + 2>/dev/null || true
find "${TMPDIR:-/tmp}" -maxdepth 1 -name 'zanity-index-*' -mmin +60 -exec rm -rf {} + 2>/dev/null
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
trap print_soft_block EXIT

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
  case "$1" in
    deps) step_deps ;;
    comments) step_comments ;;
    secrets) step_secrets ;;
    assertions) step_assertions ;;
    padding) step_padding ;;
    docscope) step_docscope ;;
    zanityledger) step_zanityledger ;;
    agentsbudget) step_agentsbudget ;;
    *) dispatch_shape "$1" ;;
  esac
}

dispatch_shape() {
  case "$1" in
    health) step_health ;;
    ccn) step_ccn ;;
    filelength) step_filelength ;;
    zanity) step_zanity ;;
    prefixgroup) step_prefixgroup ;;
    reachability) step_reachability ;;
    complexity) step_complexity ;;
    *) dispatch_tail "$1" ;;
  esac
}

dispatch_tail() {
  case "$1" in
    depgraph) step_depgraph ;;
    suite) step_suite ;;
    soft) step_soft ;;
    *) printf 'verify-local: step %s has no routing arm\n' "$1" >&2; return 1 ;;
  esac
}

LANE_STEPS=(health reachability complexity suite)
LANE_ON=0

in_lane() {
  [ "$LANE_ON" -eq 1 ] || return 1
  local s
  for s in "${LANE_STEPS[@]}"; do [ "$s" = "$1" ] && return 0; done
  return 1
}

run_lane_step() {
  local started=$SECONDS rc
  dispatch "$1" > "$LOG.lane.$1.out" 2>&1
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
    dispatch "$step"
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
