modelsup_child_key() {
  [ -n "$MODESUP_KEY_CMD" ] || return 0
  local key
  key="$(sh -c "$MODESUP_KEY_CMD")"
  export "$MODESUP_KEY_ENV_NAME=$key"
}

modelsup_child_start() {
  if [ "$MODESUP_START_DELAY_S" -gt 0 ]; then
    modelsup_sleep "$MODESUP_START_DELAY_S"
  fi
  modelsup_child_key
  bash -c "$MODESUP_START_CMD" >> "$MODESUP_LOG" 2>&1 &
  MODESUP_CHILD_PID=$!
}

modelsup_child_alive() {
  [ -n "$1" ] && kill -0 "$1" 2>/dev/null
}

modelsup_child_escalate() {
  local pid="$1" waited=0
  while [ "$waited" -lt "$MODESUP_KILL_GRACE_S" ]; do
    modelsup_child_alive "$pid" || return 0
    modelsup_sleep 1
    waited=$(( waited + 1 ))
  done
  kill -KILL "$pid" 2>/dev/null \
    || printf 'modelsup: child %s outlived the %ss grace and could not be killed\n' "$pid" "$MODESUP_KILL_GRACE_S" >&2
}

modelsup_child_stop() {
  local waitrc=0
  [ -n "${MODESUP_CHILD_PID:-}" ] || return 0
  kill -TERM "$MODESUP_CHILD_PID" 2>/dev/null \
    || printf 'modelsup: child %s did not take the stop signal\n' "$MODESUP_CHILD_PID" >&2
  modelsup_child_escalate "$MODESUP_CHILD_PID"
  wait "$MODESUP_CHILD_PID" 2>/dev/null || waitrc=$?
  if kill -0 "$MODESUP_CHILD_PID" 2>/dev/null; then
    printf 'modelsup: child %s is still running after the stop and the reap (wait rc %s)\n' "$MODESUP_CHILD_PID" "$waitrc" >&2
  fi
}

modelsup_cap_output() {
  local size tmp
  [ -f "$MODESUP_LOG" ] || return 0
  size="$(wc -c < "$MODESUP_LOG" | tr -d ' ')"
  if [ "$size" -le "$MODESUP_OUTPUT_MAX_BYTES" ]; then
    return 0
  fi
  tmp="$MODESUP_LOG.cap.$$"
  tail -c "$MODESUP_OUTPUT_MAX_BYTES" "$MODESUP_LOG" > "$tmp" 2>/dev/null || { rm -f "$tmp"; return 0; }
  mv "$tmp" "$MODESUP_LOG"
  printf 'modelsup: %s output truncated to its last %s bytes\n' "$MODESUP_SERVICE" "$MODESUP_OUTPUT_MAX_BYTES" >> "$MODESUP_LOG"
}

modelsup_on_term() {
  modelsup_child_stop
  MODESUP_CHILD_PID=""
  modelsup_cap_output
  exit 143
}

modelsup_on_exit() {
  local rc=$?
  modelsup_child_stop
  MODESUP_CHILD_PID=""
  exit "$rc"
}
