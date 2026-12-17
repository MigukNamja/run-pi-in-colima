dispatch() {
  local func rc=0
  func="$(reg_field "$1" 2)" || func=""
  if [ -z "$func" ] || ! declare -F "$func" >/dev/null 2>&1; then
    printf 'verify-local: step %s has no routing arm\n' "$1" >&2
    return 1
  fi
  "$func" || rc=$?
  return $rc
}

LANE_STEPS=(health reachability complexity suite)
LANE_ON=0

in_lane() {
  [ "$LANE_ON" -eq 1 ] || return 1
  local s
  for s in "${LANE_STEPS[@]}"; do [ "$s" = "$1" ] && return 0; done
  return 1
}

dispatch_here() {
  local s="$1"
  if [ -n "$GATECOPY_DIR" ] && gatecopy_judges "$s"; then
    ( cd "$GATECOPY_DIR" && dispatch "$s" )
  else
    dispatch "$s"
  fi
}

run_lane_step() {
  local started=$SECONDS rc
  dispatch_here "$1" > "$LOG.lane.$1.out" 2>&1
  rc=$?
  printf '%s %s\n' "$rc" "$((SECONDS - started))" > "$LOG.lane.$1.rc.tmp"
  mv "$LOG.lane.$1.rc.tmp" "$LOG.lane.$1.rc"
}

run_repowise_lane() {
  local s
  for s in health reachability complexity; do
    want "$s" && run_lane_step "$s"
  done
}

stream_lane_step() {
  local out="$LOG.lane.$1.out" seen=0 size done=0
  while [ "$done" -eq 0 ]; do
    [ -f "$LOG.lane.$1.rc" ] && done=1
    size=$(wc -c < "$out")
    if [ "$size" -gt "$seen" ]; then
      tail -c +"$((seen + 1))" "$out" | head -c "$((size - seen))"
      seen=$size
    fi
    [ "$done" -eq 0 ] && sleep 1
  done
}