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
  printf '%s\n' "$json" >> "$log" 2>/dev/null || { echo "load: the sample for $step could not be appended to $log" >&2; return 0; }
}

INFRA_MARKER=tmp/infra-abandoned

infra_signature() {
  printf '%s\n' "$1" | grep -aqE '^ *FAIL .* — exceeded [0-9]+s|test timed out after [0-9]+ms'
}

infra_event() {
  local log
  log="$(load_run_log)" || return 0
  [ -w "$log" ] || [ -w "$(dirname "$log")" ] || return 0
  printf '{"type":"%s","step":"%s","attempt":%s,"waited":%s,"ts":"%s"}\n' "$1" "$2" "$3" "${4:-0}" "$(date -u +%Y-%m-%dT%H:%M:%S.000Z)" >> "$log" 2>/dev/null || { echo "infra: the $1 event could not be appended to $log" >&2; return 0; }
}

load_contended() {
  local line
  line="$(load_sample "${1:-gate}" "${2:-poll}")"
  case "$line" in *contended=true*) return 0 ;; esac
  return 1
}

load_delay() {
  local d=$(( $1 * (75 + RANDOM % 51) / 100 )) left="$2"
  if [ "$d" -ge "$left" ]; then d="$left"; fi
  [ "$d" -ge 1 ] || d=1
  printf '%s\n' "$d"
}

load_wait_idle() {
  local step="$1" phase="$2" ceiling="$3" wait="$4" slept="$5" delay
  while load_contended "$step" "$phase"; do
    [ "$slept" -lt "$ceiling" ] || { printf '%s\n' "$slept"; return 1; }
    delay="$(load_delay "$wait" "$((ceiling - slept))")"
    printf '%s\n' "cezar-gate: $phase: step $step is contended; waiting ${delay}s (waited ${slept}s of ${ceiling}s)" >&2
    sleep "$delay"
    slept=$((slept + delay))
    wait=$((wait * 2))
  done
  printf '%s\n' "$slept"
}

infra_wait_idle() {
  load_wait_idle "$1" infra-wait "${CEZAR_INFRA_WAIT_CEILING_SECS:-1800}" "${CEZAR_INFRA_BACKOFF_SECS:-30}" "${INFRA_WAITED:-0}"
}

admission_wait() {
  local step="$1" waited waited_rc=0
  waited="$(load_wait_idle "$step" admission "${CEZAR_GATE_ADMISSION_WAIT_SECS:-900}" "${CEZAR_GATE_ADMISSION_BACKOFF_SECS:-30}" 0)" || waited_rc=$?
  [ -n "$waited" ] && [ "$waited" -gt 0 ] || return 0
  if [ "$waited_rc" -eq 0 ]; then
    printf '%s\n' "cezar-gate: admission: step $step started after ${waited}s of deferral" >&2
  else
    printf '%s\n' "cezar-gate: admission: step $step is still contended after ${waited}s of deferral; starting anyway" >&2
  fi
  return 0
}

infra_run() {
  local step="$1" textfile="$2" attempt=0 text cap="${CEZAR_INFRA_RETRIES:-2}" waited
  shift 2
  INFRA_ABANDONED=0
  INFRA_WAITED=0
  INFRA_ATTEMPTS=0
  INFRA_WHY=""
  while :; do
    INFRA_RC=0
    INFRA_OUT="$("$@" 2>&1)" || INFRA_RC=$?
    [ "$INFRA_RC" -ne 0 ] || return 0
    text="$INFRA_OUT"
    [ "$textfile" = - ] || text="$text"$'\n'"$(cat "$textfile" 2>/dev/null)"
    infra_signature "$text" || return 0
    load_contended "$step" retry || return 0
    if [ "$attempt" -ge "$cap" ]; then
      INFRA_ABANDONED=1
      INFRA_WHY="spent its ${cap} requeues"
      return 0
    fi
    attempt=$((attempt + 1))
    INFRA_ATTEMPTS=$attempt
    waited="$(infra_wait_idle "$step")" || { INFRA_ABANDONED=1; INFRA_WAITED="$waited"; INFRA_WHY="waited past its ${CEZAR_INFRA_WAIT_CEILING_SECS:-1800}s ceiling"; return 0; }
    INFRA_WAITED="$waited"
    printf '%s\n' "cezar-gate: infra-retry: step $step hit a timeout under CPU contention; requeue $attempt of $cap, ${INFRA_WAITED}s waited for the load to clear" >&2
    infra_event infra-retry "$step" "$attempt" "$INFRA_WAITED"
  done
}

abort_on_infra() {
  [ "${INFRA_ABANDONED:-0}" = 1 ] || return 0
  mkdir -p tmp
  printf 'step=%s\nwaited=%s\nceiling=%s\nwhy=%s\n' "$1" "${INFRA_WAITED:-0}" "${CEZAR_INFRA_WAIT_CEILING_SECS:-1800}" "${INFRA_WHY:-}" > "$INFRA_MARKER"
  infra_event infra-abandoned "$1" "${INFRA_ATTEMPTS:-0}" "${INFRA_WAITED:-0}"
  gate_die 76 "cezar-gate: INFRA-ABANDONED: step $1 timed out under CPU contention, waited ${INFRA_WAITED:-0}s for the load to clear and ${INFRA_WHY:-gave up}; not a code failure, do not repair"
}

gate_infra_abandoned() {
  [ -f "$INFRA_MARKER" ] || { echo "not infra: no infra-abandoned marker, the gate gave up waiting for the load to clear"; return 1; }
  echo "infra-abandoned, not a code failure the repair agent can fix:"
  cat "$INFRA_MARKER"
}

CAPTURE_DIAG=tmp/capture-diagnosis.txt

capture_tree_rss() {
  ps -eo pid=,ppid=,rss= 2>/dev/null | awk -v root="$1" '{ kid[$1] = $2; rss[$1] = $3 } END { for (p in kid) { q = p; while (q != "" && q != 0 && q != root) q = kid[q]; if (q == root) sum += rss[p] } print sum + 0 }'
}

capture_sample_peak() {
  local pid="$1" out="$2" peak=0 now
  while kill -0 "$pid" 2>/dev/null; do
    now="$(capture_tree_rss "$pid")"
    [ "$now" -le "$peak" ] || { peak="$now"; printf '%s\n' "$peak" > "$out"; }
    sleep 1
  done
  return 0
}

capture_oom_kills() {
  awk '$1 == "oom_kill" { print $2; found = 1 } END { exit !found }' "${CEZAR_CGROUP_EVENTS:-/sys/fs/cgroup/memory.events}" 2>/dev/null
}

capture_run() {
  local pid sampler rc=0 started="$SECONDS" oom_before oom_after=""
  mkdir -p tmp
  rm -f tmp/capture-peak-kb tmp/capture-run.txt
  oom_before="$(capture_oom_kills)" || oom_before=""
  "$@" &
  pid=$!
  capture_sample_peak "$pid" tmp/capture-peak-kb &
  sampler=$!
  wait "$pid" || rc=$?
  wait "$sampler" 2>/dev/null
  oom_after="$(capture_oom_kills)" || oom_after=""
  printf 'rc=%s\nseconds=%s\noom_before=%s\noom_after=%s\n' "$rc" "$((SECONDS - started))" "$oom_before" "$oom_after" > tmp/capture-run.txt
  return "$rc"
}

capture_cancelled_titles() {
  awk '/^ *not ok [0-9]+ - / { t = $0; sub(/^ *not ok [0-9]+ - /, "", t) } /failureType: .(cancelledByParent|testTimeoutFailure|testCancelled)/ { print t }' "$1" | sort -u
}

capture_timeout_ms() {
  local timeout_ms="${SUITE_TEST_TIMEOUT_MS:-}"
  case "$timeout_ms" in ''|0*|*[!0-9]*) timeout_ms=120000 ;; esac
  printf '%s' "$timeout_ms"
}

capture_diagnose() {
  local out="$1" sig rc seconds oom_before oom_after peak signal="none" timeout_ms fired cancelled last tests
  rc="$(sed -n 's/^rc=//p' tmp/capture-run.txt 2>/dev/null)"; rc="${rc:-unknown}"
  seconds="$(sed -n 's/^seconds=//p' tmp/capture-run.txt 2>/dev/null)"
  oom_before="$(sed -n 's/^oom_before=//p' tmp/capture-run.txt 2>/dev/null)"
  oom_after="$(sed -n 's/^oom_after=//p' tmp/capture-run.txt 2>/dev/null)"
  case "$rc" in ''|*[!0-9]*) ;; *) [ "$rc" -le 128 ] || signal="$(kill -l "$((rc - 128))" 2>/dev/null || echo "$((rc - 128))")" ;; esac
  sig="$(awk '/terminated by signal [A-Z0-9]+/ { print $NF; exit }' "$out")"
  [ -z "$sig" ] || signal="$sig"
  timeout_ms="$(capture_timeout_ms)"
  fired="$(awk 'match($0, /test timed out after [0-9]+ms|exceeded [0-9]+s/) { c[substr($0, RSTART, RLENGTH)]++ } END { for (k in c) { printf "%s%dx %s", sep, c[k], k; sep = "," } }' "$out")"
  [ -n "$fired" ] || fired="none seen in the output"
  cancelled="$(capture_cancelled_titles "$out" | paste -sd';' -)"
  [ -n "$cancelled" ] || cancelled="none"
  last="$(awk '/^ *# Subtest: / { t = $0 } END { sub(/^ *# Subtest: /, "", t); print t }' "$out")"
  [ -n "$last" ] || last="unavailable (the TAP stream names no started test)"
  peak="$(cat tmp/capture-peak-kb 2>/dev/null)"
  [ -n "$peak" ] && peak="${peak}KB" || peak="unavailable (no ps sample)"
  tests="$(awk '/^# tests [0-9]+$/ { n = $3 } END { print n }' "$out")"
  {
    printf 'capture-diagnosis: exit=%s signal=%s duration=%ss tap_summary=%s tests=%s\n' "$rc" "$signal" "${seconds:-unknown}" "$(grep -aqE '^# tests [0-9]+$' "$out" && echo present || echo missing)" "${tests:-unavailable}"
    printf 'capture-diagnosis: per_test_timeout=%sms timeouts_fired=%s\n' "$timeout_ms" "$fired"
    printf 'capture-diagnosis: peak_tree_rss=%s oom_kills=%s\n' "$peak" "$( [ -n "$oom_before" ] && [ -n "$oom_after" ] && echo "$((oom_after - oom_before))" || echo 'unavailable (no cgroup memory.events)')"
    printf 'capture-diagnosis: last_started=%s\n' "$last"
    printf 'capture-diagnosis: cancelled=%s\n' "$cancelled"
  } > "$CAPTURE_DIAG"
  cat "$CAPTURE_DIAG"
  capture_event "$(paste -sd'|' "$CAPTURE_DIAG")"
}

capture_flaky_note() {
  local prior; prior="$(gate_failure_file coverage-capture).prev"
  [ -f "$prior" ] || return 0
  printf 'coverage-capture: FLAKY: passed after an earlier failure (%s); not a clean pass\n' "$(sed -n 's/^reason=//p' "$prior" | head -n 1)"
  capture_event "flaky: passed after an earlier failure"
  rm -f "$prior"
}

capture_event() {
  local log text="$1"
  log="$(load_run_log)" || return 0
  [ -w "$log" ] || [ -w "$(dirname "$log")" ] || return 0
  text="$(printf '%s' "$text" | sed 's/\\/\\\\/g; s/"/\\"/g')"
  printf '{"type":"capture-diagnosis","detail":"%s","ts":"%s"}\n' "$text" "$(date -u +%Y-%m-%dT%H:%M:%S.000Z)" >> "$log"
}
