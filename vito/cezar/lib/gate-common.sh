CEZAR_TOLERATED_STEPS="suite"
CEZAR_CHEAP_STEPS="prefixgroup filelength ccn"

is_tolerated_step() {
  case " $CEZAR_TOLERATED_STEPS " in *" $1 "*) return 0 ;; esac
  return 1
}

tolerated_pattern() {
  printf '%s' "$CEZAR_TOLERATED_STEPS" | sed -E 's/ +/|/g'
}

gate_failure_file() {
  printf '%s\n' "tmp/gate-failure.$1.txt"
}

gate_failure_begin() {
  GATE_STEP="$1"
  GATE_REASON=""
  mkdir -p tmp 2>/dev/null || return 0
  [ ! -f "$(gate_failure_file "$1")" ] || mv -f "$(gate_failure_file "$1")" "$(gate_failure_file "$1").prev"
  rm -f tmp/infra-abandoned
}

gate_failure_record() {
  local rc="$1" kind=finding reason
  [ "$rc" -ne 0 ] || return 0
  [ -n "${GATE_STEP:-}" ] || return 0
  case "$rc" in 2|75) kind=error ;; 76) kind=infra-abandoned ;; esac
  reason="${GATE_REASON:-exited $rc without naming a reason}"
  mkdir -p tmp 2>/dev/null || return 0
  if ! printf 'step=%s\nexit=%s\nkind=%s\nreason=%s\n' "$GATE_STEP" "$rc" "$kind" "$reason" > "$(gate_failure_file "$GATE_STEP")" 2>/dev/null; then echo "gate: could not write the failure record for $GATE_STEP" >&2; fi
  gate_failed_line "$GATE_STEP" "$reason"
}

gate_failed_line() {
  case "$1" in scoped|wholetree|cheap) ;; *) return 0 ;; esac
  [ -z "${GATE_FAILED_PRINTED:-}" ] || return 0
  GATE_FAILED_PRINTED=1
  printf 'FAILED: %s — %s\n' "$1" "$(printf '%s\n' "$2" | head -n 1)"
}

first_reason_line() {
  local hit
  hit="$(printf '%s\n' "$1" | grep -aiE 'new violation|violation|FAIL|error' | head -n 1 | sed -E 's/^ +//')"
  [ -n "$hit" ] || hit="$(printf '%s\n' "$1" | grep -av '^ *$' | tail -n 1 | sed -E 's/^ +//')"
  printf '%s' "$hit"
}

gate_die() {
  local rc="$1"
  shift
  GATE_REASON="$*"
  printf '%s\n' "$*" >&2
  exit "$rc"
}

gate_finding() {
  GATE_REASON="$*"
  printf '%s\n' "$*"
  return 1
}

gate_errored() {
  local f found=1
  if [ -f tmp/environment-failure ]; then
    echo "environment failure: the gate ran out of disk space or found no usable scratch space; not a code failure"
    found=0
  fi
  for f in tmp/gate-failure.*.txt; do
    [ -f "$f" ] && grep -qx 'kind=error' "$f" || continue
    echo "gate error, not a finding the repair agent can fix:"
    cat "$f"
    found=0
  done
  [ "$found" -eq 0 ] || echo "not environment: no environment failure marker and no gate error recorded"
  return "$found"
}

gate_steps() {
  node -p 'JSON.parse(require("fs").readFileSync("package.json","utf8")).scripts.gate.split(/ --only /).slice(1).map((x) => x.split(" ")[0]).join("\n")' 2>/dev/null
}

verify_steps() {
  bash .github/scripts/verify-local.sh --list 2>/dev/null | awk '{print $1}'
}

titles() {
  grep -aE '^ *not ok ' "$1" | sed -E 's/^ *not ok [0-9]+ - //' | sort -u
}

has_domain_summary() {
  grep -aEq '[0-9]+ domain suites passed, 0 failed, 0 could not run' "$1"
}

repo_state() {
  local line
  for line in "core.bare" "core.worktree"; do
    git config --get "$line" 2>/dev/null || echo "$line unset"
  done
  git rev-parse HEAD 2>/dev/null || echo "HEAD unset"
  git symbolic-ref -q HEAD 2>/dev/null || echo "HEAD detached"
}

gate_pid_matches_main() {
  local pidfile cur
  pidfile="${TMPDIR:-/tmp}/.cezar-gate-main-pid-$$-${RANDOM}"
  if ! sh -c 'echo $PPID' > "$pidfile" 2>/dev/null; then
    rm -f "$pidfile" 2>/dev/null
    echo "gate: the main-shell pid check could not run" >&2
    return 1
  fi
  read cur < "$pidfile" 2>/dev/null || cur=""
  rm -f "$pidfile" 2>/dev/null
  if [ -z "$cur" ] || [ -z "${GATE_MAIN_PID:-}" ]; then
    echo "gate: cannot confirm the main shell" >&2
    return 1
  fi
  [ "$cur" = "$GATE_MAIN_PID" ]
}

gate_in_main_shell() {
  local v0="${BASH_VERSINFO[0]}"
  if [ "$v0" -ge 4 ]; then
    [ "${BASH_SUBSHELL:-0}" -eq 0 ] && return 0
    return 1
  fi
  gate_pid_matches_main
}
