READY_TIMEOUT="${CEZAR_START_TIMEOUT:-900}"
POLL="${CEZAR_POLL:-0.25}"
FRAME_DELAY="${CEZAR_FRAME_DELAY:-0.08}"
POLL_FRAMES=4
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
  printf '\r\033[K\033[38;5;27m%s\033[0m %s' "${FRAMES[$((i % ${#FRAMES[@]}))]}" "$msg"
}

clear_line() {
  [ "$1" = 1 ] && printf '\r\033[K'
  return 0
}

show_wait() {
  local tty="$1" i="$2" state="$3"
  if [ "$tty" = 1 ]; then
    spin "$i" "starting up (${state#waiting: })"
    sleep "$FRAME_DELAY"
    return 0
  fi
  [ "$state" = "$LAST_WAIT" ] || echo "$state"
  LAST_WAIT="$state"
  sleep "$POLL"
}

wait_ready() {
  local pid="$1" start state="" i=0 tty=0
  LAST_WAIT=""
  [ -t 1 ] && tty=1
  start="$(date +%s)"
  while :; do
    if [ "$tty" = 0 ] || [ $((i % POLL_FRAMES)) = 0 ]; then state="$(ready_state "$pid")"; fi
    case "$state" in
      ready) clear_line "$tty"; return 0 ;;
      dead) clear_line "$tty"; return 1 ;;
    esac
    if [ $(($(date +%s) - start)) -ge "$READY_TIMEOUT" ]; then clear_line "$tty"; return 2; fi
    show_wait "$tty" "$i" "$state"
    i=$((i + 1))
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
  [ "$rc" = 2 ] || start_leftovers
}

start_leftovers() {
  local left
  left="$(leftovers)"
  [ -n "$left" ] || return 0
  echo "cezar start left:" >&2
  printf '%s\n' "$left" >&2
}

cmd_status() {
  local pid="" up=0 c lease stray bad=0 dns=""
  local note=""
  if is_running; then pid="$(read_pid)"; up=1; else note="$(reconcile_pidfile)"; fi
  c="$(cockpit_containers | head -n 1)"
  lease="$(lease_state)"
  stray=""
  [ "$up" = 0 ] && stray="$(leftovers)"
  if [ "$up" = 1 ]; then echo "launcher running pid $pid"
  elif [ -n "$note" ]; then echo "launcher stopped; $note"
  else echo "launcher stopped"; fi
  echo "log $LOGFILE"
  echo "container ${c:-none}"
  if port_answers; then echo "port 127.0.0.1:$PORT answering"; else echo "port 127.0.0.1:$PORT closed"; fi
  echo "lease ${lease:-none}"
  echo "stray ${stray:-none}" | tr '\n' ' '; echo
  if tailnet_container "$c"; then
    if dns="$(tailscale_dnsname 2>/dev/null)"; then echo "tailnet https://$dns:8443"
    else echo "tailnet on (hosted); cannot read the Tailscale DNS name; open http://127.0.0.1:$PORT on this Mac"; fi
  else
    echo "tailnet off (loopback only: http://127.0.0.1:$PORT)"
  fi
  status_verdict "$up" "$c" "$lease" "$stray"
}

lease_stale() {
  printf '%s\n' "$1" | grep -q '^stale '
}

status_verdict() {
  local up="$1" c="$2" lease="$3" stray="$4" port=0 stale=0
  port_answers && port=1
  lease_stale "$lease" && stale=1
  if [ "$up$port$stale" = 110 ] && [ -n "$c" ]; then
    echo "verdict running"
    return 0
  fi
  if [ "$up$port$stale" = 000 ] && [ -z "$c$stray" ]; then
    echo "verdict stopped"
    return 3
  fi
  echo "verdict inconsistent: launcher up=$up container=${c:-none} port=$port; $SELF stop to reconcile" >&2
  return 1
}
