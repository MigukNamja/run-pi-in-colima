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
