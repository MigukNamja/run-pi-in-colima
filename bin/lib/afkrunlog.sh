AFKRUNLOG_POLL="${AFKRUNLOG_POLL:-0.5}"
AFKRUNLOG_POLLS="${AFKRUNLOG_POLLS:-1200}"
AFKRUNLOG_DRAIN_TRIES="${AFKRUNLOG_DRAIN_TRIES:-10}"
AFKRUNLOG_DRAIN_TICK="${AFKRUNLOG_DRAIN_TICK:-0.1}"
AFKRUNLOG_AWK_W="${AFKRUNLOG_AWK_W-}"
if [[ -z "$AFKRUNLOG_AWK_W" ]] && _rl_probe_err="$(awk -W interactive 'BEGIN{exit 0}' </dev/null 2>&1)" && [[ -z "$_rl_probe_err" ]]; then
  AFKRUNLOG_AWK_W="-W interactive"
fi
AFKRUNLOG_WORK=""
AFKRUNLOG_ERRCAP=""
AFKRUNLOG_AWK=""
AFKRUNLOG_TITLEMAP=""

afkrunlog_header() {
  local rule
  rule="$(printf '━%.0s' {1..55})"
  {
    printf '%s\n' "$rule"
    printf '%s\n' "▶ AFK RUN — image $2"
    printf '%s\n' "  started $(date '+%Y-%m-%dT%H:%M:%S%z') · human log: tail -F $1 (this file)"
    printf '%s\n' "  queue: open ready-for-agent-labeled issues, picked by the agent in-image — iteration + issue banners land here live as the run works (#186), close banners + summary at run end (#181)"
    printf '%s\n' "  per-run raw log: .sandcastle/logs/<agent-branch>.log (branch-stable name, appended across runs) — exact path printed below when the run starts"
    printf '%s\n' "$rule"
    printf '%s\n' ""
  } > "$1"
}

afkrunlog_mark_stage() {
  if command -v node >/dev/null 2>&1 && [[ -f bin/lib/afkmark.mjs ]]; then
    node bin/lib/afkmark.mjs || true
  else
    cat
  fi
}

afkrunlog_echo_since() {
  local now out
  now="$(wc -c <"$1" 2>/dev/null)" || now=0
  if (( now > $2 )); then
    out="$(tail -c +"$(( $2 + 1 ))" -- "$1" 2>/dev/null | awk $AFKRUNLOG_AWK_W -v mode=console -f "$AFKRUNLOG_AWK" 2>/dev/null)" || out=""
    if [[ -n "$out" ]]; then printf '%s\n' "$out"; else tail -c +"$(( $2 + 1 ))" -- "$1" 2>/dev/null || true; fi
  fi
}

afkrunlog_cleanup() {
  [[ -n "$AFKRUNLOG_WORK" ]] || return 0
  rm -rf "$AFKRUNLOG_WORK"
  AFKRUNLOG_WORK=""
  AFKRUNLOG_ERRCAP=""
}

afk_run_logged() {
  local logfile="$1" awkawk="$2" titlemap="$3"
  shift 3
  AFKRUNLOG_AWK="$awkawk"
  AFKRUNLOG_TITLEMAP="$titlemap"
  AFKRUNLOG_WORK="$(mktemp -d "${TMPDIR:-/tmp}/afkrunlog.XXXXXX")" || return 125
  AFKRUNLOG_ERRCAP="$AFKRUNLOG_WORK/capture"
  local donef="$AFKRUNLOG_WORK/stderr-drained"
  local outdone="$AFKRUNLOG_WORK/stdout-drained"
  local tailpid="$AFKRUNLOG_WORK/runlog-tail.pid"
  local drained="$AFKRUNLOG_WORK/runlog-tail.drained"
  local presz="$AFKRUNLOG_WORK/prespawn-log-sizes.tsv"
  : > "$presz"
  local lg lgsz _i watch_pid rc
  for lg in .sandcastle/logs/*.log; do
    [[ -f $lg ]] || continue
    lgsz="$(wc -c <"$lg" 2>/dev/null)" || lgsz=0
    printf '%s\t%s\n' "$lg" "$lgsz" >> "$presz"
  done
  (
    trap 'exit 0' TERM
    _rl=""
    _p=0
    while [[ "$_p" -lt "$AFKRUNLOG_POLLS" ]]; do
      _rl="$(awk '/^  tail -f [^ \t]/{sub(/^  tail -f /,""); print; exit}' "$AFKRUNLOG_ERRCAP" 2>/dev/null || true)"
      if [[ -n $_rl ]]; then break; fi
      _p=$((_p + 1))
      sleep "$AFKRUNLOG_POLL"
    done
    if [[ -n $_rl ]]; then
      _pre="$(awk -F'\t' -v f="$_rl" '$1 == f { print $2; exit }' "$presz" 2>/dev/null)" || _pre=0
      [[ -n "$_pre" ]] || _pre=0
      sh -c 'echo $$ >"$1"; exec tail -c +"$3" -F -- "$2"' sh "$tailpid" "$_rl" "$((_pre + 1))" 2>/dev/null \
        | afkrunlog_mark_stage \
        | awk $AFKRUNLOG_AWK_W -v mode=select -v titlemap="$titlemap" -f "$awkawk" \
        | tee -a "$logfile" \
        | { awk $AFKRUNLOG_AWK_W -v mode=console -f "$awkawk"; touch "$drained"; }
    fi
  ) 2>>"$logfile" &
  watch_pid=$!
  rc=0
  "$@" > >(tee -a "$AFKRUNLOG_ERRCAP" | awk $AFKRUNLOG_AWK_W -v titlemap="$titlemap" -f "$awkawk" | tee -a "$logfile" | awk $AFKRUNLOG_AWK_W -v mode=console -f "$awkawk"; touch "$outdone") 2> >(tee -a "$AFKRUNLOG_ERRCAP" | awk $AFKRUNLOG_AWK_W -v titlemap="$titlemap" -f "$awkawk" | tee -a "$logfile" | awk $AFKRUNLOG_AWK_W -v mode=console -f "$awkawk" >&2; touch "$donef") || rc=$?
  for (( _i=0; _i<AFKRUNLOG_DRAIN_TRIES; _i++ )); do [[ -e "$donef" && -e "$outdone" ]] && break; sleep "$AFKRUNLOG_DRAIN_TICK"; done
  if [[ -e "$tailpid" ]]; then
    kill "$(cat "$tailpid" 2>/dev/null)" 2>/dev/null || true
    for (( _i=0; _i<AFKRUNLOG_DRAIN_TRIES; _i++ )); do [[ -e "$drained" ]] && break; sleep "$AFKRUNLOG_DRAIN_TICK"; done
  fi
  if kill -0 "$watch_pid" 2>/dev/null; then
    kill "$watch_pid" 2>/dev/null || true
  fi
  [[ -e "$tailpid" ]] && kill "$(cat "$tailpid" 2>/dev/null)" 2>/dev/null || true
  ( wait "$watch_pid" 2>/dev/null ) || true
  return "$rc"
}
