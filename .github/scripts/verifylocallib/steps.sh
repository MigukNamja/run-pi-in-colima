step_comments() {
  node comment-gate/src/nocomments.mjs check --base "$BASE"
}

step_secrets() {
  local g
  g="$(find_gitleaks)" || return 3
  "$g" git --redact --log-opts "$BASE..HEAD" .
}

step_assertions() {
  command -v node >/dev/null 2>&1 || return 3
  node .github/scripts/assertions-gate.mjs --base "$BASE"
}

step_workflows() {
  local a
  a="$(find_actionlint)" || return 3
  "$a" -color=false
}

step_health() {
  local rw
  rw="$(find_repowise)" || return 3
  "$rw" health check "$BASE...$HEAD_REF" --fail-on worsened --fail-at high
}

step_ccn() {
  command -v python3 >/dev/null 2>&1 || return 3
  local out="$LOG.ccn" rc
  python3 bin/lib/ccnscan.py . --fail > "$out" 2>&1
  rc=$?
  if [ "$rc" -eq 0 ]; then
    tail -n 1 "$out" | sed 's/^/   /'
  else
    sed 's/^/   /' "$out"
  fi
  return "$rc"
}

step_filelength() {
  command -v python3 >/dev/null 2>&1 || return 3
  local out="$LOG.filelength" rc
  python3 bin/lib/ccnscan.py . --files --baseline .filelength-baseline.json --fail > "$out" 2>&1
  rc=$?
  if [ "$rc" -eq 0 ]; then
    tail -n 1 "$out" | sed 's/^/   /'
  else
    sed 's/^/   /' "$out"
  fi
  return "$rc"
}

step_reachability() {
  command -v node >/dev/null 2>&1 || return 3
  local rw
  rw="$(find_repowise)" || return 3
  node .github/scripts/reachability-gate.mjs --base "$BASE" --repowise "$rw"
}

step_complexity() {
  local out="$LOG.complexity" rc
  npm run --silent complexity > "$out" 2>&1
  rc=$?
  grep -E '^(not ok|# (pass|fail))' "$out" | sed 's/^/   /'
  return "$rc"
}

step_suite() {
  command -v node >/dev/null 2>&1 || return 3
  if ! find_suite_bash >/dev/null; then
    printf '   install bash 4.2+: brew install bash (macOS ships 3.2 at /bin/bash; the tracer needs BASH_XTRACEFD)\n'
    return 3
  fi
  local rc
  local args=(run --base "$BASE" --log "$LOG")
  [ "$ALL" -eq 1 ] && args+=(--all)
  [ "$STRICT" -eq 1 ] && args+=(--strict)
  node .github/scripts/domains.mjs "${args[@]}"
  rc=$?
  printf '   suite log: %s\n' "$LOG"
  return "$rc"
}
