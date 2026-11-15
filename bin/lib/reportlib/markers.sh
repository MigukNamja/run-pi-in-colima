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
