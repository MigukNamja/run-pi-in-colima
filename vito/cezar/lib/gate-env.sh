probe_full() {
  head -c 65536 /dev/zero > "$1" 2>/dev/null && { rm -f "$1"; return 1; }
  rm -f "$1" 2>/dev/null
  return 0
}

gate_scratch_dirs() {
  local dir
  for dir in "$(gate_tmp)" "${TMPDIR:-}" "$(node -p 'require("os").tmpdir()' 2>/dev/null)"; do
    [ -n "$dir" ] && [ -d "$dir" ] && printf '%s\n' "$dir"
  done
  return 0
}

gate_disk_full() {
  local dir
  [ -n "${CEZAR_GATE_PROBE:-}" ] && { probe_full "$CEZAR_GATE_PROBE"; return; }
  while IFS= read -r dir; do
    probe_full "$dir/.probe.$$" && return 0
  done < <(gate_scratch_dirs)
  return 1
}

gate_exec_probe() {
  [ -n "${CEZAR_GATE_EXEC_FAILFILE:-}" ] && { [ ! -e "$CEZAR_GATE_EXEC_FAILFILE" ]; return; }
  [ -n "${CEZAR_GATE_EXEC_PROBE:-}" ] && { [ "$CEZAR_GATE_EXEC_PROBE" = ok ]; return; }
  local f="$1/.probe-exec.$$" rc=1
  if printf '#!/bin/sh\nexit 0\n' > "$f" 2>/dev/null && chmod +x "$f" 2>/dev/null && "$f" 2>/dev/null; then rc=0; fi
  rm -f "$f" 2>/dev/null
  return "$rc"
}

gate_noexec() {
  local dir
  while IFS= read -r dir; do
    gate_exec_probe "$dir" || return 0
  done < <(gate_scratch_dirs)
  return 1
}

env_fault() {
  local step="$1" text="$2" pattern="$3" probe="$4" flood="$5" label="$6" desc="$7" count probed=no
  count="$(printf '%s\n' "$text" | grep -aviE '^ *(not ok|ok) |^ *# Subtest:' | grep -aciE "$pattern" || true)"
  [ "${count:-0}" -gt 0 ] || return 0
  "$probe" && probed=yes
  [ "$probed" = yes ] || { [ -n "$flood" ] && [ "$count" -ge "$flood" ]; } || return 0
  ENV_KEEP=1
  printf '%s\n' "$label: matches=$count probe=$probed" > "$ENV_MARKER"
  gate_die 75 "cezar-gate: ENVIRONMENT FAILURE: step $step $desc (matches=$count, probe=$probed); not a code failure, do not repair"
}

abort_on_env_exit() {
  [ "$2" -eq 75 ] || return 0
  ENV_KEEP=1
  gate_die 75 "cezar-gate: ENVIRONMENT FAILURE: step $1 reported no usable temp directory (exit 75); not a code failure, do not repair"
}

abort_on_enospc() {
  env_fault "$1" "$2" 'ENOSPC|no space left on device' gate_disk_full "${CEZAR_ENOSPC_FLOOD:-20}" enospc "ran out of disk space (ENOSPC)"
}

abort_on_noexec() {
  local near
  near="$(printf '%s\n' "$2" | grep -aF -f <(gate_scratch_dirs) || true)"
  env_fault "$1" "$near" 'Permission denied|EACCES' gate_noexec "" noexec "could not execute files in its scratch directory (noexec)"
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

gate_tmp_usable() {
  mkdir -p "$1" 2>/dev/null && [ -w "$1" ]
}

gate_tmp_roomy() {
  local free
  gate_tmp_usable "$1" || return 1
  gate_exec_probe "$1" || { rmdir "$1" 2>/dev/null; return 1; }
  free="$(df -Pk "$1" 2>/dev/null | awk 'NR==2{print $4}')"
  case "$free" in ''|*[!0-9]*) return 1 ;; esac
  [ "$free" -ge "${CEZAR_GATE_MIN_KB:-2097152}" ] && return 0
  rmdir "$1" 2>/dev/null
  return 1
}

gate_tmp_report() {
  local name="$(basename "$PWD")" out="${1:-chose}"
  mkdir -p tmp 2>/dev/null || return 0
  {
    echo "== gate scratch $out =="
    df -Pk /tmp ${TMPDIR:+"$TMPDIR"} /state/tmp "${XDG_CACHE_HOME:-/dev/null}" "${HOME:-/dev/null}/.cache" 2>&1 || true
    echo "TMPDIR=${TMPDIR:-} HOME=${HOME:-} XDG_CACHE_HOME=${XDG_CACHE_HOME:-} CEZAR_GATE_TMP=${CEZAR_GATE_TMP:-} MIN_KB=${CEZAR_GATE_MIN_KB:-2097152} name=$name"
    [ -n "${CEZAR_GATE_TMP_RESOLVED:-}" ] && { echo "chosen=$CEZAR_GATE_TMP_RESOLVED"; df -Pk "$CEZAR_GATE_TMP_RESOLVED" 2>&1 || true; }
  } >> tmp/gate-scratch.log 2>&1
  return 0
}
