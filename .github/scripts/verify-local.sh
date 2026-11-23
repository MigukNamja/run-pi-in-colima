#!/usr/bin/env bash
set -uo pipefail

VL_DIR="${BASH_SOURCE[0]%/*}"
[ "$VL_DIR" = "${BASH_SOURCE[0]}" ] && VL_DIR=.
VL_DIR="$(cd "$VL_DIR" && pwd)"

STEPS=(deps comments secrets assertions docscope workflows health ccn filelength prefixgroup depgraph reachability complexity suite runpath soft)
ONLY=()
LIST=0
STRICT=0
ALL=0
DEPS_HINT=""

source "$VL_DIR/verifylocallib/tools.sh"
source "$VL_DIR/verifylocallib/hints.sh"
source "$VL_DIR/verifylocallib/deps.sh"
source "$VL_DIR/verifylocallib/steps.sh"
source "$VL_DIR/verifylocallib/prefixgroup.sh"

usage() {
  printf '%s\n' "$(<"$VL_DIR/verifylocallib/usage.txt")"
}

while [ "$#" -gt 0 ]; do
  case "$1" in
    --list) LIST=1 ;;
    --strict) STRICT=1 ;;
    --all) ALL=1 ;;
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

BASE="${VERIFY_BASE:-origin/main}"
HEAD_REF="${VERIFY_HEAD:-HEAD}"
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
trap print_soft_block EXIT

pass() { PASSED+=("$1"); printf '   PASS %s\n' "$1"; }
fail_run() { FAILED+=("$1"); printf '   FAIL %s\n' "$1"; }

dispatch() {
  case "$1" in
    deps) step_deps ;;
    comments) step_comments ;;
    secrets) step_secrets ;;
    assertions) step_assertions ;;
    docscope) step_docscope ;;
    workflows) step_workflows ;;
    *) dispatch_shape "$1" ;;
  esac
}

dispatch_shape() {
  case "$1" in
    health) step_health ;;
    ccn) step_ccn ;;
    filelength) step_filelength ;;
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
    runpath) step_runpath ;;
    soft) step_soft ;;
  esac
}

for step in "${STEPS[@]}"; do
  want "$step" || continue
  printf '\n== %s\n' "$step"
  step_started=$SECONDS
  dispatch "$step"
  rc=$?
  printf '   took %s %ds\n' "$step" "$((SECONDS - step_started))"
  if [ "$rc" -eq 3 ] && [ "$STRICT" -eq 1 ]; then
    FAILED+=("$step")
    printf '   FAIL %s — the step cannot run here: %s\n' "$step" "$(hint_for "$step")"
  elif [ "$rc" -eq 3 ]; then
    SKIPPED+=("$step")
    printf '   SKIP %s — %s\n' "$step" "$(hint_for "$step")"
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
  printf '   skipped: %s (install the tool to cover them)\n' "${SKIPPED[*]}"
fi
printf '   local only — GitHub Actions is usage-blocked here, so this IS the executor; the macOS divergences still need a Mac\n'
exit 0
