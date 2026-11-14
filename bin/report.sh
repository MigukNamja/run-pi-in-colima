#!/usr/bin/env bash
set -uo pipefail

REPORT_OUT=""
REPORT_BASE="${REPORT_BASE:-origin/main}"
REPORT_STAMP="${REPORT_STAMP:-}"
REPORT_TRACE=0
ONLY=()

report_usage() {
  cat <<'USAGE'
usage: bin/report.sh [--trace] [--only health|tests]... [--out DIR] [-h|--help]

One execution writes both of this repo's reports into .scratch/reports/<UTC stamp>/:

  tests    tests.log         the suite as TAP, under NODE_V8_COVERAGE (V8 follows
                             spawned children); the bash line tracer runs only
                             with --trace
           coverage/         js-lcov.info + js-coverage-summary.txt are the measured
                             .mjs lines; --trace adds coverage/summary.txt (the bash
                             line-coverage table) and bashcov-lcov.info (the same
                             lines as lcov, ingested beside js-lcov.info)
  health   code-health.md    repowise scores recomputed over the working tree
                             (health --recompute --format json), rendered by the
                             scoping layer: the whole-tree headline plus authored,
                             vendored (vito/front-end/) and rendered-mirror scopes;
                             repowise init (no editor setup) runs first when
                             .repowise/config.yaml is absent, then every capture
                             found is ingested; a refused ingest re-inits the
                             index once and retries before the basis falls back
                             to estimated
           health-gate.md    this change's findings against REPORT_BASE
           complexity.txt    npm run complexity (the A1-A4 graph baseline)

--trace adds the bash line tracer (and coverage/summary.txt, the bash table);
the default gives that table up and takes about one suite-length instead of
the traced run's minutes. --trace with --only health is accepted and does
nothing: no tests run, so there is nothing to trace.

Without an ingested capture the health report's "no test found reaching it"
column is pairing-based reach — a property of how the suites run modules —
not a coverage measurement; the basis line in the summary and the code-health
header says which one a reader is looking at.

env:
  REPORT_BASE      base ref for the health gate (default origin/main)
  REPORT_OUT       output directory (default .scratch/reports/<UTC stamp>)
  REPORT_STAMP     timestamp that names the default output directory
  REPORT_NPM       the npm program the steps shell out to (default npm)
  REPORT_BASHCOV   the line tracer (default test/lib/bashcov.sh; used only with --trace)
  REPORT_V8TOLCOV  the V8-to-lcov converter (default test/lib/v8tolcov.mjs)
  REPORT_HEALTHSCOPE
                   the scoping renderer (default test/lib/healthscope.mjs)
  REPORT_HEALTHPAIRS
                   the rendered-pair deriver (default test/lib/healthpairs.sh)
  REPORT_REPOWISE  the repowise program; a value that is not executable skips
                   the health steps, PATH and the pinned venv are the fallback

Exit 0 when every step that ran passed. A missing tool SKIPS loudly, naming
its install line, rather than failing — the local CI mirror's rule.
USAGE
}

report_die() {
  printf 'report: %s\n' "$1" >&2
  exit 2
}

while [ "$#" -gt 0 ]; do
  case "$1" in
    --only)
      [ "$#" -ge 2 ] || report_die '--only needs a step name (health, tests)'
      ONLY+=("$2")
      shift
      ;;
    --only=*)
      [ -n "${1#--only=}" ] || report_die '--only needs a step name (health, tests)'
      ONLY+=("${1#--only=}")
      ;;
    --out)
      [ "$#" -ge 2 ] || report_die '--out needs a directory'
      REPORT_OUT="$2"
      shift
      ;;
    --out=*)
      [ -n "${1#--out=}" ] || report_die '--out needs a directory'
      REPORT_OUT="${1#--out=}"
      ;;
    --trace) REPORT_TRACE=1 ;;
    --trace=*) report_die '--trace takes no value' ;;
    -h|--help) report_usage; exit 0 ;;
    *) printf 'report: unknown argument %s\n' "$1" >&2; report_usage >&2; exit 2 ;;
  esac
  shift
done

for s in ${ONLY[@]+"${ONLY[@]}"}; do
  case "$s" in
    health|tests) ;;
    *) report_die "unknown step $s (known: health, tests)" ;;
  esac
done

ROOT="$(git rev-parse --show-toplevel 2>/dev/null)" || {
  printf 'report: not inside a git worktree\n' >&2
  exit 1
}
cd "$ROOT" || exit 1

STAMP="${REPORT_STAMP:-$(date -u +%Y%m%dT%H%M%SZ)}"
OUT="${REPORT_OUT:-$ROOT/.scratch/reports/$STAMP}"
if [ -e "$OUT" ]; then
  n=2
  while [ -e "$OUT-$n" ]; do n=$((n + 1)); done
  OUT="$OUT-$n"
fi
mkdir -p "$OUT" || {
  printf 'report: cannot create %s\n' "$OUT" >&2
  exit 1
}
REPORT_V8TOLCOV="${REPORT_V8TOLCOV:-$ROOT/test/lib/v8tolcov.mjs}"
REPORT_HEALTHSCOPE="${REPORT_HEALTHSCOPE:-$ROOT/test/lib/healthscope.mjs}"
REPORT_HEALTHPAIRS="${REPORT_HEALTHPAIRS:-$ROOT/test/lib/healthpairs.sh}"
REPORT_SCOPING=""
SUMMARY="$OUT/SUMMARY.md"
REPORT_FRESHNESS_TITLES="Dockerfile.afk tracks the live provisioned copy with the pin recovered from it (freshness); Dockerfile tracks the live provisioned copy with the pins recovered from it (freshness)"
FAILED=()
SKIPPED=()
RAN=()

report_want() {
  [ "${#ONLY[@]}" -eq 0 ] && return 0
  local s
  for s in ${ONLY[@]+"${ONLY[@]}"}; do [ "$s" = "$1" ] && return 0; done
  return 1
}

report_mark() {
  local status="$1" step="$2" note="${3:-}"
  if [ -n "$note" ]; then
    printf '%s\n' "- **$status** \`$step\` — $note" >>"$SUMMARY"
    printf '   %-4s %s — %s\n' "$status" "$step" "$note"
  else
    printf '%s\n' "- **$status** \`$step\`" >>"$SUMMARY"
    printf '   %-4s %s\n' "$status" "$step"
  fi
}

report_pass() { RAN+=("$1"); report_mark PASS "$1" "${2:-}"; }
report_skip() { SKIPPED+=("$1"); report_mark SKIP "$1" "${2:-}"; }
report_fail() { FAILED+=("$1"); report_mark FAIL "$1" "${2:-}"; }
report_note() {
  printf '%s\n' "- **NOTE** \`$1\` — $2" >>"$SUMMARY"
  printf '   NOTE %s — %s\n' "$1" "$2"
}

report_find_repowise() {
  if [ -n "${REPORT_REPOWISE:-}" ]; then
    [ -x "$REPORT_REPOWISE" ] && printf '%s\n' "$REPORT_REPOWISE"
    return 0
  fi
  if command -v repowise >/dev/null 2>&1; then command -v repowise; return 0; fi
  if [ -x "$HOME/.local/repowise-venv/bin/repowise" ]; then
    printf '%s\n' "$HOME/.local/repowise-venv/bin/repowise"
    return 0
  fi
  return 1
}

report_health_frame() {
  printf '%s\n\n' "# Code health — $STAMP"
  printf '%s\n\n' "coverage basis: $REPORT_BASIS"
}

report_health_pass() {
  case "$REPORT_BASIS" in
    "measured — "*) report_pass 'code health' 'code-health.md' ;;
    "estimated — the measured capture"*) report_pass 'code health' "estimated: the coverage capture was not ingested — code-health.md" ;;
    *) report_pass 'code health' "estimated: no coverage input — code-health.md" ;;
  esac
}

report_health_scores() {
  local rw rc raw="$OUT/health-raw.json" md="$OUT/code-health.md" scoping="$OUT/scoping-line.txt" p
  local pairs=() pair_args=()
  rw="$(report_find_repowise)"
  if [ -z "$rw" ]; then
    report_health_frame >"$md"
    printf '%s\n' "repowise is not installed on this host." "" "install: uv tool install repowise==0.60.1" >>"$md"
    : >"$OUT/code-health.err"
    report_skip 'code health' 'repowise missing — install: uv tool install repowise==0.60.1 (ADR-0032 pins the version)'
    return 0
  fi
  "$rw" health --recompute --format json >"$raw" 2>"$OUT/code-health.err"
  rc=$?
  if [ "$rc" -eq 0 ]; then
    if [ -f "$REPORT_HEALTHPAIRS" ]; then
      while IFS= read -r p; do pairs+=("$p"); done < <(bash "$REPORT_HEALTHPAIRS" "$ROOT")
    fi
    for p in ${pairs[@]+"${pairs[@]}"}; do pair_args+=("--pair" "$p"); done
    if node "$REPORT_HEALTHSCOPE" --json "$raw" ${pair_args[@]+"${pair_args[@]}"} --stamp "$STAMP" --basis "$REPORT_BASIS" --scoping "$scoping" >"$md" 2>"$OUT/healthscope.err"; then
      REPORT_SCOPING="$(cat "$scoping" 2>/dev/null)"
    else
      report_health_frame >"$md"
      printf '%s\n\n' "scoping unavailable — the scoping layer could not read this repowise output (healthscope.err); the raw scores follow:" >>"$md"
      cat "$raw" >>"$md"
      REPORT_SCOPING="scoping: unavailable — the scoping layer could not read this repowise output; the raw scores are in code-health.md"
    fi
    report_health_pass
    return 0
  fi
  report_health_frame >"$md"
  cat "$raw" >>"$md"
  report_fail 'code health' "repowise health exited $rc — code-health.err"
  return 0
}

report_health_gate() {
  local rw rc
  rw="$(report_find_repowise)"
  if [ -z "$rw" ]; then
    report_skip 'health gate' 'repowise missing — see the code health install line'
    return 0
  fi
  if ! git rev-parse --verify --quiet "$REPORT_BASE" >/dev/null; then
    : >"$OUT/health-gate.md"
    report_skip 'health gate' "base $REPORT_BASE does not resolve in this worktree"
    return 0
  fi
  "$rw" health check "$REPORT_BASE...HEAD" --format markdown >"$OUT/health-gate.md" 2>"$OUT/health-gate.err"
  rc=$?
  case "$rc" in
    0) report_pass 'health gate' "health-gate.md — nothing at or above high against $REPORT_BASE" ;;
    1) report_fail 'health gate' "findings introduced by $REPORT_BASE...HEAD — health-gate.md" ;;
    *) report_skip 'health gate' "not evaluable (repowise exit $rc) — health-gate.err" ;;
  esac
  return 0
}

report_complexity() {
  local npm rc
  npm="${REPORT_NPM:-npm}"
  "$npm" run --silent complexity >"$OUT/complexity.txt" 2>&1
  rc=$?
  if [ "$rc" -eq 0 ]; then
    report_pass 'complexity' 'complexity.txt'
  else
    report_fail 'complexity' "npm run complexity exited $rc — complexity.txt"
  fi
  return 0
}

report_coverage_ingest() {
  local rw="$1"
  shift
  : >"$OUT/coverage-ingest.log"
  if [ ! -f "$ROOT/.repowise/config.yaml" ]; then
    "$rw" init --no-editor-setup >>"$OUT/coverage-ingest.log" 2>&1
  fi
  "$rw" coverage add "$@" >>"$OUT/coverage-ingest.log" 2>&1
  local rc=$?
  if [ "$rc" -ne 0 ]; then
    printf '%s\n' "coverage add exited $rc — .repowise/config.yaml present does not mean the index exists or knows this worktree; running 'repowise init --no-editor-setup' once and retrying the same ingest" >>"$OUT/coverage-ingest.log"
    "$rw" init --no-editor-setup >>"$OUT/coverage-ingest.log" 2>&1
    "$rw" coverage add "$@" >>"$OUT/coverage-ingest.log" 2>&1
    rc=$?
  fi
  return "$rc"
}

report_basis_text() {
  local -a files=("$@")
  case "${files[*]}" in
    *"bashcov-lcov.info"*)
      if [ "${#files[@]}" -eq 2 ]; then
        REPORT_BASIS="measured — coverage/js-lcov.info (V8 line coverage including spawned child processes) and coverage/bashcov-lcov.info (the bash tracer's candidate lines) were ingested before scoring; for .mjs and shell (bin/*.sh) files the untested column is a coverage measurement"
      else
        REPORT_BASIS="measured — coverage/bashcov-lcov.info (the bash tracer's candidate lines) was ingested before scoring; for shell (bin/*.sh) files the untested column is a coverage measurement"
      fi
      ;;
    *)
      REPORT_BASIS="measured — coverage/js-lcov.info (this report's suite run, V8 line coverage including spawned child processes) was ingested before scoring; for .mjs files the untested column is a coverage measurement"
      ;;
  esac
}

report_coverage_basis() {
  local rw rc
  local -a files=()
  rw="$(report_find_repowise)"
  [ -f "$OUT/coverage/js-lcov.info" ] && files+=("$OUT/coverage/js-lcov.info")
  [ -f "$OUT/coverage/bashcov-lcov.info" ] && files+=("$OUT/coverage/bashcov-lcov.info")
  if [ "${#files[@]}" -eq 0 ]; then
    REPORT_BASIS="estimated — no JS/TS or shell line coverage was ingested for this report; the untested column is pairing-based reach (the suites spawn child processes and run temp-dir copies, which import-graph pairing cannot see), not a coverage measurement"
  elif [ -z "$rw" ]; then
    REPORT_BASIS="measured capture, unconsumed — coverage capture exists (this report's suite run) but repowise is missing, so the scores below were not recomputed against it"
  elif report_coverage_ingest "$rw" "${files[@]}"; then
    report_basis_text "${files[@]}"
  else
    rc=$?
    REPORT_BASIS="estimated — the measured capture (coverage/) could not be ingested (repowise coverage add exited $rc even after one 'repowise init --no-editor-setup' re-init and retry — coverage-ingest.log)"
  fi
}
report_step_health() {
  report_coverage_basis
  report_health_scores
  report_health_gate
  report_complexity
}

report_step_jscoverage() {
  local v8="$OUT/coverage/v8" line
  if [ ! -d "$v8" ] || [ -z "$(find "$v8" -maxdepth 1 -name '*.json' -print -quit 2>/dev/null)" ]; then
    report_skip 'js coverage' 'no V8 coverage was captured for this run (node too old, or the tests step did not run)'
    return 0
  fi
  if ! node "$REPORT_V8TOLCOV" --v8 "$v8" --out "$OUT/coverage" >"$OUT/js-coverage.err" 2>&1; then
    report_fail 'js coverage' "converter exited nonzero — js-coverage.err"
    return 0
  fi
  line="$(head -n 1 "$OUT/coverage/js-summary.txt")"
  cp "$OUT/coverage/js-summary.txt" "$OUT/js-coverage-summary.txt"
  report_pass 'js coverage' "$line — js-coverage-summary.txt"
}

report_suite_run() {
  local cmd=()
  if [ "$REPORT_TRACE" -eq 1 ]; then
    cmd=(bash "$1" --out "$OUT/coverage" --)
  fi
  NODE_V8_COVERAGE="$OUT/coverage/v8" NODE_OPTIONS="$(printf '%s' "${NODE_OPTIONS-}" | sed -E 's/(^|[[:space:]])--test-reporter(-destination)?((=[^[:space:]]*)|([[:space:]]+[^[:space:]]*))?/\1/g') --test-skip-pattern=\\(freshness\\)\$" ${cmd[@]+"${cmd[@]}"} "$2" test -- --test-reporter=tap >"$OUT/tests.log" 2>&1
}

report_step_tests() {
  local bc npm rc counts n disclosure
  bc="${REPORT_BASHCOV:-$ROOT/test/lib/bashcov.sh}"
  npm="${REPORT_NPM:-npm}"
  if [ "$REPORT_TRACE" -eq 1 ] && [ ! -f "$bc" ]; then
    report_skip 'tests' "no line tracer at $bc"
    return 0
  fi
  report_suite_run "$bc" "$npm"
  rc=$?
  counts="$(grep -E '^# (tests|pass|fail|skipped) ' "$OUT/tests.log" 2>/dev/null | tr '\n' ' ')"
  n="$(printf '%s' "$REPORT_FRESHNESS_TITLES" | awk -F'; ' '{print NF}')"
  disclosure="excludes $n host-provisioning checks via NODE_OPTIONS --test-skip-pattern='\\(freshness\\)\$' — $REPORT_FRESHNESS_TITLES — plain npm test on the host still runs them, so a green report does not mean the host render matched"
  if [ "$rc" -eq 0 ]; then
    report_pass 'tests' "tests.log · ${counts:-no TAP summary} · $disclosure"
  elif [ "$rc" -eq 3 ] && [ "$REPORT_TRACE" -eq 1 ]; then
    report_skip 'tests' "the tracer captured nothing (needs bash >= 4.2) — tests.log"
  else
    report_fail 'tests' "suite exit $rc · ${counts:-no TAP summary} · $disclosure"
  fi
  [ -f "$OUT/coverage/summary.txt" ] && cp "$OUT/coverage/summary.txt" "$OUT/coverage-summary.txt"
  return 0
}

report_step_coverage() {
  local table="$OUT/coverage/summary.txt" total
  if [ "$REPORT_TRACE" -ne 1 ]; then
    report_skip 'coverage' 'the bash line tracer was not requested (pass --trace) — js-coverage is unaffected'
  elif [ ! -d "$OUT/coverage" ]; then
    report_skip 'coverage' 'absent — the tests step was skipped (no line tracer ran), so no coverage tree exists'
  elif [ ! -f "$table" ]; then
    report_skip 'coverage' 'empty — the tracer wrote no coverage table (the suite exited before it was written, or the tracer captured nothing); coverage/ holds only the trace tree'
  else
    total="$(sed -n 's/^TOTAL[[:space:]]*//p' "$table" | head -n 1 | tr -s ' ')"
    [ -n "$total" ] && report_pass 'coverage' "measured · TOTAL $total — coverage/summary.txt" || report_pass 'coverage' 'measured — coverage/summary.txt'
  fi
  return 0
}

report_coverage_artifact() {
  local c=""
  [ -d "$OUT/coverage" ] || return 0
  if [ "$REPORT_TRACE" -eq 1 ]; then
    [ -f "$OUT/coverage/summary.txt" ] || c="not produced: summary.txt (the bash table — the tracer wrote none)"
  else
    c="not produced: summary.txt (the bash table — pass --trace to measure it)"
  fi
  [ -f "$OUT/coverage/js-lcov.info" ] || c="$c${c:+; }not produced: js-lcov.info (the measured .mjs lines — no capture was converted)"
  if [ "$REPORT_TRACE" -eq 1 ]; then
    [ -f "$OUT/coverage/bashcov-lcov.info" ] || c="$c${c:+; }not produced: bashcov-lcov.info (the measured shell lines — the tracer wrote none)"
  fi
  if [ -n "$c" ]; then
    printf '%s\n' "- \`coverage/\` — per-file coverage tree; $c"
  else
    printf '%s\n' "- \`coverage/\` — per-file coverage tree (summary.txt is the bash table, js-lcov.info the measured .mjs lines, bashcov-lcov.info the measured shell lines)"
  fi
}

report_host_render_stamp() {
  local file="$1" want="$2" got=""
  [ -n "$want" ] || { printf 'unknown\n'; return 0; }
  [ -r "$file" ] || { printf 'unknown\n'; return 0; }
  got="$(sed -nE 's/^# ADR-0010 render stamp: tpl [^ ]+ sha256:([0-9a-f]{64}).*/\1/p' "$file" | head -n 1)"
  if [ -z "$got" ]; then
    printf 'unknown\n'
  elif [ "$got" = "$want" ]; then
    printf 'ok\n'
  else
    printf 'stale\n'
  fi
  return 0
}

report_host_render_notes() {
  local pim="$ROOT/bin/lib/pimirror.sh" host="$ROOT/.sandcastle" df want
  [ -f "$pim" ] && . "$pim"
  for df in Dockerfile Dockerfile.afk; do
    if [ "$df" = Dockerfile ]; then
      want="${PIMIRROR_TPL_SHA_DOCKERFILE:-}"
    else
      want="${PIMIRROR_TPL_SHA_DOCKERFILE_AFK:-}"
    fi
    case "$(report_host_render_stamp "$host/$df" "$want")" in
      ok) ;;
      *) report_note 'host render' ".sandcastle/$df host render stale — ./bin/init-repo.sh . --skip-build" ;;
    esac
  done
  return 0
}

branch="$(git rev-parse --abbrev-ref HEAD 2>/dev/null)" || branch=unknown
head="$(git rev-parse --short HEAD 2>/dev/null)" || head=unknown
{
  printf '%s\n\n' "# Report — $STAMP"
  printf '%s\n' "- repo: \`$ROOT\`"
  printf '%s\n' "- branch: \`$branch\`"
  printf '%s\n' "- head: \`$head\`"
  printf '%s\n' "- base: \`$REPORT_BASE\`"
  printf '%s\n\n' "- generated: $(date -u +%Y-%m-%dT%H:%M:%SZ)"
  printf '%s\n\n' '## Steps'
} >"$SUMMARY"

REPORT_BASIS=""

if report_want tests; then report_step_tests; report_step_coverage; report_step_jscoverage; fi
if report_want health; then report_step_health; fi
report_host_render_notes

{
  printf '\n%s\n\n' '## Artifacts'
  for f in code-health.md health-gate.md complexity.txt tests.log coverage-summary.txt js-coverage-summary.txt coverage-ingest.log; do
    [ -f "$OUT/$f" ] && printf '%s\n' "- \`$f\`"
  done
  report_coverage_artifact
  if [ -n "$REPORT_BASIS" ]; then
    printf '\n%s\n\n' '## Coverage basis'
    printf '%s\n' "coverage basis: $REPORT_BASIS"
  fi
  if [ -n "$REPORT_SCOPING" ]; then
    printf '\n%s\n\n' '## Scoping'
    printf '%s\n' "$REPORT_SCOPING"
  fi
  printf '\n%s\n\n' '## Verdict'
  printf '%s\n' "- ${#RAN[@]} passed, ${#FAILED[@]} failed, ${#SKIPPED[@]} skipped"
} >>"$SUMMARY"

printf '\n== report\n'
printf '   %d passed, %d failed, %d skipped\n' "${#RAN[@]}" "${#FAILED[@]}" "${#SKIPPED[@]}"
printf '   %s\n' "$SUMMARY"
if [ "${#FAILED[@]}" -gt 0 ]; then
  printf '   failed: %s\n' "${FAILED[*]}"
  exit 1
fi
if [ "${#SKIPPED[@]}" -gt 0 ]; then
  printf '   skipped: %s (install the tool to cover them)\n' "${SKIPPED[*]}"
fi
exit 0
