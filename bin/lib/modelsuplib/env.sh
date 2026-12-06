modelsup_die() {
  printf 'modelsup: %s\n' "$*" >&2
  exit 2
}

modelsup_or() {
  if [ -n "${1:-}" ]; then
    printf '%s' "$1"
  else
    printf '%s' "$2"
  fi
}

modelsup_num() {
  case "${1:-}" in
    "" | *[!0-9]*) printf '%s' "$2" ;;
    *) printf '%s' "$1" ;;
  esac
}

modelsup_env_load() {
  MODESUP_SERVICE="${1:-}"
  MODESUP_STATE_DIR="$(modelsup_or "${MODESUP_STATE_DIR:-}" "$HOME/.local/state/modelsup")"
  MODESUP_STATE_FILE="$(modelsup_or "${MODESUP_STATE_FILE:-}" "$MODESUP_STATE_DIR/$MODESUP_SERVICE.state")"
  MODESUP_LOG="$(modelsup_or "${MODESUP_LOG:-}" "$MODESUP_STATE_DIR/$MODESUP_SERVICE.log")"
  MODESUP_START_CMD="${MODESUP_START_CMD:-}"
  MODESUP_PROBE_CMD="${MODESUP_PROBE_CMD:-}"
  MODESUP_NOTIFY_CMD="${MODESUP_NOTIFY_CMD:-}"
  MODESUP_KEY_CMD="${MODESUP_KEY_CMD:-}"
  MODESUP_KEY_ENV_NAME="$(modelsup_or "${MODESUP_KEY_ENV_NAME:-}" SPLASH_API_KEY)"
  MODESUP_SLEEP_CMD="$(modelsup_or "${MODESUP_SLEEP_CMD:-}" sleep)"
  MODESUP_NOW_CMD="$(modelsup_or "${MODESUP_NOW_CMD:-}" 'date +%s')"
  MODESUP_READINESS_GRACE_S="$(modelsup_num "${MODESUP_READINESS_GRACE_S:-}" 600)"
  MODESUP_HEALTHY_RESET_S="$(modelsup_num "${MODESUP_HEALTHY_RESET_S:-}" 600)"
  MODESUP_MAX_FAILURES="$(modelsup_num "${MODESUP_MAX_FAILURES:-}" 3)"
  MODESUP_RETRY_DELAY_S="$(modelsup_num "${MODESUP_RETRY_DELAY_S:-}" 3600)"
  MODESUP_START_DELAY_S="$(modelsup_num "${MODESUP_START_DELAY_S:-}" 0)"
  MODESUP_KILL_GRACE_S="$(modelsup_num "${MODESUP_KILL_GRACE_S:-}" 10)"
  MODESUP_OUTPUT_MAX_BYTES="$(modelsup_num "${MODESUP_OUTPUT_MAX_BYTES:-}" 1048576)"
  MODESUP_POLL_INTERVAL_S="$(modelsup_num "${MODESUP_POLL_INTERVAL_S:-}" 15)"
  MODESUP_MAX_LOOPS="$(modelsup_num "${MODESUP_MAX_LOOPS:-}" 0)"
}

modelsup_env_validate() {
  [ -n "$MODESUP_SERVICE" ] || modelsup_die "usage: bin/modelsup.sh <service> — the service name picks the state file and the log"
  [ -n "$MODESUP_PROBE_CMD" ] || modelsup_die "MODESUP_PROBE_CMD is required: the probe URL and its success predicate are configuration, never a hardcoded path"
  [ -n "$MODESUP_START_CMD" ] || modelsup_die "MODESUP_START_CMD is required: the server binary and its model paths are inputs"
  mkdir -p "$(dirname "$MODESUP_STATE_FILE")" 2>/dev/null || modelsup_die "the state directory $(dirname "$MODESUP_STATE_FILE") cannot be created"
}
