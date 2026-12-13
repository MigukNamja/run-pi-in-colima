report_health_frame() {
  printf '%s\n\n%s\n\n' "# Code health — $STAMP" "coverage basis: $REPORT_BASIS"
}

report_health_pass() {
  case "${REPORT_BASIS_STATE:-}" in
    measured-js|measured-shell|measured-both) report_pass 'code health' 'code-health.md' ;;
    unconsumed) report_pass 'code health' "estimated: the coverage capture was not consumed — code-health.md" ;;
    estimated-ingest-failed) report_pass 'code health' "estimated: the coverage capture was not ingested — code-health.md" ;;
    estimated-no-input) report_pass 'code health' "estimated: no coverage input — code-health.md" ;;
    *) report_fail 'code health' "the coverage basis carried no state token — bin/lib/reportlib/coverage.sh names one for every basis it emits" ;;
  esac
}

report_health_scores() {
  local rw rc raw="$OUT/health-raw.json" md="$OUT/code-health.md" scoping="$OUT/scoping-line.txt" p
  local pairs=() pair_args=()
  rw="$(report_find_repowise)"
  if [ -z "$rw" ]; then
    report_health_frame >"$md"
    printf '%s\n' "repowise is not installed on this host." "" "install: $RW_HINT" >>"$md"
    : >"$OUT/code-health.err"
    report_skip 'code health' "repowise missing — install: $RW_HINT"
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

report_step_health() {
  report_coverage_basis
  report_health_scores
  report_health_gate
  report_complexity
}
