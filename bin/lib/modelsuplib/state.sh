modelsup_state_defaults() {
  MODESUP_FAILURES=0
  MODESUP_CUMULATIVE=0
  MODESUP_LAST_CRASH=0
  MODESUP_HEALTHY_SINCE=0
  MODESUP_GAVE_UP=0
  MODESUP_CONFLICT_NOTIFIED=0
  MODESUP_DEGRADED=""
}

modelsup_state_take() {
  case "$1" in
    failures) MODESUP_FAILURES="$2" ;;
    cumulative) MODESUP_CUMULATIVE="$2" ;;
    last_crash) MODESUP_LAST_CRASH="$2" ;;
    healthy_since) MODESUP_HEALTHY_SINCE="$2" ;;
    gave_up) MODESUP_GAVE_UP="$2" ;;
    conflict_notified) MODESUP_CONFLICT_NOTIFIED="$2" ;;
    degraded) MODESUP_DEGRADED="$2" ;;
  esac
}

modelsup_state_load() {
  modelsup_state_defaults
  [ -f "$MODESUP_STATE_FILE" ] || return 0
  local key value
  while IFS='=' read -r key value; do
    [ -n "$key" ] && modelsup_state_take "$key" "$value"
  done < "$MODESUP_STATE_FILE"
}

modelsup_state_save() {
  local tmp="$MODESUP_STATE_FILE.tmp.$$"
  {
    printf 'failures=%s\n' "$MODESUP_FAILURES"
    printf 'cumulative=%s\n' "$MODESUP_CUMULATIVE"
    printf 'last_crash=%s\n' "$MODESUP_LAST_CRASH"
    printf 'healthy_since=%s\n' "$MODESUP_HEALTHY_SINCE"
    printf 'gave_up=%s\n' "$MODESUP_GAVE_UP"
    printf 'conflict_notified=%s\n' "$MODESUP_CONFLICT_NOTIFIED"
    printf 'degraded=%s\n' "$MODESUP_DEGRADED"
  } > "$tmp"
  mv "$tmp" "$MODESUP_STATE_FILE"
}
