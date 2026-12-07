bounded_watchdog() {
  local pid="$1" tmo="$2" flag="${3:-/dev/null}"
  ( sleep "$tmo" & nap=$!; trap 'kill "$nap" 2>/dev/null; exit 0' TERM; wait "$nap" && printf 'timeout\n' > "$flag"; kill "$pid" 2>/dev/null ) </dev/null >/dev/null 2>&1 &
  BOUNDED_WATCHDOG_PID=$!
}

bounded_run() {
  local out="$1" tmo="$2" rc=0 gpid
  shift 2
  "$@" >"$out" 2>/dev/null &
  gpid=$!
  bounded_watchdog "$gpid" "$tmo"
  wait "$gpid" || rc=$?
  kill "$BOUNDED_WATCHDOG_PID" 2>/dev/null || true
  wait "$BOUNDED_WATCHDOG_PID" 2>/dev/null || true
  return "$rc"
}
