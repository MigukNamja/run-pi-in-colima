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

ENV_MARKER=tmp/environment-failure

arm_marker() {
  mkdir -p tmp && : > "$ENV_MARKER" || gate_die 2 "cezar-gate: cannot create $ENV_MARKER"
  trap disarm_marker EXIT
}

disarm_marker() {
  gate_cleanup
  [ "${ENV_KEEP:-0}" = 1 ] || rm -f "$ENV_MARKER"
}

env_fault() {
  local step="$1" text="$2" pattern="$3" probe="$4" flood="$5" label="$6" desc="$7" count probed=no
  count="$(printf '%s\n' "$text" | grep -aviE '^ *(not ok|ok) |^ *# Subtest:' | grep -aciE "$pattern")" || count=0
  [ "${count:-0}" -gt 0 ] || return 0
  "$probe" && probed=yes
  [ "$probed" = yes ] || { [ -n "$flood" ] && [ "$count" -ge "$flood" ]; } || return 0
  ENV_KEEP=1
  printf '%s\n' "$label: matches=$count probe=$probed" > "$ENV_MARKER"
  gate_die 75 "cezar-gate: ENVIRONMENT FAILURE: step $step $desc (matches=$count, probe=$probed); not a code failure, do not repair"
}

ENV_CAUSE_RE='^   FAIL [a-z-]+ — the step cannot run here: |^   [a-z-]+ version is [^ ]+ but vito/cezar/lib/tools\.list pins [^ ]+;|^   gate-verdict: .*"failureClass":"infra"'

step_env_cause() {
  awk -v step="$1" -v re="$ENV_CAUSE_RE" '
    BEGIN { cur = step }
    /^== [a-z-]+[ \t]*$/ { cur = ($2 == "summary" ? "" : $2); next }
    cur == step && $0 ~ re { sub(/^ +/, ""); print; exit }
  ' <<<"$2"
}

abort_on_env_step() {
  local cause
  cause="$(step_env_cause "$1" "$2")"
  [ -n "$cause" ] || return 0
  ENV_KEEP=1
  arm_marker
  printf 'step=%s\nreason=%s\n' "$1" "$cause" > "$ENV_MARKER"
  gate_die 75 "cezar-gate: ENVIRONMENT FAILURE: step $1 fails for an environment reason, not a code failure: $cause; do not repair"
}

abort_on_unattributable_step() {
  local why=""
  grep -aqF 'cezar-gate: ENVIRONMENT FAILURE' <<<"$2" && why="its output carries the gate's own ENVIRONMENT FAILURE line"
  grep -aqE "^== ${1}[[:space:]]*$" <<<"$2" || why="${why:+$why, and }it emitted no '== $1' section"
  [ -n "$why" ] || return 0
  ENV_KEEP=1
  printf 'step=%s\nreason=%s\n' "$1" "$why" > "$ENV_MARKER"
  gate_die 75 "cezar-gate: ENVIRONMENT FAILURE: step $1 failed for a reason its own output does not attribute to the code ($why); not a code failure, do not repair"
}

abort_on_env_steps() {
  local step
  for step in $1; do
    abort_on_env_step "$step" "$2"
  done
  return 0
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
  near="$(printf '%s\n' "$2" | grep -aF -f <(gate_scratch_dirs))" || near=""

  env_fault "$1" "$near" 'Permission denied|EACCES' gate_noexec "" noexec "could not execute files in its scratch directory (noexec)"
}

abort_on_deadline() {
  local line domain secs done
  line="$(printf '%s\n' "$2" | grep -aE '^ *FAIL .* — exceeded [0-9]+s' | head -1)" || line=""

  [ -n "$line" ] || return 0
  domain="$(printf '%s\n' "$line" | sed -E 's/^ *FAIL ([^ ]+) — exceeded.*/\1/')"
  secs="$(printf '%s\n' "$line" | sed -E 's/.*exceeded ([0-9]+)s.*/\1/')"
  done="$(printf '%s\n' "$2" | grep -acE '^ *(not )?ok ')" || done=0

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
    df -Pk /tmp ${TMPDIR:+"$TMPDIR"} /state/tmp "${XDG_CACHE_HOME:-/dev/null}" "${HOME:-/dev/null}/.cache" 2>&1 || echo "df could not read the gate scratch mounts"
    echo "TMPDIR=${TMPDIR:-} HOME=${HOME:-} XDG_CACHE_HOME=${XDG_CACHE_HOME:-} CEZAR_GATE_TMP=${CEZAR_GATE_TMP:-} MIN_KB=${CEZAR_GATE_MIN_KB:-2097152} name=$name"
    if [ -n "${CEZAR_GATE_TMP_RESOLVED:-}" ]; then echo "chosen=$CEZAR_GATE_TMP_RESOLVED"; df -Pk "$CEZAR_GATE_TMP_RESOLVED" 2>&1 || echo "df could not read $CEZAR_GATE_TMP_RESOLVED"; fi
  } >> tmp/gate-scratch.log 2>&1
  return 0
}
