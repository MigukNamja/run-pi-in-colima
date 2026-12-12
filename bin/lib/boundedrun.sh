bounded_watchdog() {
  local gpid="$1" tmo="$2" mark="${3:-}"
  ( sleep "$tmo" & nap=$!; trap 'kill "$nap" 2>/dev/null; exit 0' TERM; wait "$nap" && { [[ -z "$mark" ]] || printf 'timeout\n' > "$mark"; kill "$gpid" 2>/dev/null; } ) </dev/null >/dev/null 2>&1 &
}

bounded_run() {
  local out="$1" tmo="$2" rc=0 gpid kpid
  shift 2
  "$@" >"$out" 2>/dev/null &
  gpid=$!
  bounded_watchdog "$gpid" "$tmo"
  kpid=$!
  wait "$gpid" || rc=$?
  kill "$kpid" 2>/dev/null || true
  wait "$kpid" 2>/dev/null || true
  return "$rc"
}
