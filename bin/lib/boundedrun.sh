bounded_watchdog() {
  local gpid="$1" tmo="$2" mark="${3:-}"
  ( trap 'kill $(jobs -p) 2>/dev/null; exit 0' TERM; sleep "$tmo" & nap=$!; wait "$nap" && { [[ -z "$mark" ]] || printf 'timeout\n' > "$mark"; kill "$gpid" 2>/dev/null; } ) </dev/null >/dev/null 2>&1 &
}

bounded_stopped() {
  local pid="$1" rc=0
  kill "$pid" 2>/dev/null || rc=$?
  wait "$pid" 2>/dev/null || rc=$?
  ! kill -0 "$pid" 2>/dev/null
}

bounded_run() {
  local out="$1" tmo="$2" rc=0 gpid kpid
  shift 2
  "$@" >"$out" 2>/dev/null &
  gpid=$!
  bounded_watchdog "$gpid" "$tmo"
  kpid=$!
  wait "$gpid" || rc=$?
  if ! bounded_stopped "$kpid"; then
    printf 'bounded_run: the watchdog for %s outlived the command and is still running\n' "$gpid" >&2
  fi
  return "$rc"
}