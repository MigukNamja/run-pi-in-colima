#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
. "$SCRIPT_DIR/lib/gate-common.sh"
. "$SCRIPT_DIR/lib/gate-preflight.sh"
. "$SCRIPT_DIR/lib/gate-env.sh"
. "$SCRIPT_DIR/lib/gate-slots.sh"
. "$SCRIPT_DIR/lib/gate-lazybase.sh"
. "$SCRIPT_DIR/lib/gate-load.sh"
cd "${CEZAR_ROOT:-$SCRIPT_DIR/../..}"
GATE_MAIN_PID=$$

usage() {
  printf '%s\n' "usage: bash vito/cezar/cezar-gate.sh cheap|scoped|scoped-baseline|suite-baseline|wholetree|coverage-capture|coverage-score|preflight|errored|infra|load <step> start|end" >&2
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
  local rc="$?"
  gate_in_main_shell || return 0
  if [ -n "${LOAD_STEP:-}" ]; then load_sample "$LOAD_STEP" end || echo "gate: the closing load sample for $LOAD_STEP was not taken" >&2; fi
  LOAD_STEP=""
  gate_failure_record "$rc"
  [ -z "${V8DIR:-}" ] || rm -rf "$V8DIR"
  [ "${GATE_OWNS_TMP:-0}" = 1 ] && [ -z "${CEZAR_GATE_TMP:-}" ] && [ -n "${CEZAR_GATE_TMP_RESOLVED:-}" ] && rm -rf "$CEZAR_GATE_TMP_RESOLVED"
  return 0
}

gate_suite_env() {
  require_gate_tmp
  env -u CEZAR_ROOT TMPDIR="$(gate_tmp)" "$@"
}

run_step() {
  local step="$1" base="$2" strict=""
  local listed; listed="$(gate_steps)"
  grep -qx "$step" <<<"$listed" && strict="--strict"
  gate_suite_env VERIFY_LOG="$(gate_tmp)/verify-$step.log" VERIFY_BASE="$base" VERIFY_HEAD=HEAD bash .github/scripts/verify-local.sh --only "$step" $strict
}

scoped_baseline() {
  local step out
  arm_marker
  require_gate_tmp
  : > tmp/step-baseline.txt
  for step in $(verify_steps); do
    case "$step" in suite|deps) continue ;; esac
    if out="$(run_step "$step" "$(git rev-parse HEAD)" 2>&1)"; then continue; fi
    abort_on_env_step "$step" "$out"
    abort_on_unattributable_step "$step" "$out"
    echo "$step" >> tmp/step-baseline.txt
  done
  printf '%s\n' "steps already failing at the fork point: $(tr '\n' ' ' < tmp/step-baseline.txt)"
}

scoped_step() {
  local step="$1" base="$2" rc=0 out
  admission_wait "$step"
  infra_run "$step" - run_step "$step" "$base"
  out="$INFRA_OUT" rc="$INFRA_RC"
  printf '%s\n' "$out" | tail -n 15
  [ "$rc" -ne 0 ] || return 0
  abort_on_infra "$step"
  abort_on_env_exit "$step" "$rc"
  abort_on_enospc "$step" "$out"
  abort_on_noexec "$step" "$out"
  abort_on_deadline "$step" "$out"
  abort_on_env_step "$step" "$out"
  if grep -qx "$step" tmp/step-baseline.txt; then
    printf '%s\n' "step $step was already failing at the fork point; not counted"
    return 0
  fi
  local reported=0
  gate_finding "step $step failed: $(first_reason_line "$out")" || reported=$?
  [ "$reported" = 1 ] || echo "gate: the finding for step $step was not recorded" >&2
  return 1
}

run_scoped_steps() {
  local base step failed=0
  arm_marker
  require_gate_tmp
  preflight
  base="$(fork_point)"
  [ -f tmp/step-baseline.txt ] || gate_die 2 "cezar-gate: tmp/step-baseline.txt is missing; the baseline check writes it"
  for step in "$@"; do
    scoped_step "$step" "$base" || failed=1
  done
  return "$failed"
}

cheap() {
  run_scoped_steps $CEZAR_CHEAP_STEPS
}

scoped() {
  run_scoped_steps $(verify_steps | grep -vx suite)
}

steps_failed() {
  grep -a -m1 '^   failed:' tmp/wholetree-out.txt | cut -d: -f2
}

steps_new_failing() {
  local step bad=""
  for step in $(steps_failed); do
    is_tolerated_step "$step" && continue
    grep -qx "$step" tmp/step-baseline.txt 2>/dev/null && continue
    bad="$bad $step"
  done
  printf '%s' "$bad"
}

wholetree_flaky_only() {
  [ -n "$(solo_attribute tmp/wholetree-tap.txt)" ] || return 1
  solo_confirm wholetree tmp/wholetree-tap.txt tmp/wholetree-real.txt
  [ ! -s tmp/wholetree-real.txt ]
}

run_whole() {
  local log rc=0 out="$1"
  shift
  slot_acquire
  log="$(gate_tmp)/verify-whole-$(basename "$out" .txt).log"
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

suite_baseline() {
  arm_marker
  require_gate_tmp
  local rc=0
  run_whole tmp/baseline-out.txt || rc=$?
  if [ "$rc" -ne 0 ]; then
    abort_on_enospc suite-baseline "$(cat tmp/baseline-out.txt)"
    abort_on_noexec suite-baseline "$(cat tmp/baseline-out.txt)"
  fi
  grep -aqE '^ *(ok|not ok) ' tmp/baseline-tap.txt || has_domain_summary tmp/baseline-tap.txt || { tail -n 40 tmp/baseline-out.txt; gate_die 2 "suite runner produced no TAP lines"; }
  solo_confirm baseline tmp/baseline-tap.txt tmp/suite-baseline.txt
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
  admission_wait wholetree
  slot_acquire
  infra_run wholetree tmp/wholetree-out.txt run_whole tmp/wholetree-out.txt "${args[@]}"
  rc="$INFRA_RC"
  tail -n 60 tmp/wholetree-out.txt
  [ "$rc" -ne 0 ] || return 0
  abort_on_infra wholetree
  abort_on_env_exit wholetree "$rc"
  abort_on_enospc wholetree "$(cat tmp/wholetree-out.txt)"
  abort_on_noexec wholetree "$(cat tmp/wholetree-out.txt)"
  abort_on_deadline wholetree "$(cat tmp/wholetree-out.txt)"
  abort_on_env_steps "$(steps_failed)" "$(cat tmp/wholetree-out.txt)"
  bad="$(steps_new_failing)"
  if [ -n "$bad" ] && wholetree_flaky_only; then bad=""; fi
  [ -z "$bad" ] || { gate_finding "steps failed:$bad: $(first_reason_line "$(cat tmp/wholetree-out.txt)")"; return 1; }
  return 0
}

capture_judge() {
  local rc="$1"; capture_diagnose tmp/capture-out.txt
  if [ "$rc" -ne 0 ]; then
    abort_on_enospc coverage-capture "$(cat tmp/capture-out.txt)"
    abort_on_noexec coverage-capture "$(cat tmp/capture-out.txt)"
    [ -n "$(titles tmp/capture-out.txt)" ] || gate_die 1 "capture failed with no failing test titles"
    grep -aqE '^# tests [0-9]+$' tmp/capture-out.txt && grep -aqE '^# cancelled 0$' tmp/capture-out.txt || { gate_finding "the coverage run did not complete: no TAP summary or cancelled tests, so the failing titles are not the whole picture"; exit 1; }
    new_failures tmp/capture-out.txt || exit 1
  else
    bash .github/scripts/suite-log-verdict.sh tmp/capture-out.txt || { gate_finding "suite log verdict refused the coverage run"; exit 1; }
  fi
}

capture_once() {
  rm -rf coverage "$V8DIR"
  mkdir -p coverage "$V8DIR"
  capture_run gate_suite_env CI=true NODE_V8_COVERAGE="$V8DIR" node .github/scripts/suite-guard.mjs "${CAP_GLOBS[@]}" > tmp/capture-out.txt 2>&1
}

coverage_capture() {
  local src globs=() g
  arm_marker
  rm -f tmp/covcapture.tree
  src="$(trusted_src)"
  local mod="$src/afksync/afksync-suitecfg.mjs"
  [ -f "$mod" ] || gate_die 2 "cezar-gate: gate imports $mod, absent from the fork-point tree $src"
  while IFS= read -r g; do
    globs+=("$g")
  done < <(node --input-type=module -e 'import { COVERAGE_CAPTURE_GLOBS as g } from "./'"$mod"'"; console.log(g.join("\n"))')
  [ "${#globs[@]}" -gt 0 ] || gate_die 2 "cezar-gate: no suite globs read from $src"
  CAP_GLOBS=("${globs[@]}")
  admission_wait coverage-capture
  slot_acquire
  local rc before
  require_gate_tmp
  V8DIR="$CEZAR_GATE_TMP_RESOLVED/v8cov.$$"
  before="$(repo_state)"
  infra_run coverage-capture tmp/capture-out.txt capture_once
  rc="$INFRA_RC"
  tail -n 20 tmp/capture-out.txt
  abort_on_infra coverage-capture
  capture_judge "$rc"
  [ "$before" = "$(repo_state)" ] || { gate_finding "the suite changed the repo it ran in (core.bare, core.worktree, HEAD or branch moved)"; exit 1; }
  node --max-old-space-size=8192 harness/lib/v8tolcov.mjs --v8 "$V8DIR" --out coverage --min-files 40 --strict
  rm -rf "$V8DIR"
  [ -s coverage/js-lcov.info ] || gate_die 1 "cezar-gate: capture exited 0 but wrote no coverage/js-lcov.info"
  capture_flaky_note
  git rev-parse 'HEAD^{tree}' > tmp/covcapture.tree
}

coverage_score() {
  local src
  src="$(trusted_src)"
  [ -s coverage/js-lcov.info ] || gate_die 2 "cezar-gate: no coverage/js-lcov.info; run coverage-capture first"
  mkdir -p tmp
  node "$src/diffcov.mjs" --root . --base "$(fork_point)" --head HEAD --lcov coverage/js-lcov.info --json tmp/diffcov.json
}

trap gate_cleanup EXIT
case "${1:-}" in preflight|errored|infra|load|"") ;; *) gate_failure_begin "$1"; LOAD_STEP="$1"; load_sample "$1" start || echo "gate: the opening load sample for $1 was not taken" >&2 ;; esac
case "${1:-}" in
  load) [ "$#" -eq 3 ] || usage; load_sample "$2" "$3" ;;
  cheap) cheap ;;
  scoped) scoped ;;
  scoped-baseline) scoped_baseline ;;
  suite-baseline) suite_baseline ;;
  wholetree) wholetree ;;
  coverage-capture) coverage_capture ;;
  coverage-score) coverage_score ;;
  preflight) preflight ;;
  errored) gate_errored ;;
  infra) gate_infra_abandoned ;;
  *) usage ;;
esac
