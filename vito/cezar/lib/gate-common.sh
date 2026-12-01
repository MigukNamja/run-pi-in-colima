CEZAR_TOLERATED_STEPS="suite"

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
  rm -f "$(gate_failure_file "$1")" tmp/infra-abandoned
}

gate_failure_record() {
  local rc="$1" kind=finding reason
  [ "$rc" -ne 0 ] || return 0
  [ -n "${GATE_STEP:-}" ] || return 0
  case "$rc" in 2|75) kind=error ;; 76) kind=infra-abandoned ;; esac
  reason="${GATE_REASON:-exited $rc without naming a reason}"
  mkdir -p tmp 2>/dev/null || return 0
  printf 'step=%s\nexit=%s\nkind=%s\nreason=%s\n' "$GATE_STEP" "$rc" "$kind" "$reason" > "$(gate_failure_file "$GATE_STEP")" 2>/dev/null || true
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
  return "$found"
}
