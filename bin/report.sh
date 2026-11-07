#!/usr/bin/env bash
set -uo pipefail

REPORT_OUT=""
REPORT_BASE="${REPORT_BASE:-origin/main}"
REPORT_STAMP="${REPORT_STAMP:-}"
ONLY=()

report_usage() {
  cat <<'USAGE'
usage: bin/report.sh [--only health|tests]... [--out DIR] [-h|--help]

One execution writes both of this repo's reports into .scratch/reports/<UTC stamp>/:

  health   code-health.md    repowise per-file scores and findings, recomputed over
                             the working tree (health --recompute --format md), so
                             a fresh clone needs no index
           health-gate.md    this change's findings against REPORT_BASE
           complexity.txt    npm run complexity (the A1-A4 graph baseline)
  tests    tests.log         the suite as TAP, run under the bash line tracer
           coverage/         per-file coverage tree, coverage/summary.txt is the table

env:
  REPORT_BASE      base ref for the health gate (default origin/main)
  REPORT_OUT       output directory (default .scratch/reports/<UTC stamp>)
  REPORT_STAMP     timestamp that names the default output directory
  REPORT_NPM       the npm program the steps shell out to (default npm)
  REPORT_BASHCOV   the line tracer (default test/lib/bashcov.sh)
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
SUMMARY="$OUT/SUMMARY.md"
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

report_health_scores() {
  local rw rc
  rw="$(report_find_repowise)"
  if [ -z "$rw" ]; then
    printf '%s\n' "# Code health — $STAMP" "" "repowise is not installed on this host." "" \
      "install: uv tool install repowise==0.60.1" >"$OUT/code-health.md"
    : >"$OUT/code-health.err"
    report_skip 'code health' 'repowise missing — install: uv tool install repowise==0.60.1 (ADR-0032 pins the version)'
    return 0
  fi
  {
    printf '%s\n\n' "# Code health — $STAMP"
    "$rw" health --recompute --format md
  } >"$OUT/code-health.md" 2>"$OUT/code-health.err"
  rc=$?
  if [ "$rc" -eq 0 ]; then
    report_pass 'code health' 'code-health.md'
  else
    report_fail 'code health' "repowise health exited $rc — code-health.err"
  fi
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

report_step_health() {
  report_health_scores
  report_health_gate
  report_complexity
}

report_step_tests() {
  local bc npm rc counts
  bc="${REPORT_BASHCOV:-$ROOT/test/lib/bashcov.sh}"
  npm="${REPORT_NPM:-npm}"
  if [ ! -f "$bc" ]; then
    report_skip 'tests' "no line tracer at $bc"
    return 0
  fi
  bash "$bc" --out "$OUT/coverage" -- "$npm" test -- --test-reporter=tap >"$OUT/tests.log" 2>&1
  rc=$?
  counts="$(grep -E '^# (tests|pass|fail|skipped) ' "$OUT/tests.log" 2>/dev/null | tr '\n' ' ')"
  case "$rc" in
    0) report_pass 'tests' "tests.log · ${counts:-no TAP summary}" ;;
    3) report_skip 'tests' "the tracer captured nothing (needs bash >= 4.2) — tests.log" ;;
    *) report_fail 'tests' "suite exit $rc · ${counts:-no TAP summary} — tests.log" ;;
  esac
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

if report_want health; then report_step_health; fi
if report_want tests; then report_step_tests; fi

{
  printf '\n%s\n\n' '## Artifacts'
  for f in code-health.md health-gate.md complexity.txt tests.log coverage-summary.txt; do
    [ -f "$OUT/$f" ] && printf '%s\n' "- \`$f\`"
  done
  [ -d "$OUT/coverage" ] && printf '%s\n' "- \`coverage/\` — per-file coverage tree (summary.txt is the table)"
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
