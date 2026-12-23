#!/usr/bin/env bash
set -euo pipefail

MODESUP_SELF="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
MODESUP_LIB="$MODESUP_SELF/lib/modelsuplib"

source "$MODESUP_LIB/env.sh"
source "$MODESUP_LIB/state.sh"
source "$MODESUP_LIB/healthprobe.sh"
source "$MODESUP_LIB/policy.sh"
source "$MODESUP_LIB/child.sh"
source "$MODESUP_LIB/supervise.sh"

MODESUP_USAGE="bin/modelsup.sh <service> — supervise one local model server.

  MODESUP_START_CMD       the command that starts the server (no argv key, ever)
  MODESUP_PROBE_CMD       the health probe; exit 0 healthy, 1 answering but not
                          ready, 2 not answering, 3 port held by another process
  MODESUP_NOTIFY_CMD      sh -c'd notifier, called as: \$1 event, \$2 message
  MODESUP_KEY_CMD         prints the API key; exported as \$MODESUP_KEY_ENV_NAME
  MODESUP_KEY_ENV_NAME    default SPLASH_API_KEY
  MODESUP_SLEEP_CMD       default sleep, the injected clock's partner
  MODESUP_NOW_CMD         prints epoch seconds (default date +%s)
  MODESUP_STATE_FILE      default <state dir>/<service>.state
  MODESUP_STATE_DIR       default \$HOME/.local/state/modelsup
  MODESUP_LOG             default <state dir>/<service>.log
  MODESUP_READINESS_GRACE_S  default 600, the cold-load wait
  MODESUP_HEALTHY_RESET_S    default 600, continuous health that clears failures
  MODESUP_MAX_FAILURES       default 3, the give-up threshold
  MODESUP_RETRY_DELAY_S      default 3600, the slow retry after giving up
  MODESUP_START_DELAY_S      default 0, the stagger between two services
  MODESUP_KILL_GRACE_S       default 10, TERM before KILL
  MODESUP_OUTPUT_MAX_BYTES   default 1048576, the child's output cap
  MODESUP_POLL_INTERVAL_S    default 15, the probe period
  MODESUP_MAX_LOOPS          default 0 (run until signalled); >0 bounds the run

A hand-run instance is adopted, never killed. A port held by another process is
a conflict, never a crash. Not-ready is recorded as degraded and never killed."

modelsup_main() {
  if [ "${1:-}" = "-h" ] || [ "${1:-}" = "--help" ]; then
    printf '%s\n' "$MODESUP_USAGE"
    exit 0
  fi
  modelsup_env_load "${1:-}"
  modelsup_env_validate
  MODESUP_CHILD_PID=""
  MODESUP_LOOPS=0
  modelsup_state_load
  trap 'modelsup_on_term' TERM INT
  trap 'modelsup_on_exit' EXIT
  modelsup_preflight
  while modelsup_should_continue; do
    modelsup_cycle
    modelsup_sleep "$MODESUP_POLL_INTERVAL_S"
  done
  modelsup_child_stop "${MODESUP_CHILD_PID:-}"
  MODESUP_CHILD_PID=""
  modelsup_cap_output
  exit 0
}

modelsup_main "$@"
