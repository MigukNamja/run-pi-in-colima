slot_dir() {
  local d
  for d in "${CEZAR_SLOT_DIR:-}" "${CEZAR_GATE_STATE_TMP:-/state/tmp}/cezar-slots" "${TMPDIR:-/tmp}/cezar-slots"; do
    [ -n "$d" ] || continue
    mkdir -p "$d" 2>/dev/null && [ -w "$d" ] && { printf '%s\n' "$d"; return 0; }
  done
  return 1
}

slot_cpus() {
  local n="${CEZAR_SLOT_CPUS_TOTAL:-}"
  [ -n "$n" ] || n="$(nproc 2>/dev/null)" || n=1
  printf '%s\n' "$n"
}

slot_count() {
  local total load free need max n
  if [ -n "${CEZAR_SLOTS:-}" ]; then
    case "$CEZAR_SLOTS" in ''|*[!0-9]*|0) n=1 ;; *) n="$CEZAR_SLOTS" ;; esac
    printf '%s\n' "$n"
    return 0
  fi
  total="$(slot_cpus)"
  load="$(awk '{printf "%d", $1 + 0.999}' "${CEZAR_LOADAVG_FILE:-/proc/loadavg}" 2>/dev/null || echo 0)"
  need="${CEZAR_SLOT_CPUS:-2}"
  max="${CEZAR_SLOTS_MAX:-4}"
  free=$((total - load))
  n=$((free / need))
  [ "$n" -ge 1 ] || n=1
  [ "$n" -le "$max" ] || n="$max"
  printf '%s\n' "$n"
}

slot_test_concurrency() {
  local c=$(( $(slot_cpus) / $1 / 2 ))
  [ "$c" -ge 1 ] || c=1
  printf '%s\n' "$c"
}

slot_try() {
  local dir="$1" count="$2" i
  for ((i = 0; i < count; i++)); do
    exec 5>>"$dir/slot.$i" || continue
    if flock -n 5; then
      SLOT_INDEX="$i"
      export CEZAR_SLOT_HELD="$dir:$i:$$"
      printf '%s\n' "$$" > "$dir/slot.$i"
      return 0
    fi
    exec 5>&-
  done
  return 1
}

slot_nap_poll_int() {
  local poll="${CEZAR_SLOT_POLL:-2}"
  if [ "${BASH_VERSINFO[0]}" -lt 4 ] || { [ "${BASH_VERSINFO[0]}" -eq 4 ] && [ "${BASH_VERSINFO[1]}" -lt 1 ]; }; then
    poll="${poll%%.*}"
    [ "$poll" -ge 1 ] 2>/dev/null || poll=1
  fi
  SLOT_NAP_POLL="$poll"
}

slot_nap_rc_ok() {
  local v0="${BASH_VERSINFO[0]}" v1="${BASH_VERSINFO[1]}"
  case "$1" in
    0|142) return 0 ;;
    1) [ "$v0" -lt 4 ] && return 0
       [ "$v0" -eq 4 ] && [ "$v1" -lt 1 ] && return 0 ;;
  esac
  return 1
}

slot_nap() {
  local poll rc=0 fifo
  slot_nap_poll_int
  poll="$SLOT_NAP_POLL"
  if [ "${SLOT_NAP_FD:-}" != 9 ]; then
    fifo="${TMPDIR:-/tmp}/cezar-slot-nap-$$.fifo"
    if mkfifo "$fifo" 2>/dev/null && exec 9<>"$fifo"; then
      rm -f "$fifo"
      SLOT_NAP_FD=9
    else
      rm -f "$fifo" 2>/dev/null
    fi
  fi
  if [ "${SLOT_NAP_FD:-}" = 9 ]; then
    read -r -t "$poll" <&9 || rc=$?
  else
    read -r -t "$poll" < /dev/zero || rc=$?
  fi
  slot_nap_rc_ok "$rc" || { echo "slot: the ${poll}s nap read ended on status $rc" >&2; return 1; }
  return 0
}

slot_holder_pids() {
  local f
  for f in "$1"/slot.*; do
    [ -s "$f" ] && printf '%s ' "$(head -n 1 "$f")"
  done
}

slot_held_by_ancestor() {
  local held="${CEZAR_SLOT_HELD:-}" pid
  [ -n "$held" ] || return 1
  pid="${held##*:}"
  case "$pid" in ''|*[!0-9]*) return 1 ;; esac
  kill -0 "$pid" 2>/dev/null
}

slot_acquire() {
  [ -z "${SLOT_INDEX:-}" ] || return 0
  if slot_held_by_ancestor; then
    printf '%s\n' "slot: running inside the slot held by ${CEZAR_SLOT_HELD}"
    return 0
  fi
  local dir count start now announced=0 max
  command -v flock >/dev/null 2>&1 || { printf '%s\n' "slot: flock is not installed; install it (macOS: brew install flock) and rerun" >&2; exit 69; }
  max="${CEZAR_SLOT_MAX_WAIT:-3600}"
  dir="$(slot_dir)" || { printf '%s\n' "slot: no writable slot directory; running without admission" >&2; return 0; }
  start="$(date +%s)"
  while :; do
    count="$(slot_count)"
    slot_try "$dir" "$count" && break
    if [ "$announced" = 0 ]; then
      printf '%s\n' "slot: queued, all $count suite slots busy (dir $dir)"
      announced=1
    fi
    if [ "$(( $(date +%s) - start ))" -ge "$max" ]; then
      printf '%s\n' "slot: gave up after ${max}s waiting; all $count slots busy in $dir, held by pid $(slot_holder_pids "$dir")" >&2
      exit 75
    fi
    slot_nap
  done
  now="$(date +%s)"
  SLOT_COUNT="$count"
  SUITE_TEST_CONCURRENCY="$(slot_test_concurrency "$count")"
  export SUITE_TEST_CONCURRENCY
  printf '%s\n' "slot: acquired slot $SLOT_INDEX of $count after $((now - start))s queued; test-concurrency=$SUITE_TEST_CONCURRENCY"
}
