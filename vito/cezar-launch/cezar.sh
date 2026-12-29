#!/usr/bin/env bash
set -uo pipefail

ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
STATE_DIR="${CEZAR_STATE_DIR:-$ROOT/tmp}"
PIDFILE="$STATE_DIR/cezar.pid"
LOGFILE="$STATE_DIR/cezar.log"
HERE="$(cd "$(dirname "$0")" && pwd)"
LAUNCH="${CEZAR_LAUNCH:-$ROOT/vito/cezar-launch/launch.sh}"
PROC_PATTERN="${CEZAR_PROC_PATTERN:-cezarlaunch-cli}"
STOP_WAIT="${CEZAR_STOP_WAIT:-60}"
PORT="${CEZAR_PORT:-4321}"
LEASE_DIR="${CEZAR_LEASE_DIR:-$HOME/.cezar/cockpit/runtime/cockpits}"
DEFAULT_GRANTS="GH_GIT ANTHROPIC_API_KEY GH_API GREENPT_API_KEY TENSORX_API_KEY SPLASH_API_KEY OMLX_API_KEY"
export CEZAR_TAILNET="${CEZAR_TAILNET-1}"
export VITO_EMBED="${VITO_EMBED-host.docker.internal:8080}"
export VITO_SYSTEMONE="${VITO_SYSTEMONE-host.docker.internal:8009}"
export VITO_OMLX="${VITO_OMLX-host.docker.internal:8005}"
export VITO_SEARXNG="${VITO_SEARXNG-host.docker.internal:8888}"

. "$HERE/cezar-preflight.sh"
. "$HERE/cezar-sweep.sh"
. "$HERE/cezar-ready.sh"
. "$HERE/cezar-help.sh"
. "$HERE/cezar-dry.sh"
. "$HERE/cezar-pidfile.sh"

usage() {
  echo "usage: bash vito/cezar-launch/cezar.sh [--dry-run] {start|stop|restart|status|attach}" >&2
  echo "       bash vito/cezar-launch/cezar.sh --help" >&2
  exit 2
}

read_pid() {
  local pid
  pid="$(cat "$PIDFILE" 2>/dev/null)" || pid=""
  case "$pid" in
    ''|*[!0-9]*) return 1 ;;
  esac
  printf '%s\n' "$pid"
}

proc_alive() {
  local pid="$1" state
  kill -0 "$pid" 2>/dev/null || return 1
  if [ -r "/proc/$pid/stat" ]; then
    state="$(sed 's/^[^)]*) //' "/proc/$pid/stat" 2>/dev/null | cut -c1)"
  else
    state="$(ps -p "$pid" -o stat= 2>/dev/null | cut -c1)"
  fi
  [ "$state" != "Z" ]
}

is_running() {
  local pid
  pid="$(read_pid)" || return 1
  proc_alive "$pid" || return 1
  ps -p "$pid" -o command= 2>/dev/null | grep -q -- "$PROC_PATTERN"
}

cockpit_containers() {
  docker ps --filter name='^vito-cezar-r' --format '{{.Names}}' 2>/dev/null
}

web_enabled() {
  [ "${CEZAR_WEB:-1}" != "0" ]
}

default_grants() {
  if web_enabled; then printf '%s BRAVE_API_KEY' "$DEFAULT_GRANTS"; else printf '%s' "$DEFAULT_GRANTS"; fi
}

grant_args() {
  web_enabled && printf '%s\n' --web
  [ -n "${VITO_GRANTS:-}" ] && return 0
  local g
  for g in $(default_grants); do
    printf '%s\n' --grant "$g"
  done
}

spawn_cockpit() {
  local args=()
  while IFS= read -r line; do args+=("$line"); done < <(grant_args)
  if tailnet_enabled; then args+=(--tailnet); fi
  nohup bash "$LAUNCH" start . ${args[@]+"${args[@]}"} </dev/null >>"$LOGFILE" 2>&1 &
  COCKPIT_PID=$!
  echo "$COCKPIT_PID" >"$PIDFILE"
  if ! disown "$COCKPIT_PID" 2>/dev/null; then echo "cezar: pid $COCKPIT_PID is not this shell's job, so it stays attached to the shell's exit" >&2; fi
  wait_ready "$COCKPIT_PID"
}

cmd_start() {
  if is_running; then
    echo "cezar already running (pid $(read_pid))"
    return 0
  fi
  local up
  up="$(sweep_running | head -n 1)"
  if [ -n "$up" ]; then
    echo "cezar already running (container $up); nothing removed; $SELF stop to clean up"
    return 0
  fi
  rm -f "$PIDFILE"
  local refusal
  if ! refusal="$(preflight_failure)"; then
    echo "cezar start refused: $refusal" >&2
    return 1
  fi
  mkdir -p "$STATE_DIR"
  if ! sweep_run; then
    echo "cezar start refused: leftovers could not be removed" >&2
    return 1
  fi
  cd "$ROOT" || return 1
  spawn_cockpit
  local rc=$?
  if [ "$rc" != 0 ]; then
    start_failed "$rc" "$COCKPIT_PID"
    return 1
  fi
  echo "cezar started (pid $COCKPIT_PID, port $PORT, log $LOGFILE)"
  if tailnet_enabled; then tailnet_opened; fi
}

wait_gone() {
  local pid="$1" waited=0
  while proc_alive "$pid"; do
    [ "$waited" -ge "$STOP_WAIT" ] && return 1
    sleep 1
    waited=$((waited + 1))
  done
}

wait_containers_gone() {
  local waited=0
  while [ -n "$(cockpit_containers)" ]; do
    [ "$waited" -ge "$STOP_WAIT" ] && return 1
    sleep 1
    waited=$((waited + 1))
  done
}

cmd_stop() {
  local pid failed=0 waited=0
  if is_running; then
    pid="$(read_pid)"
    waited=1
    if ! kill -TERM "$pid" 2>/dev/null; then echo "cezar: pid $pid took no TERM; it is already gone" >&2; fi
    if ! wait_gone "$pid"; then
      echo "cezar pid $pid still running after ${STOP_WAIT}s; not forcing" >&2
      return 1
    fi
  else
    reconcile_pidfile | sed 's/^/cezar not running; /' | grep . || echo "cezar not running"
  fi
  rm -f "$PIDFILE"
  if [ "$waited" != 0 ] && ! wait_containers_gone; then echo "cezar: a container outlived the ${STOP_WAIT}s wait" >&2; failed=1; fi
  sweep_stop || failed=1
  [ "$failed" = 0 ] || return 1
  if [ "$LOCKS_LEFT" = 1 ]; then echo "cezar stopped, but the lockfiles are in place; see the lines above"; else echo "cezar stopped"; fi
}

cmd_restart() {
  if ! cmd_stop; then
    echo "cezar restart refused: stop left something; fix it, then run $SELF stop" >&2
    return 1
  fi
  cmd_start
}

cmd_attach() {
  if ! is_running; then
    echo "cezar not running" >&2
    return 3
  fi
  local c
  c="$(cockpit_containers | head -n 1)"
  if [ -z "$c" ]; then
    echo "no cockpit container yet; see $LOGFILE" >&2
    return 1
  fi
  echo "attached to $c; Ctrl-C detaches and leaves the cockpit running" >&2
  exec docker attach --sig-proxy=false "$c"
}

DRY=0
CMD=""
for a in "$@"; do
  case "$a" in
    -h|--help) help_text; exit 0 ;;
    --dry-run) DRY=1 ;;
    start|stop|restart|status|attach) [ -z "$CMD" ] && CMD="$a" || usage ;;
    *) usage ;;
  esac
done
[ -n "$CMD" ] || usage

if [ "$DRY" = 1 ]; then
  cmd_dry_run "$CMD"
  exit $?
fi

case "$CMD" in
  start) cmd_start ;;
  stop) cmd_stop ;;
  restart) cmd_restart ;;
  status) cmd_status ;;
  attach) cmd_attach ;;
esac
