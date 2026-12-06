modelsup_notify() {
  if [ -n "$MODESUP_NOTIFY_CMD" ]; then
    sh -c "$MODESUP_NOTIFY_CMD" modelsup "$1" "$2" || printf 'modelsup: %s notifier failed (%s)\n' "$MODESUP_SERVICE" "$1" >&2
    return 0
  fi
  printf 'modelsup: %s %s — %s\n' "$MODESUP_SERVICE" "$1" "$2" >&2
}

modelsup_count_crash() {
  MODESUP_FAILURES=$(( MODESUP_FAILURES + 1 ))
  MODESUP_CUMULATIVE=$(( MODESUP_CUMULATIVE + 1 ))
  MODESUP_LAST_CRASH="$(modelsup_now)"
  MODESUP_HEALTHY_SINCE=0
  modelsup_state_save
}

modelsup_clear_failures() {
  MODESUP_FAILURES=0
  MODESUP_HEALTHY_SINCE="$(modelsup_now)"
}

modelsup_recovered() {
  [ "$MODESUP_GAVE_UP" -eq 1 ] || return 0
  MODESUP_GAVE_UP=0
  MODESUP_DEGRADED=""
  modelsup_clear_failures
  modelsup_notify recovered "$MODESUP_SERVICE is answering healthily again after $MODESUP_CUMULATIVE restart(s)"
}

modelsup_record_healthy() {
  local now
  now="$(modelsup_now)"
  if [ "$MODESUP_HEALTHY_SINCE" -eq 0 ]; then
    MODESUP_HEALTHY_SINCE="$now"
  fi
  if [ "$MODESUP_FAILURES" -gt 0 ] && [ $(( now - MODESUP_HEALTHY_SINCE )) -ge "$MODESUP_HEALTHY_RESET_S" ]; then
    modelsup_clear_failures
  fi
  MODESUP_DEGRADED=""
  modelsup_recovered
  modelsup_state_save
}

modelsup_record_notready() {
  MODESUP_DEGRADED="$(modelsup_now)"
  modelsup_state_save
}

modelsup_check_giveup() {
  [ "$MODESUP_FAILURES" -ge "$MODESUP_MAX_FAILURES" ] || return 0
  [ "$MODESUP_GAVE_UP" -eq 0 ] || return 0
  MODESUP_GAVE_UP=1
  modelsup_state_save
  modelsup_notify gaveup "$MODESUP_SERVICE failed $MODESUP_FAILURES time(s); retrying hourly, cumulative restarts $MODESUP_CUMULATIVE"
}
