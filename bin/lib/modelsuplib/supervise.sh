modelsup_preflight() {
  modelsup_probe_state
  case "$MODESUP_PROBE" in
    healthy) MODESUP_MODE=adopted ;;
    notready | conflict) MODESUP_MODE=conflict ;;
    *) MODESUP_MODE=managed ;;
  esac
}

modelsup_should_continue() {
  if [ "$MODESUP_MAX_LOOPS" -gt 0 ] && [ "$MODESUP_LOOPS" -ge "$MODESUP_MAX_LOOPS" ]; then
    return 1
  fi
  MODESUP_LOOPS=$(( MODESUP_LOOPS + 1 ))
  return 0
}

modelsup_note_healthy() {
  MODESUP_CONFLICT_NOTIFIED=0
  modelsup_record_healthy
}

modelsup_note_degraded() {
  modelsup_record_notready
}

modelsup_adopted_cycle() {
  modelsup_probe_state
  if [ "$MODESUP_PROBE" = healthy ]; then
    modelsup_note_healthy
  else
    modelsup_note_degraded
  fi
}

modelsup_conflict_notify() {
  [ "$MODESUP_CONFLICT_NOTIFIED" -eq 0 ] || return 0
  MODESUP_CONFLICT_NOTIFIED=1
  modelsup_state_save
  modelsup_notify portconflict "$MODESUP_SERVICE's port is held by another process; no crash counted, retrying in ${MODESUP_RETRY_DELAY_S}s"
}

modelsup_conflict_cycle() {
  modelsup_conflict_notify
  modelsup_sleep "$MODESUP_RETRY_DELAY_S"
  modelsup_probe_state
  if [ "$MODESUP_PROBE" = dead ]; then
    MODESUP_MODE=managed
  fi
}

modelsup_ready_missed() {
  if [ "$MODESUP_READY_OUTCOME" != dead ]; then
    modelsup_note_degraded
    return 0
  fi
  modelsup_reap
}

modelsup_reap() {
  modelsup_child_stop
  MODESUP_CHILD_PID=""
  modelsup_cap_output
  modelsup_count_crash
  modelsup_check_giveup
  if [ "$MODESUP_GAVE_UP" -eq 1 ]; then
    modelsup_sleep "$MODESUP_RETRY_DELAY_S"
  fi
}

modelsup_managed_cycle() {
  if [ -z "$MODESUP_CHILD_PID" ]; then
    modelsup_child_start
    modelsup_wait_ready || { modelsup_ready_missed; return 0; }
  fi
  modelsup_probe_state
  case "$MODESUP_PROBE" in
    healthy) modelsup_note_healthy ;;
    notready) modelsup_note_degraded ;;
    *) modelsup_reap ;;
  esac
}

modelsup_cycle() {
  case "$MODESUP_MODE" in
    adopted) modelsup_adopted_cycle ;;
    conflict) modelsup_conflict_cycle ;;
    *) modelsup_managed_cycle ;;
  esac
}
