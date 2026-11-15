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
