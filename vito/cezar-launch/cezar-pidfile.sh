pidfile_staleness() {
  [ -e "$PIDFILE" ] || return 1
  local pid
  if ! pid="$(read_pid)"; then
    echo "corrupt contents"
  elif ! proc_alive "$pid"; then
    echo "dead pid $pid"
  elif ! ps -p "$pid" -o command= 2>/dev/null | grep -q -- "$PROC_PATTERN"; then
    echo "pid $pid is another process"
  else
    return 1
  fi
}

reconcile_pidfile() {
  local why
  why="$(pidfile_staleness)" || return 1
  rm -f "$PIDFILE"
  printf '%s\n' "removed stale pidfile $PIDFILE ($why)"
}
