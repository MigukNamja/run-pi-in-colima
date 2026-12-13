report_basis_ingested() {
  local -a files=("$@")
  case "${files[*]}" in
    *"bashcov-lcov.info"*)
      if [ "${#files[@]}" -eq 2 ]; then
        printf '%s\n' 'measured-both'
      else
        printf '%s\n' 'measured-shell'
      fi
      ;;
    *) printf '%s\n' 'measured-js' ;;
  esac
}

report_basis_set() {
  REPORT_BASIS_STATE="$1"
  case "$1" in
    measured-js) REPORT_BASIS="measured — coverage/js-lcov.info (this report's suite run, V8 line coverage including spawned child processes) was ingested before scoring; for .mjs files the untested column is a coverage measurement" ;;
    measured-shell) REPORT_BASIS="measured — coverage/bashcov-lcov.info (the bash tracer's candidate lines) was ingested before scoring; for shell (bin/*.sh) files the untested column is a coverage measurement" ;;
    measured-both) REPORT_BASIS="measured — coverage/js-lcov.info (V8 line coverage including spawned child processes) and coverage/bashcov-lcov.info (the bash tracer's candidate lines) were ingested before scoring; for .mjs and shell (bin/*.sh) files the untested column is a coverage measurement" ;;
    unconsumed) REPORT_BASIS="measured capture, unconsumed — coverage capture exists (this report's suite run) but repowise is missing, so the scores below were not recomputed against it" ;;
    estimated-no-input) REPORT_BASIS="estimated — no JS/TS or shell line coverage was ingested for this report; the untested column is pairing-based reach (the suites spawn child processes and run temp-dir copies, which import-graph pairing cannot see), not a coverage measurement" ;;
    estimated-ingest-failed) REPORT_BASIS="estimated — the measured capture (coverage/) could not be ingested (repowise coverage add exited ${2:-} even after one 'repowise init --no-editor-setup' re-init and retry — coverage-ingest.log)" ;;
  esac
}

report_coverage_basis() {
  local rw rc
  local -a files=()
  rw="$(report_find_repowise)"
  [ -f "$OUT/coverage/js-lcov.info" ] && files+=("$OUT/coverage/js-lcov.info")
  [ -f "$OUT/coverage/bashcov-lcov.info" ] && files+=("$OUT/coverage/bashcov-lcov.info")
  if [ "${#files[@]}" -eq 0 ]; then
    report_basis_set 'estimated-no-input'
  elif [ -z "$rw" ]; then
    report_basis_set 'unconsumed'
  elif report_coverage_ingest "$rw" "${files[@]}"; then
    report_basis_set "$(report_basis_ingested "${files[@]}")"
  else
    rc=$?
    report_basis_set 'estimated-ingest-failed' "$rc"
  fi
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
