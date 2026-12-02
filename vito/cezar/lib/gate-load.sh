load_cpus() {
  local n="${CEZAR_SLOT_CPUS_TOTAL:-}"
  [ -n "$n" ] || n="$(nproc 2>/dev/null)" || n=1
  printf '%s\n' "$n"
}

load_psi_avg10() {
  local f="${CEZAR_PSI_FILE:-/proc/pressure/cpu}"
  [ -r "$f" ] || return 1
  awk '$1 == "some" { for (i = 2; i <= NF; i++) if ($i ~ /^avg10=/) { sub("avg10=", "", $i); print $i; found = 1 } } END { exit !found }' "$f"
}

load_run_log() {
  [ -n "${CEZAR_RUN_LOG:-}" ] && { printf '%s\n' "$CEZAR_RUN_LOG"; return 0; }
  [ -n "${CEZ_WORKTREE:-}" ] && [ -n "${CEZ_RUN_ID:-}" ] || return 1
  printf '%s\n' "$CEZ_WORKTREE/../../runs/$CEZ_RUN_ID.ndjson"
}

load_sample() {
  local step="$1" phase="$2" f="${CEZAR_LOADAVG_FILE:-/proc/loadavg}" l1 l5 l15 cpus psi source contended log json
  read -r l1 l5 l15 _ < "$f" 2>/dev/null || { l1=0; l5=0; l15=0; }
  cpus="$(load_cpus)"
  if psi="$(load_psi_avg10)"; then
    source=psi
    contended="$(awk -v p="$psi" -v t="${CEZAR_PSI_CONTENDED:-20}" 'BEGIN { print (p + 0 >= t + 0) ? "true" : "false" }')"
  else
    source=loadavg
    psi=null
    contended="$(awk -v l="$l1" -v c="$cpus" 'BEGIN { print (l / c >= 1) ? "true" : "false" }')"
  fi
  printf 'load: step=%s phase=%s loadavg=%s,%s,%s cpus=%s psi_some_avg10=%s source=%s contended=%s\n' "$step" "$phase" "$l1" "$l5" "$l15" "$cpus" "$psi" "$source" "$contended"
  log="$(load_run_log)" || return 0
  [ -w "$log" ] || [ -w "$(dirname "$log")" ] || return 0
  json="$(printf '{"type":"load-sample","step":"%s","phase":"%s","loadavg":[%s,%s,%s],"cpus":%s,"psiSomeAvg10":%s,"source":"%s","contended":%s,"ts":"%s"}' "$step" "$phase" "$l1" "$l5" "$l15" "$cpus" "$psi" "$source" "$contended" "$(date -u +%Y-%m-%dT%H:%M:%S.000Z)")"
  printf '%s\n' "$json" >> "$log" 2>/dev/null || true
}

INFRA_MARKER=tmp/infra-abandoned

infra_signature() {
  printf '%s\n' "$1" | grep -aqE '^ *FAIL .* — exceeded [0-9]+s|test timed out after [0-9]+ms'
}

infra_event() {
  local log
  log="$(load_run_log)" || return 0
  [ -w "$log" ] || [ -w "$(dirname "$log")" ] || return 0
  printf '{"type":"%s","step":"%s","attempt":%s,"retries":%s,"ts":"%s"}\n' "$1" "$2" "$3" "${CEZAR_INFRA_RETRIES:-2}" "$(date -u +%Y-%m-%dT%H:%M:%S.000Z)" >> "$log" 2>/dev/null || true
}

infra_run() {
  local step="$1" textfile="$2" attempt=0 text cap="${CEZAR_INFRA_RETRIES:-2}" wait="${CEZAR_INFRA_BACKOFF_SECS:-30}"
  shift 2
  INFRA_ABANDONED=0
  while :; do
    INFRA_RC=0
    INFRA_OUT="$("$@" 2>&1)" || INFRA_RC=$?
    [ "$INFRA_RC" -ne 0 ] || return 0
    text="$INFRA_OUT"
    [ "$textfile" = - ] || text="$text"$'\n'"$(cat "$textfile" 2>/dev/null)"
    infra_signature "$text" || return 0
    load_sample "$step" retry | grep -q 'contended=true' || return 0
    if [ "$attempt" -ge "$cap" ]; then
      INFRA_ABANDONED=1
      return 0
    fi
    attempt=$((attempt + 1))
    printf '%s\n' "cezar-gate: infra-retry: step $step hit a timeout under CPU contention; requeue $attempt of $cap after ${wait}s" >&2
    infra_event infra-retry "$step" "$attempt"
    sleep "$wait"
    wait=$((wait * 2))
  done
}

abort_on_infra() {
  [ "${INFRA_ABANDONED:-0}" = 1 ] || return 0
  mkdir -p tmp
  printf 'step=%s\nretries=%s\n' "$1" "${CEZAR_INFRA_RETRIES:-2}" > "$INFRA_MARKER"
  infra_event infra-abandoned "$1" "${CEZAR_INFRA_RETRIES:-2}"
  gate_die 76 "cezar-gate: INFRA-ABANDONED: step $1 timed out under CPU contention on every one of ${CEZAR_INFRA_RETRIES:-2} requeues; not a code failure, do not repair"
}

gate_infra_abandoned() {
  [ -f "$INFRA_MARKER" ] || { echo "not infra: no infra-abandoned marker, the gate did not exhaust its requeues"; return 1; }
  echo "infra-abandoned, not a code failure the repair agent can fix:"
  cat "$INFRA_MARKER"
}
