modelsup_now() {
  sh -c "$MODESUP_NOW_CMD"
}

modelsup_sleep() {
  local waitrc=0
  $MODESUP_SLEEP_CMD "$1" &
  MODESUP_SLEEP_PID=$!
  wait "$MODESUP_SLEEP_PID" 2>/dev/null || waitrc=$?
  if kill -0 "$MODESUP_SLEEP_PID" 2>/dev/null; then
    printf 'modelsup: the %ss sleep is still running after its wait (rc %s)\n' "$1" "$waitrc" >&2
  fi
  MODESUP_SLEEP_PID=""
}

modelsup_probe_state() {
  local rc=0
  sh -c "$MODESUP_PROBE_CMD" >/dev/null 2>&1 || rc=$?
  case "$rc" in
    0) MODESUP_PROBE=healthy ;;
    1) MODESUP_PROBE=notready ;;
    2) MODESUP_PROBE=dead ;;
    3) MODESUP_PROBE=conflict ;;
    *) MODESUP_PROBE=notready ;;
  esac
}

modelsup_ready_deadline() {
  MODESUP_READY_UNTIL=$(( $(modelsup_now) + MODESUP_READINESS_GRACE_S ))
}

modelsup_grace_left() {
  [ "$(modelsup_now)" -lt "$MODESUP_READY_UNTIL" ]
}

modelsup_wait_ready() {
  MODESUP_READY_SEEN=0
  MODESUP_READY_OUTCOME=grace
  modelsup_ready_deadline
  while :; do
    modelsup_probe_state
    if [ "$MODESUP_PROBE" = healthy ]; then
      MODESUP_READY_SEEN=1
      MODESUP_READY_OUTCOME=ready
      return 0
    fi
    if [ "$MODESUP_PROBE" = dead ]; then
      MODESUP_READY_OUTCOME=dead
      return 1
    fi
    if ! modelsup_grace_left; then
      return 1
    fi
    modelsup_sleep "$MODESUP_POLL_INTERVAL_S"
  done
}
