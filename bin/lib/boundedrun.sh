bounded_run() {
  local out="$1" tmo="$2" rc=0 gpid kpid
  shift 2
  "$@" >"$out" 2>/dev/null &
  gpid=$!
  ( sleep "$tmo" & nap=$!; trap 'kill "$nap" 2>/dev/null; exit 0' TERM; wait "$nap" && kill "$gpid" 2>/dev/null ) >/dev/null 2>&1 &
  kpid=$!
  wait "$gpid" || rc=$?
  kill "$kpid" 2>/dev/null || true
  wait "$kpid" 2>/dev/null || true
  return "$rc"
}
