#!/usr/bin/env bash
set -uo pipefail

REPORT_OUT=""
REPORT_BASE="${REPORT_BASE:-origin/main}"
REPORT_STAMP="${REPORT_STAMP:-}"
REPORT_TRACE=0
ONLY=()
REPORTLIB_DIR="$(cd "${BASH_SOURCE[0]%/*}/lib/reportlib" && pwd)"

source "$REPORTLIB_DIR/markers.sh"
source "$REPORTLIB_DIR/repowise.sh"
source "$REPORTLIB_DIR/../repowisepin.sh"; RW_HINT="$(repowise_install_hint)"
source "$REPORTLIB_DIR/health.sh"
source "$REPORTLIB_DIR/coverage.sh"
source "$REPORTLIB_DIR/../image/pimirrorlib/stamp.sh"
source "$REPORTLIB_DIR/hostrender.sh"
source "$REPORTLIB_DIR/summary.sh"

report_usage() { cat "$REPORTLIB_DIR/usage.txt"; }

report_die() { printf 'report: %s\n' "$1" >&2; exit 2; }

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

ROOT="$(git rev-parse --show-toplevel 2>/dev/null)" || { printf 'report: not inside a git worktree\n' >&2; exit 1; }
cd "$ROOT" || exit 1

STAMP="${REPORT_STAMP:-$(date -u +%Y%m%dT%H%M%SZ)}"
OUT="${REPORT_OUT:-$ROOT/.scratch/reports/$STAMP}"
if [ -e "$OUT" ]; then n=2; while [ -e "$OUT-$n" ]; do n=$((n + 1)); done; OUT="$OUT-$n"; fi
mkdir -p "$OUT" || { printf 'report: cannot create %s\n' "$OUT" >&2; exit 1; }
REPORT_V8TOLCOV="${REPORT_V8TOLCOV:-$ROOT/harness/lib/v8tolcov.mjs}"
REPORT_HEALTHSCOPE="${REPORT_HEALTHSCOPE:-$ROOT/harness/lib/healthscope.mjs}"
REPORT_HEALTHPAIRS="${REPORT_HEALTHPAIRS:-$ROOT/harness/lib/healthpairs.sh}"
REPORT_SCOPING="" SUMMARY="$OUT/SUMMARY.md"
REPORT_FRESHNESS_TITLES="Dockerfile.afk tracks the live provisioned copy with the pin recovered from it (freshness); Dockerfile tracks the live provisioned copy with the pins recovered from it (freshness)"
FAILED=() SKIPPED=() RAN=()

report_suite_run() {
  local cmd=()
  if [ "$REPORT_TRACE" -eq 1 ]; then
    cmd=(bash "$1" --out "$OUT/coverage" --)
  fi
  NODE_V8_COVERAGE="$OUT/coverage/v8" NODE_OPTIONS="$(printf '%s' "${NODE_OPTIONS-}" | sed -E 's/(^|[[:space:]])--test-reporter(-destination)?((=[^[:space:]]*)|([[:space:]]+[^[:space:]]*))?/\1/g') --test-skip-pattern=\\(freshness\\)\$" ${cmd[@]+"${cmd[@]}"} "$2" test >"$OUT/tests.log" 2>&1
}

report_step_tests() {
  local bc npm rc counts n disclosure
  bc="${REPORT_BASHCOV:-$ROOT/harness/lib/bashcov.sh}"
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
