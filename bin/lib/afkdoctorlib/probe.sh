source "${BASH_SOURCE[0]%/*}/../boundedrun.sh" || return 1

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
  PROBE_RC=0; PROBE_TIMED_OUT=0; PROBE_OUT=""; PROBE_ERR=""; PROBE_SETUP_ERR=""
}

afkdoctor_probe_limits() {
  local tmo="${AFK_DOCTOR_PROBE_TIMEOUT:-5}"
  case "$tmo" in ''|*[!0-9]*|0) tmo=5 ;; esac
  PROBE_TIMEOUT_S="$tmo"
}

afkdoctor_probe_watchdog() {
  bounded_watchdog "$1" "$2" "$3"
  PROBE_WATCHDOG_PID=$!
}

afkdoctor_probe_supervise() {
  local pid kpid rc=0
  "$REPO_ROOT/$PROBE" --preflight > "$1" 2> "$2" &
  pid=$!
  afkdoctor_probe_watchdog "$pid" "$PROBE_TIMEOUT_S" "$3"
  kpid="$PROBE_WATCHDOG_PID"
  wait "$pid" || rc=$?
  if ! bounded_stopped "$kpid"; then
    printf 'afk-doctor: the preflight watchdog for the probe is still running after its %ss bound\n' "$PROBE_TIMEOUT_S" >&2
  fi
  if [[ $rc -ne 0 ]]; then
    PROBE_RC="$rc"
    if [[ -f "$3" ]]; then PROBE_TIMED_OUT=1; fi
  fi
}

afkdoctor_probe_run() {
  afkdoctor_probe_reset
  afkdoctor_probe_limits
  local out err flag tmpdir="${TMPDIR:-/tmp}"
  out="$(mktemp "$tmpdir/afk-doctor-out.XXXXXX")" || { PROBE_SETUP_ERR="the probe stdout temp file could not be created (mktemp under $tmpdir)"; return 1; }
  err="$(mktemp "$tmpdir/afk-doctor-err.XXXXXX")" || { rm -f "$out"; PROBE_SETUP_ERR="the probe stderr temp file could not be created (mktemp under $tmpdir)"; return 1; }
  flag="$out.t"
  rm -f "$flag"
  afkdoctor_probe_supervise "$out" "$err" "$flag"
  PROBE_OUT="$(cat "$out")"
  PROBE_ERR="$(cat "$err")"
  rm -f "$out" "$err" "$flag"
  return 0
}
