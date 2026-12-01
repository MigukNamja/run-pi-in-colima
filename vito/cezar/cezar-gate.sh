#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
. "$SCRIPT_DIR/lib/gate-common.sh"
. "$SCRIPT_DIR/lib/gate-preflight.sh"
. "$SCRIPT_DIR/lib/gate-env.sh"
cd "${CEZAR_ROOT:-$SCRIPT_DIR/../..}"

usage() {
  printf '%s\n' "usage: bash vito/cezar/cezar-gate.sh scoped|scoped-baseline|suite-baseline|wholetree|coverage-capture|coverage-score|preflight|errored" >&2
  exit 2
}

trusted_src() {
  if [ -d tmp/trusted/afk-run/src ]; then
    printf '%s\n' tmp/trusted/afk-run/src
  else
    printf '%s\n' afk-run/src
  fi
}

fork_point() {
  [ -s tmp/fork.sha ] || gate_die 2 "cezar-gate: tmp/fork.sha is missing; the deps check writes it"
  cat tmp/fork.sha
}

gate_steps() {
  node -p 'JSON.parse(require("fs").readFileSync("package.json","utf8")).scripts.gate.split(/ --only /).slice(1).map((x) => x.split(" ")[0]).join("\n")' 2>/dev/null
}

verify_steps() {
  bash .github/scripts/verify-local.sh --list 2>/dev/null | awk '{print $1}'
}

gate_tmp() {
  [ -n "${CEZAR_GATE_TMP_RESOLVED:-}" ] && { printf '%s\n' "$CEZAR_GATE_TMP_RESOLVED"; return 0; }
  local name cand
  name="$(basename "$PWD")"
  if [ -n "${CEZAR_GATE_TMP:-}" ]; then
    gate_tmp_usable "$CEZAR_GATE_TMP" || { printf '%s\n' "cezar-gate: CEZAR_GATE_TMP=$CEZAR_GATE_TMP is not writable" >&2; return 2; }
    printf '%s\n' "$CEZAR_GATE_TMP"
    return 0
  fi
  for cand in "${XDG_CACHE_HOME:+$XDG_CACHE_HOME/cezar-gate/$name}" "${HOME:+$HOME/.cache/cezar-gate/$name}" "${TMPDIR:+$TMPDIR/cezar-gate/$name}" "${CEZAR_GATE_STATE_TMP:-/state/tmp}/cezar-gate/$name"; do
    [ -n "$cand" ] || continue
    case "$cand/" in "$PWD"/*) continue ;; esac
    gate_tmp_roomy "$cand" && { printf '%s\n' "$cand"; return 0; }
  done
  cand="$(mktemp -d 2>/dev/null)" && gate_tmp_roomy "$cand" && { printf '%s\n' "$cand"; return 0; }
  printf '%s\n' "cezar-gate: no writable scratch directory with at least ${CEZAR_GATE_MIN_KB:-2097152}KB free outside the worktree (tried XDG_CACHE_HOME, \$HOME/.cache, TMPDIR, ${CEZAR_GATE_STATE_TMP:-/state/tmp}, mktemp); set CEZAR_GATE_TMP" >&2
  return 2
}

require_gate_tmp() {
  [ -z "${CEZAR_GATE_TMP_RESOLVED:-}" ] && GATE_OWNS_TMP=1
  CEZAR_GATE_TMP_RESOLVED="$(gate_tmp)" || { gate_tmp_report refused; ENV_KEEP=1; GATE_REASON="no writable scratch directory with enough free space (see tmp/gate-scratch.log)"; exit 2; }
  gate_tmp_report chose
  export CEZAR_GATE_TMP_RESOLVED
  gate_exec_probe "$CEZAR_GATE_TMP_RESOLVED" || { ENV_KEEP=1; gate_die 75 "cezar-gate: ENVIRONMENT FAILURE: scratch directory $CEZAR_GATE_TMP_RESOLVED cannot execute files (noexec); not a code failure, do not repair"; }
  trap -p EXIT | grep -q disarm_marker || trap gate_cleanup EXIT
}

gate_cleanup() {
  gate_failure_record "$?"
  [ "${GATE_OWNS_TMP:-0}" = 1 ] && [ -z "${CEZAR_GATE_TMP:-}" ] && [ -n "${CEZAR_GATE_TMP_RESOLVED:-}" ] && rm -rf "$CEZAR_GATE_TMP_RESOLVED"
  return 0
}

gate_suite_env() {
  require_gate_tmp
  env -u CEZAR_ROOT TMPDIR="$(gate_tmp)" "$@"
}

run_step() {
  local step="$1" base="$2" strict=""
  gate_steps | grep -qx "$step" && strict="--strict"
  gate_suite_env VERIFY_LOG="$(gate_tmp)/verify-$step.log" VERIFY_BASE="$base" VERIFY_HEAD=HEAD bash .github/scripts/verify-local.sh --only "$step" $strict
}

scoped_baseline() {
  local step
  require_gate_tmp
  : > tmp/step-baseline.txt
  for step in $(verify_steps); do
    case "$step" in suite|deps) continue ;; esac
    run_step "$step" "$(git rev-parse HEAD)" > /dev/null 2>&1 || echo "$step" >> tmp/step-baseline.txt
  done
  printf '%s\n' "steps already failing at the fork point: $(tr '\n' ' ' < tmp/step-baseline.txt)"
}

ENV_MARKER=tmp/environment-failure

arm_marker() {
  mkdir -p tmp && : > "$ENV_MARKER" || gate_die 2 "cezar-gate: cannot create $ENV_MARKER"
  trap disarm_marker EXIT
}

disarm_marker() {
  gate_cleanup
  [ "${ENV_KEEP:-0}" = 1 ] || rm -f "$ENV_MARKER"
}

keep_suite_logs() {
  local f dest=tmp/gate-logs
  mkdir -p "$dest" || return 0
  for f in "$(gate_tmp)"/verify-suite.log*; do
    [ -f "$f" ] && cp "$f" "$dest/"
  done
  printf '%s\n' "suite logs kept at $dest/ (the scratch path printed above is reaped)"
  printf '%s\n' "failing tests (first ${CEZAR_GATE_TITLES_MAX:-20}):"
  { cat "$dest"/verify-suite.log* "$2" 2>/dev/null; } | grep -aE '^ *not ok ' | sed -E 's/^ *not ok [0-9]+ - /  /' | sort -u | head -n "${CEZAR_GATE_TITLES_MAX:-20}" || true
  return 0
}

scoped_step() {
  local step="$1" base="$2" rc=0 out
  out="$(run_step "$step" "$base" 2>&1)" || rc=$?
  printf '%s\n' "$out" | tail -n 15
  [ "$rc" -ne 0 ] || return 0
  abort_on_env_exit "$step" "$rc"
  abort_on_enospc "$step" "$out"
  abort_on_noexec "$step" "$out"
  abort_on_deadline "$step" "$out"
  if [ "$step" = suite ]; then
    printf '%s\n' "$out" > tmp/scoped-suite-out.txt
    keep_suite_logs "$step" tmp/scoped-suite-out.txt
    [ -n "$(titles tmp/scoped-suite-out.txt)" ] && new_failures tmp/scoped-suite-out.txt && return 0
  elif grep -qx "$step" tmp/step-baseline.txt; then
    printf '%s\n' "step $step was already failing at the fork point; not counted"
    return 0
  fi
  gate_finding "step $step failed" || true
  return 1
}

scoped() {
  local base step failed=0
  arm_marker
  require_gate_tmp
  preflight
  base="$(fork_point)"
  [ -f tmp/step-baseline.txt ] || gate_die 2 "cezar-gate: tmp/step-baseline.txt is missing; the baseline check writes it"
  for step in $(verify_steps); do
    scoped_step "$step" "$base" || failed=1
  done
  return "$failed"
}

titles() {
  grep -aE '^ *not ok ' "$1" | sed -E 's/^ *not ok [0-9]+ - //' | sort -u
}

new_failures() {
  [ -f tmp/suite-baseline.txt ] || gate_die 2 "cezar-gate: tmp/suite-baseline.txt is missing; the baseline check writes it"
  local fresh
  fresh="$(comm -23 <(titles "$1") <(titles tmp/suite-baseline.txt))"
  if [ -n "$fresh" ]; then
    gate_finding "new failing tests since the baseline: $(printf '%s' "$fresh" | tr '\n' ';')" || true
    printf '%s\n' "$fresh"
    return 1
  fi
}

steps_new_failing() {
  local step bad=""
  for step in $(grep -a '^   failed:' tmp/wholetree-out.txt | head -1 | cut -d: -f2); do
    is_tolerated_step "$step" && continue
    grep -qx "$step" tmp/step-baseline.txt 2>/dev/null && continue
    bad="$bad $step"
  done
  printf '%s' "$bad"
}

run_whole() {
  local log rc=0 out="$1"
  shift
  log="$(gate_tmp)/verify-whole-$(basename "$1" .txt).log"
  rm -f "$log" "$log".host-*.log
  gate_suite_env VERIFY_LOG="$log" CI=true npm run verify -- --all --strict "$@" > "$out" 2>&1 || rc=$?
  collect_tap "$log" "$out"
  return "$rc"
}

collect_tap() {
  local f dest=tmp/gate-logs tap="${2%-out.txt}-tap.txt"
  mkdir -p "$dest"
  : > "$tap"
  for f in "$1" "$1".host-*.log; do
    [ -f "$f" ] || continue
    cp "$f" "$dest/"
    cat "$f" >> "$tap"
  done
  cat "$2" >> "$tap"
}

has_domain_summary() {
  grep -aEq '[0-9]+ domain suites passed, 0 failed, 0 could not run' "$1"
}

suite_baseline() {
  arm_marker
  require_gate_tmp
  local rc=0
  run_whole tmp/baseline-out.txt || rc=$?
  if [ "$rc" -ne 0 ]; then
    abort_on_enospc suite-baseline "$(cat tmp/baseline-out.txt)"
    abort_on_noexec suite-baseline "$(cat tmp/baseline-out.txt)"
  fi
  grep -aE '^ *(ok|not ok) ' tmp/baseline-tap.txt | grep -q . || has_domain_summary tmp/baseline-tap.txt || { tail -n 40 tmp/baseline-out.txt; gate_die 2 "suite runner produced no TAP lines"; }
  grep -aE '^ *not ok ' tmp/baseline-tap.txt > tmp/suite-baseline.txt || true
  printf '%s\n' "baseline failures: $(wc -l < tmp/suite-baseline.txt)"
}

wholetree() {
  local rc=0 bad step args=()
  arm_marker
  require_gate_tmp
  for step in $(verify_steps); do
    [ "$step" = suite ] || args+=(--only "$step")
  done
  [ "${#args[@]}" -gt 0 ] || return 0
  run_whole tmp/wholetree-out.txt "${args[@]}" || rc=$?
  tail -n 60 tmp/wholetree-out.txt
  [ "$rc" -ne 0 ] || return 0
  abort_on_env_exit wholetree "$rc"
  abort_on_enospc wholetree "$(cat tmp/wholetree-out.txt)"
  abort_on_noexec wholetree "$(cat tmp/wholetree-out.txt)"
  abort_on_deadline wholetree "$(cat tmp/wholetree-out.txt)"
  bad="$(steps_new_failing)"
  [ -z "$bad" ] || { gate_finding "steps failed:$bad"; return 1; }
  return 0
}

repo_state() {
  git config --get core.bare || true
  git config --get core.worktree || true
  git rev-parse HEAD || true
  git symbolic-ref -q HEAD || true
}

coverage_capture() {
  local src globs=() g
  arm_marker
  src="$(trusted_src)"
  local mod="$src/afksync/afksync-suitecfg.mjs"
  [ -f "$mod" ] || gate_die 2 "cezar-gate: gate imports $mod, absent from the fork-point tree $src"
  while IFS= read -r g; do
    globs+=("$g")
  done < <(node --input-type=module -e 'import { COVERAGE_CAPTURE_GLOBS as g } from "./'"$mod"'"; console.log(g.join("\n"))')
  [ "${#globs[@]}" -gt 0 ] || gate_die 2 "cezar-gate: no suite globs read from $src"
  rm -rf coverage
  mkdir -p coverage/v8
  local rc=0 before
  before="$(repo_state)"
  gate_suite_env CI=true NODE_V8_COVERAGE=coverage/v8 node .github/scripts/suite-guard.mjs "${globs[@]}" > tmp/capture-out.txt 2>&1 || rc=$?
  tail -n 20 tmp/capture-out.txt
  if [ "$rc" -ne 0 ]; then
    abort_on_enospc coverage-capture "$(cat tmp/capture-out.txt)"
    abort_on_noexec coverage-capture "$(cat tmp/capture-out.txt)"
    [ -n "$(titles tmp/capture-out.txt)" ] || gate_die 1 "capture failed with no failing test titles"
    grep -aqE '^# tests [0-9]+$' tmp/capture-out.txt && grep -aqE '^# cancelled 0$' tmp/capture-out.txt || { gate_finding "the coverage run did not complete: no TAP summary or cancelled tests, so the failing titles are not the whole picture"; exit 1; }
    new_failures tmp/capture-out.txt || exit 1
  else
    bash .github/scripts/suite-log-verdict.sh tmp/capture-out.txt || { gate_finding "suite log verdict refused the coverage run"; exit 1; }
  fi
  [ "$before" = "$(repo_state)" ] || { gate_finding "the suite changed the repo it ran in (core.bare, core.worktree, HEAD or branch moved)"; exit 1; }
  node --max-old-space-size=8192 harness/lib/v8tolcov.mjs --v8 coverage/v8 --out coverage --min-files 40 --strict
  [ -s coverage/js-lcov.info ] || gate_die 1 "cezar-gate: capture exited 0 but wrote no coverage/js-lcov.info"
}

coverage_score() {
  local src
  src="$(trusted_src)"
  [ -s coverage/js-lcov.info ] || gate_die 2 "cezar-gate: no coverage/js-lcov.info; run coverage-capture first"
  mkdir -p tmp
  node "$src/diffcov.mjs" --root . --base "$(fork_point)" --head HEAD --lcov coverage/js-lcov.info --json tmp/diffcov.json
}

trap gate_cleanup EXIT
case "${1:-}" in preflight|errored|"") ;; *) gate_failure_begin "$1" ;; esac
case "${1:-}" in
  scoped) scoped ;;
  scoped-baseline) scoped_baseline ;;
  suite-baseline) suite_baseline ;;
  wholetree) wholetree ;;
  coverage-capture) coverage_capture ;;
  coverage-score) coverage_score ;;
  preflight) preflight ;;
  errored) gate_errored ;;
  *) usage ;;
esac
