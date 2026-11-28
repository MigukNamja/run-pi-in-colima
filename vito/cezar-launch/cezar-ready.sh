READY_TIMEOUT="${CEZAR_START_TIMEOUT:-900}"
POLL="${CEZAR_POLL:-0.5}"
FRAMES=(⠋ ⠙ ⠹ ⠸ ⠼ ⠴ ⠦ ⠧ ⠇ ⠏)

ready_state() {
  local pid="$1" c
  proc_alive "$pid" || { echo dead; return; }
  c="$(cockpit_containers | head -n 1)"
  [ -n "$c" ] || { echo "waiting: no cockpit container yet"; return; }
  port_answers || { echo "waiting: container $c, port $PORT not answering"; return; }
  echo ready
}

spin() {
  local i="$1" msg="$2"
  printf '\r\033[K%s %s' "${FRAMES[$((i % ${#FRAMES[@]}))]}" "$msg"
}

wait_ready() {
  local pid="$1" start now state last="" i=0 tty=0
  [ -t 1 ] && tty=1
  start="$(date +%s)"
  while :; do
    state="$(ready_state "$pid")"
    case "$state" in
      ready) [ "$tty" = 1 ] && printf '\r\033[K'; return 0 ;;
      dead) [ "$tty" = 1 ] && printf '\r\033[K'; return 1 ;;
    esac
    now="$(date +%s)"
    if [ $((now - start)) -ge "$READY_TIMEOUT" ]; then [ "$tty" = 1 ] && printf '\r\033[K'; return 2; fi
    if [ "$tty" = 1 ]; then
      spin "$i" "starting up (${state#waiting: })"
    elif [ "$state" != "$last" ]; then
      echo "$state"
      last="$state"
    fi
    i=$((i + 1))
    sleep "$POLL"
  done
}

start_failed() {
  local rc="$1" pid="$2"
  if [ "$rc" = 2 ]; then
    echo "cezar not ready after ${READY_TIMEOUT}s (pid $pid still running; $SELF stop to clean up); last log lines:" >&2
  else
    rm -f "$PIDFILE"
    echo "cezar exited during start; last log lines:" >&2
  fi
  tail -n 40 "$LOGFILE" >&2
}

cmd_status() {
  local pid="" up=0 c lease stray bad=0
  if is_running; then pid="$(read_pid)"; up=1; fi
  c="$(cockpit_containers | head -n 1)"
  lease="$(lease_state)"
  stray=""
  [ "$up" = 0 ] && [ -f "$BASELINE" ] && stray="$(leftovers)"
  if [ "$up" = 1 ]; then echo "launcher running pid $pid"
  elif [ -f "$PIDFILE" ]; then echo "launcher stopped (stale pidfile $PIDFILE)"
  else echo "launcher stopped"; fi
  echo "log $LOGFILE"
  echo "container ${c:-none}"
  if port_answers; then echo "port 127.0.0.1:$PORT answering"; else echo "port 127.0.0.1:$PORT closed"; fi
  echo "lease ${lease:-none}"
  echo "stray ${stray:-none}" | tr '\n' ' '; echo
  status_verdict "$up" "$c" "$lease" "$stray"
}

status_verdict() {
  local up="$1" c="$2" lease="$3" stray="$4" port=0
  port_answers && port=1
  if [ "$up" = 1 ] && [ -n "$c" ] && [ "$port" = 1 ] && ! printf '%s\n' "$lease" | grep -q '^stale '; then
    echo "verdict running"
    return 0
  fi
  if [ "$up" = 0 ] && [ -z "$c" ] && [ "$port" = 0 ] && [ -z "$stray" ] && ! printf '%s\n' "$lease" | grep -q '^stale '; then
    echo "verdict stopped"
    return 3
  fi
  echo "verdict inconsistent: launcher up=$up container=${c:-none} port=$port; $SELF stop to reconcile" >&2
  return 1
}
