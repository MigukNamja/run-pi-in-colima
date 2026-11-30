#!/usr/bin/env bash
set -euo pipefail

cd "$(dirname "${BASH_SOURCE[0]}")/../.."

usage() {
  printf '%s\n' "usage: bash vito/cezar/cezar-gate.sh scoped|scoped-baseline|suite-baseline|wholetree|coverage-capture|coverage-score" >&2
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
  [ -s tmp/fork.sha ] || { printf '%s\n' "cezar-gate: tmp/fork.sha is missing; the deps check writes it" >&2; exit 2; }
  cat tmp/fork.sha
}

gate_steps() {
  node -p 'JSON.parse(require("fs").readFileSync("package.json","utf8")).scripts.gate.split(/ --only /).slice(1).map((x) => x.split(" ")[0]).join("\n")' 2>/dev/null
}

verify_steps() {
  bash .github/scripts/verify-local.sh --list 2>/dev/null | awk '{print $1}'
}

gate_tmp_usable() {
  mkdir -p "$1" 2>/dev/null && [ -w "$1" ]
}

gate_tmp_roomy() {
  local free
  gate_tmp_usable "$1" || return 1
  free="$(df -Pk "$1" 2>/dev/null | awk 'NR==2{print $4}')"
  case "$free" in ''|*[!0-9]*) return 1 ;; esac
  [ "$free" -ge "${CEZAR_GATE_MIN_KB:-2097152}" ] && return 0
  rmdir "$1" 2>/dev/null
  return 1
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

gate_tmp_report() {
  local name="$(basename "$PWD")" out="${1:-chose}"
  mkdir -p tmp 2>/dev/null || return 0
  {
    echo "== gate scratch $out =="
    df -Pk /tmp ${TMPDIR:+"$TMPDIR"} /state/tmp "${XDG_CACHE_HOME:-/dev/null}" "${HOME:-/dev/null}/.cache" 2>&1 || true
    echo "TMPDIR=${TMPDIR:-} HOME=${HOME:-} XDG_CACHE_HOME=${XDG_CACHE_HOME:-} CEZAR_GATE_TMP=${CEZAR_GATE_TMP:-} MIN_KB=${CEZAR_GATE_MIN_KB:-2097152} name=$name"
    [ -n "${CEZAR_GATE_TMP_RESOLVED:-}" ] && { echo "chosen=$CEZAR_GATE_TMP_RESOLVED"; df -Pk "$CEZAR_GATE_TMP_RESOLVED" 2>&1 || true; }
  } >> tmp/gate-scratch.log 2>&1
  return 0
}

require_gate_tmp() {
  [ -z "${CEZAR_GATE_TMP_RESOLVED:-}" ] && GATE_OWNS_TMP=1
  CEZAR_GATE_TMP_RESOLVED="$(gate_tmp)" || { gate_tmp_report refused; ENV_KEEP=1; exit 2; }
  gate_tmp_report chose
  export CEZAR_GATE_TMP_RESOLVED
  trap -p EXIT | grep -q disarm_marker || trap gate_cleanup EXIT
}

gate_cleanup() {
  [ "${GATE_OWNS_TMP:-0}" = 1 ] && [ -z "${CEZAR_GATE_TMP:-}" ] && [ -n "${CEZAR_GATE_TMP_RESOLVED:-}" ] && rm -rf "$CEZAR_GATE_TMP_RESOLVED"
  return 0
}

run_step() {
  local step="$1" base="$2" strict=""
  gate_steps | grep -qx "$step" && strict="--strict"
  require_gate_tmp
  TMPDIR="$(gate_tmp)" VERIFY_LOG="$(gate_tmp)/verify-$step.log" VERIFY_BASE="$base" VERIFY_HEAD=HEAD bash .github/scripts/verify-local.sh --only "$step" $strict
}

scoped_baseline() {
  local step
  require_gate_tmp
  : > tmp/step-baseline.txt
  for step in $(verify_steps); do
    case "$step" in runpath|suite|deps) continue ;; esac
    run_step "$step" "$(git rev-parse HEAD)" > /dev/null 2>&1 || echo "$step" >> tmp/step-baseline.txt
  done
  printf '%s\n' "steps already failing at the fork point: $(tr '\n' ' ' < tmp/step-baseline.txt)"
}

ENV_MARKER=tmp/environment-failure

arm_marker() {
  mkdir -p tmp && : > "$ENV_MARKER" || { printf '%s\n' "cezar-gate: cannot create $ENV_MARKER" >&2; exit 2; }
  trap disarm_marker EXIT
}

disarm_marker() {
  gate_cleanup
  [ "${ENV_KEEP:-0}" = 1 ] || rm -f "$ENV_MARKER"
}

probe_full() {
  head -c 65536 /dev/zero > "$1" 2>/dev/null && { rm -f "$1"; return 1; }
  rm -f "$1" 2>/dev/null
  return 0
}

gate_disk_full() {
  local dir
  [ -n "${CEZAR_GATE_PROBE:-}" ] && { probe_full "$CEZAR_GATE_PROBE"; return; }
  for dir in "$(gate_tmp)" "${TMPDIR:-}" "$(node -p 'require("os").tmpdir()' 2>/dev/null)"; do
    [ -n "$dir" ] && [ -d "$dir" ] || continue
    probe_full "$dir/.probe.$$" && return 0
  done
  return 1
}

abort_on_env_exit() {
  [ "$2" -eq 75 ] || return 0
  ENV_KEEP=1
  printf '%s\n' "cezar-gate: ENVIRONMENT FAILURE: step $1 reported no usable temp directory (exit 75); not a code failure, do not repair" >&2
  exit 75
}

abort_on_enospc() {
  printf '%s\n' "$2" | grep -qaiE 'ENOSPC|no space left on device' || return 0
  gate_disk_full || return 0
  ENV_KEEP=1
  printf '%s\n' "cezar-gate: ENVIRONMENT FAILURE: step $1 ran out of disk space (ENOSPC); not a code failure, do not repair" >&2
  exit 75
}

abort_on_deadline() {
  local line domain secs done
  line="$(printf '%s\n' "$2" | grep -aE '^ *FAIL .* — exceeded [0-9]+s' | head -1 || true)"
  [ -n "$line" ] || return 0
  domain="$(printf '%s\n' "$line" | sed -E 's/^ *FAIL ([^ ]+) — exceeded.*/\1/')"
  secs="$(printf '%s\n' "$line" | sed -E 's/.*exceeded ([0-9]+)s.*/\1/')"
  done="$(printf '%s\n' "$2" | grep -acE '^ *(not )?ok ' || true)"
  ENV_KEEP=1
  printf '%s\n' "suite-deadline: domain $domain" > "$ENV_MARKER"
  printf '%s\n' "cezar-gate: ENVIRONMENT FAILURE: step $1 domain $domain was killed at its ${secs}s deadline after ${done} tests completed; the baseline comparison was not possible; not a code failure, do not repair" >&2
  exit 75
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

scoped() {
  local base step out rc failed=0
  arm_marker
  require_gate_tmp
  base="$(fork_point)"
  [ -f tmp/step-baseline.txt ] || { printf '%s\n' "cezar-gate: tmp/step-baseline.txt is missing; the baseline check writes it" >&2; exit 2; }
  for step in $(verify_steps); do
    [ "$step" = runpath ] && continue
    rc=0
    out="$(run_step "$step" "$base" 2>&1)" || rc=$?
    printf '%s\n' "$out" | tail -n 15
    [ "$rc" -ne 0 ] || continue
    abort_on_env_exit "$step" "$rc"
    abort_on_enospc "$step" "$out"
    abort_on_deadline "$step" "$out"
    if [ "$step" = suite ]; then
      printf '%s\n' "$out" > tmp/scoped-suite-out.txt
      keep_suite_logs "$step" tmp/scoped-suite-out.txt
      [ -n "$(titles tmp/scoped-suite-out.txt)" ] && new_failures tmp/scoped-suite-out.txt && continue
    elif grep -qx "$step" tmp/step-baseline.txt; then
      printf '%s\n' "step $step was already failing at the fork point; not counted"
      continue
    fi
    printf '%s\n' "step $step failed"
    failed=1
  done
  return "$failed"
}

titles() {
  grep -aE '^ *not ok ' "$1" | sed -E 's/^ *not ok [0-9]+ - //' | sort -u
}

new_failures() {
  [ -f tmp/suite-baseline.txt ] || { printf '%s\n' "cezar-gate: tmp/suite-baseline.txt is missing; the baseline check writes it" >&2; exit 2; }
  local fresh
  fresh="$(comm -23 <(titles "$1") <(titles tmp/suite-baseline.txt))"
  if [ -n "$fresh" ]; then
    printf '%s\n' "new failing tests since the baseline:" "$fresh"
    return 1
  fi
}

steps_new_failing() {
  local step bad=""
  for step in $(grep -a '^   failed:' tmp/wholetree-out.txt | head -1 | cut -d: -f2); do
    case "$step" in suite|runpath) continue ;; esac
    grep -qx "$step" tmp/step-baseline.txt 2>/dev/null && continue
    bad="$bad $step"
  done
  printf '%s' "$bad"
}

run_whole() {
  TMPDIR="$(gate_tmp)" CI=true npm run verify -- --all --strict > "$1" 2>&1
}

suite_baseline() {
  arm_marker
  require_gate_tmp
  run_whole tmp/baseline-out.txt || true
  grep -aE '^ *(ok|not ok) ' tmp/baseline-out.txt | grep -q . || { printf '%s\n' "suite runner produced no TAP lines"; tail -n 40 tmp/baseline-out.txt; exit 2; }
  grep -aE '^ *not ok ' tmp/baseline-out.txt > tmp/suite-baseline.txt || true
  printf '%s\n' "baseline failures: $(wc -l < tmp/suite-baseline.txt)"
}

wholetree() {
  local rc=0 bad
  arm_marker
  require_gate_tmp
  run_whole tmp/wholetree-out.txt || rc=$?
  tail -n 60 tmp/wholetree-out.txt
  [ "$rc" -ne 0 ] || return 0
  abort_on_env_exit wholetree "$rc"
  abort_on_enospc wholetree "$(cat tmp/wholetree-out.txt)"
  abort_on_deadline wholetree "$(cat tmp/wholetree-out.txt)"
  bad="$(steps_new_failing)"
  [ -z "$bad" ] || { printf '%s\n' "steps failed:$bad"; return 1; }
  grep -aq '^   failed:.*\bsuite\b' tmp/wholetree-out.txt || return 0
  [ -n "$(titles tmp/wholetree-out.txt)" ] || { printf '%s\n' "suite failed with no failing test titles"; return 1; }
  new_failures tmp/wholetree-out.txt
}

coverage_capture() {
  local src globs=() g
  arm_marker
  src="$(trusted_src)"
  local mod="$src/afksync/afksync-suitecfg.mjs"
  [ -f "$mod" ] || { printf '%s\n' "cezar-gate: gate imports $mod, absent from the fork-point tree $src" >&2; exit 2; }
  while IFS= read -r g; do
    globs+=("$g")
  done < <(node --input-type=module -e 'import { COVERAGE_CAPTURE_GLOBS as g } from "./'"$mod"'"; console.log(g.join("\n"))')
  [ "${#globs[@]}" -gt 0 ] || { printf '%s\n' "cezar-gate: no suite globs read from $src" >&2; exit 2; }
  rm -rf coverage
  mkdir -p coverage/v8
  local rc=0
  NODE_V8_COVERAGE=coverage/v8 node .github/scripts/suite-guard.mjs "${globs[@]}" > tmp/capture-out.txt 2>&1 || rc=$?
  tail -n 20 tmp/capture-out.txt
  if [ "$rc" -ne 0 ]; then
    abort_on_enospc coverage-capture "$(cat tmp/capture-out.txt)"
    [ -n "$(titles tmp/capture-out.txt)" ] || { printf '%s\n' "capture failed with no failing test titles"; exit 1; }
    new_failures tmp/capture-out.txt || exit 1
  fi
  node --max-old-space-size=8192 harness/lib/v8tolcov.mjs --v8 coverage/v8 --out coverage --min-files 40 --strict
  [ -s coverage/js-lcov.info ] || { printf '%s\n' "cezar-gate: capture exited 0 but wrote no coverage/js-lcov.info" >&2; exit 1; }
}

coverage_score() {
  local src
  src="$(trusted_src)"
  [ -s coverage/js-lcov.info ] || { printf '%s\n' "cezar-gate: no coverage/js-lcov.info; run coverage-capture first" >&2; exit 2; }
  mkdir -p tmp
  node "$src/diffcov.mjs" --root . --base "$(fork_point)" --head HEAD --lcov coverage/js-lcov.info --json tmp/diffcov.json
}

case "${1:-}" in
  scoped) scoped ;;
  scoped-baseline) scoped_baseline ;;
  suite-baseline) suite_baseline ;;
  wholetree) wholetree ;;
  coverage-capture) coverage_capture ;;
  coverage-score) coverage_score ;;
  *) usage ;;
esac
