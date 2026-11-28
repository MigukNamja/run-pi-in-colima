#!/usr/bin/env bash
set -uo pipefail

ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
STATE_DIR="${CEZAR_STATE_DIR:-$ROOT/tmp}"
PIDFILE="$STATE_DIR/cezar.pid"
BASELINE="$STATE_DIR/cezar.baseline"
LOGFILE="$STATE_DIR/cezar.log"
HERE="$(cd "$(dirname "$0")" && pwd)"
LAUNCH="${CEZAR_LAUNCH:-$ROOT/vito/cezar-launch/launch.sh}"
PROC_PATTERN="${CEZAR_PROC_PATTERN:-cezarlaunch-cli}"
STOP_WAIT="${CEZAR_STOP_WAIT:-60}"
START_WAIT="${CEZAR_START_WAIT:-2}"
PORT="${CEZAR_PORT:-4321}"
LEASE_DIR="${CEZAR_LEASE_DIR:-$HOME/.cezar/cockpit/runtime/cockpits}"
DEFAULT_GRANTS="GH_TOKEN ANTHROPIC_API_KEY GH_API_TOKEN GREENPT_API_KEY TENSORX_API_KEY SPLASH_API_KEY"

. "$HERE/cezar-help.sh"
. "$HERE/cezar-dry.sh"

usage() {
  echo "usage: bash vito/cezar-launch/cezar.sh [--dry-run] {start|stop|restart|status|attach}" >&2
  echo "       bash vito/cezar-launch/cezar.sh --help" >&2
  exit 2
}

read_pid() {
  local pid
  pid="$(cat "$PIDFILE" 2>/dev/null || true)"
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

not_baseline() {
  if [ -s "$BASELINE" ]; then grep -vxFf "$BASELINE" || true; else cat; fi
}

all_vito() {
  command -v docker >/dev/null 2>&1 || return 0
  docker ps -a --filter name='^vito-' --format 'container {{.Names}}' 2>/dev/null
  docker network ls --filter name='^vito-' --format 'network {{.Name}}' 2>/dev/null
}

leftovers() {
  all_vito | not_baseline
}

cockpit_containers() {
  docker ps --filter name='^vito-cezar-r' --format 'container {{.Names}}' 2>/dev/null | not_baseline | sed 's/^container //'
}

grant_args() {
  [ -n "${VITO_GRANTS:-}" ] && return 0
  local g
  for g in $DEFAULT_GRANTS; do
    printf '%s\n' --grant "$g"
  done
}

cmd_start() {
  if is_running; then
    echo "cezar already running (pid $(read_pid))"
    return 0
  fi
  rm -f "$PIDFILE"
  mkdir -p "$STATE_DIR"
  all_vito | sort > "$BASELINE"
  local args=()
  while IFS= read -r line; do args+=("$line"); done < <(grant_args)
  cd "$ROOT" || return 1
  nohup bash "$LAUNCH" start . ${args[@]+"${args[@]}"} </dev/null >>"$LOGFILE" 2>&1 &
  local pid=$!
  echo "$pid" >"$PIDFILE"
  disown "$pid" 2>/dev/null || true
  sleep "$START_WAIT"
  if ! proc_alive "$pid"; then
    rm -f "$PIDFILE"
    echo "cezar exited during start; last log lines:" >&2
    tail -n 40 "$LOGFILE" >&2
    return 1
  fi
  echo "cezar started (pid $pid, log $LOGFILE)"
}

wait_gone() {
  local pid="$1" waited=0
  while proc_alive "$pid"; do
    [ "$waited" -ge "$STOP_WAIT" ] && return 1
    sleep 1
    waited=$((waited + 1))
  done
}

cmd_stop() {
  local pid
  if ! is_running; then
    rm -f "$PIDFILE"
    echo "cezar not running"
    return 0
  fi
  pid="$(read_pid)"
  kill -TERM "$pid" 2>/dev/null || true
  if ! wait_gone "$pid"; then
    echo "cezar pid $pid still running after ${STOP_WAIT}s; not forcing" >&2
    return 1
  fi
  rm -f "$PIDFILE"
  local left
  left="$(leftovers)"
  if [ -n "$left" ]; then
    echo "cezar stopped but left:" >&2
    printf '%s\n' "$left" >&2
    return 1
  fi
  rm -f "$BASELINE"
  echo "cezar stopped"
}

cmd_status() {
  if ! is_running; then
    if [ -f "$PIDFILE" ]; then
      echo "stopped (stale pidfile $PIDFILE)"
    else
      echo "stopped"
    fi
    return 3
  fi
  echo "running pid $(read_pid)"
  echo "log $LOGFILE"
  echo "port 127.0.0.1:$PORT"
  local c
  c="$(cockpit_containers)"
  echo "container ${c:-none}"
  local lease
  lease="$(ls "$LEASE_DIR"/*/owner.lock 2>/dev/null | tr '\n' ' ')"
  echo "lease ${lease:-none}"
}

cmd_restart() {
  cmd_stop || return 1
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
  exec docker attach "$c"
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
