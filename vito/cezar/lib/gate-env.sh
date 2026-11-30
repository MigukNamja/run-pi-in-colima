probe_full() {
  head -c 65536 /dev/zero > "$1" 2>/dev/null && { rm -f "$1"; return 1; }
  rm -f "$1" 2>/dev/null
  return 0
}

gate_disk_full() {
  local dir
  [ -n "${CEZAR_GATE_PROBE:-}" ] && { probe_full "$CEZAR_GATE_PROBE"; return; }
  for dir in "$(gate_tmp)" "${TMPDIR:-}" "$(node -p 'require("os").tmpdir()' 2>/dev/null)"; do
    [ -n "$dir" ] && [ -d "$dir" ] || continue
    probe_full "$dir/.probe.$$" && return 0
  done
  return 1
}

abort_on_env_exit() {
  [ "$2" -eq 75 ] || return 0
  ENV_KEEP=1
  gate_die 75 "cezar-gate: ENVIRONMENT FAILURE: step $1 reported no usable temp directory (exit 75); not a code failure, do not repair"
}

abort_on_enospc() {
  printf '%s\n' "$2" | grep -qaiE 'ENOSPC|no space left on device' || return 0
  gate_disk_full || return 0
  ENV_KEEP=1
  gate_die 75 "cezar-gate: ENVIRONMENT FAILURE: step $1 ran out of disk space (ENOSPC); not a code failure, do not repair"
}

abort_on_deadline() {
  local line domain secs done
  line="$(printf '%s\n' "$2" | grep -aE '^ *FAIL .* — exceeded [0-9]+s' | head -1 || true)"
  [ -n "$line" ] || return 0
  domain="$(printf '%s\n' "$line" | sed -E 's/^ *FAIL ([^ ]+) — exceeded.*/\1/')"
  secs="$(printf '%s\n' "$line" | sed -E 's/.*exceeded ([0-9]+)s.*/\1/')"
  done="$(printf '%s\n' "$2" | grep -acE '^ *(not )?ok ' || true)"
  ENV_KEEP=1
  printf '%s\n' "suite-deadline: domain $domain" > "$ENV_MARKER"
  gate_die 75 "cezar-gate: ENVIRONMENT FAILURE: step $1 domain $domain was killed at its ${secs}s deadline after ${done} tests completed; the baseline comparison was not possible; not a code failure, do not repair"
}
