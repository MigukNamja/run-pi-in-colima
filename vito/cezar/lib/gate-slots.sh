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
  local dir="$1" count="$2" i fd
  for ((i = 0; i < count; i++)); do
    exec {fd}>>"$dir/slot.$i" || continue
    if flock -n "$fd"; then
      SLOT_INDEX="$i"
      printf '%s\n' "$$" > "$dir/slot.$i"
      return 0
    fi
    exec {fd}>&-
  done
  return 1
}

slot_acquire() {
  [ -z "${SLOT_INDEX:-}" ] || return 0
  local dir count start now announced=0
  dir="$(slot_dir)" || { printf '%s\n' "slot: no writable slot directory; running without admission" >&2; return 0; }
  start="$(date +%s)"
  while :; do
    count="$(slot_count)"
    slot_try "$dir" "$count" && break
    if [ "$announced" = 0 ]; then
      printf '%s\n' "slot: queued, all $count suite slots busy (dir $dir)"
      announced=1
    fi
    sleep "${CEZAR_SLOT_POLL:-2}"
  done
  now="$(date +%s)"
  SLOT_COUNT="$count"
  SUITE_TEST_CONCURRENCY="$(slot_test_concurrency "$count")"
  export SUITE_TEST_CONCURRENCY
  printf '%s\n' "slot: acquired slot $SLOT_INDEX of $count after $((now - start))s queued; test-concurrency=$SUITE_TEST_CONCURRENCY"
}
