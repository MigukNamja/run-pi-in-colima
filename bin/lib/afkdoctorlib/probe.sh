afkdoctor_probe_detail() {
  local detail first esc
  esc="$(printf '\033')"
  if printf '%s' "$PROBE_ERR" | grep -q 'ERROR:'; then
    detail="$(printf '%s' "$PROBE_ERR" | sed -n '/ERROR:/,$p' | sed "s/${esc}\[[0-9;]*m//g" | awk '{ if (NR > 1) printf " … "; printf "%s", $0 }')"
    if [[ ${#detail} -gt 200 ]]; then detail="${detail:0:200}…"; fi
    printf '%s\n' "$detail"
    return 0
  fi
  first="$(printf '%s' "$PROBE_ERR" | sed "s/${esc}\[[0-9;]*m//g" | awk 'NF { print; exit }')"
  if [[ -n "$first" ]]; then
    if [[ ${#first} -gt 120 ]]; then first="${first:0:120}…"; fi
    printf '%s\n' "preflight probe failed (rc $PROBE_RC): $first"
  else
    printf '%s\n' "preflight probe failed (rc $PROBE_RC, no ERROR line)"
  fi
}

afkdoctor_probe_reset() {
  PROBE_RC=0; PROBE_TIMED_OUT=0; PROBE_OUT=""; PROBE_ERR=""
}

afkdoctor_probe_limits() {
  local tmo="${AFK_DOCTOR_PROBE_TIMEOUT:-5}"
  case "$tmo" in ''|*[!0-9]*|0) tmo=5 ;; esac
  PROBE_TIMEOUT_S="$tmo"
}

afkdoctor_probe_watchdog() {
  ( sleep "$2" & nap=$!; trap 'kill "$nap" 2>/dev/null; exit 0' TERM; wait "$nap" && printf 'timeout\n' > "$3"; kill "$1" 2>/dev/null ) </dev/null >/dev/null 2>&1 &
  PROBE_WATCHDOG_PID=$!
}

afkdoctor_probe_supervise() {
  local pid kpid rc=0
  "$REPO_ROOT/$PROBE" --preflight > "$1" 2> "$2" &
  pid=$!
  afkdoctor_probe_watchdog "$pid" "$PROBE_TIMEOUT_S" "$3"
  kpid="$PROBE_WATCHDOG_PID"
  wait "$pid" || rc=$?
  kill "$kpid" 2>/dev/null || true
  wait "$kpid" 2>/dev/null || true
  if [[ $rc -ne 0 ]]; then
    PROBE_RC="$rc"
    if [[ -f "$3" ]]; then PROBE_TIMED_OUT=1; fi
  fi
}

afkdoctor_probe_run() {
  afkdoctor_probe_reset
  afkdoctor_probe_limits
  local out err flag
  out="$(mktemp "${TMPDIR:-/tmp}/afk-doctor-out.XXXXXX")" || return 0
  err="$(mktemp "${TMPDIR:-/tmp}/afk-doctor-err.XXXXXX")" || { rm -f "$out" 2>/dev/null || true; return 0; }
  flag="$out.t"
  rm -f "$flag" 2>/dev/null || true
  afkdoctor_probe_supervise "$out" "$err" "$flag"
  PROBE_OUT="$(cat "$out")"
  PROBE_ERR="$(cat "$err")"
  rm -f "$out" "$err" "$flag" 2>/dev/null || true
  return 0
}
