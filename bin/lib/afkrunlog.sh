afkrunlog_pick_locale() {
  local _rl_cand
  for _rl_cand in en_US.UTF-8 UTF-8; do
    if [ -z "$(LC_ALL="$_rl_cand" bash -c ':' 2>&1)" ]; then
      printf '%s\n' "$_rl_cand"
      return 0
    fi
  done
  return 1
}
if [ "$(uname -s)" = "Darwin" ]; then
  if _rl_loc="$(afkrunlog_pick_locale)"; then
    LC_ALL="$_rl_loc"
    export LC_ALL
  fi
  unset _rl_loc
fi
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
    if ! node bin/lib/afkmark.mjs; then
      printf 'afkrunlog: the stage marker (bin/lib/afkmark.mjs) failed — the run continues without it\n' >&2
    fi
  else
    cat
  fi
}

afkrunlog_echo_since() {
  local now out
  now="$(wc -c <"$1" 2>/dev/null)" || now=0
  if (( now > $2 )); then
    out="$(tail -c +"$(( $2 + 1 ))" -- "$1" 2>/dev/null | awk $AFKRUNLOG_AWK_W -v mode=console -f "$AFKRUNLOG_AWK" 2>/dev/null)" || out=""
    if [[ -n "$out" ]]; then
      printf '%s\n' "$out"
    else
      local tailrc=0
      tail -c +"$(( $2 + 1 ))" -- "$1" 2>/dev/null || tailrc=$?
      [[ $tailrc -eq 0 ]] || printf 'afkrunlog: the raw tail of %s could not be read (rc %s)\n' "$1" "$tailrc" >&2
    fi
  fi
}

afkrunlog_cleanup() {
  [[ -n "$AFKRUNLOG_WORK" ]] || return 0
  rm -rf "$AFKRUNLOG_WORK"
  AFKRUNLOG_WORK=""
  AFKRUNLOG_ERRCAP=""
}

afkrunlog_errcap() {
  printf '%s\n' "$AFKRUNLOG_ERRCAP"
}

afkrunlog_presz_snapshot() {
  local presz="$1" lg lgsz
  : > "$presz"
  for lg in .sandcastle/logs/*.log; do
    [[ -f $lg ]] || continue
    lgsz="$(wc -c <"$lg" 2>/dev/null)" || lgsz=0
    printf '%s\t%s\n' "$lg" "$lgsz" >> "$presz"
  done
}

afkrunlog_nap_slice() {
  awk -v p="$1" -v t="$2" 'BEGIN { n = 1; if (t + 0 > 0 && p + 0 > t + 0) { n = int(p / t + 0.000001); if (n > 10) n = 10 } d = p / n; if (d < 0.001) d = 0.001; printf "%d %.6f", n, d }'
}

afkrunlog_follower_script() {
  cat <<'AFKRUNLOG_FOLLOWER_EOF'
        pidf=$1
        rlog=$2
        off=$3
        stopf=$4
        naps=$5
        naplen=$6
        winf=$7
        echo $$ >"$pidf"
        tpid=""
        killwin() {
          if [ -n "$tpid" ]; then
            kill "$tpid" 2>/dev/null
            tpid=""
          fi
        }
        trap "killwin; exit 0" TERM
        readwin() {
          if ! sz=$(wc -c <"$rlog" 2>/dev/null); then
            return 1
          fi
          set -- $sz
          sz=${1-}
          case $sz in
            ""|*[!0-9]*) sz=$((off - 1)) ;;
          esac
          if [ "$sz" -lt $((off - 1)) ]; then
            printf "%s\n" "afkrunlog: run log $rlog shrank below the follower offset ($sz < $((off - 1))) — append-mode violated; resetting the follower to the new EOF" >&2
            off=$((sz + 1))
          fi
          if [ "$sz" -gt $((off - 1)) ]; then
            : > "$winf"
            tail -c +"$off" -- "$rlog" 2>/dev/null > "$winf" &
            tpid=$!
            wait "$tpid"
            tpid=""
            if sz2=$(wc -c <"$rlog" 2>/dev/null) && [ "$sz2" -lt "$sz" ]; then
              printf "%s\n" "afkrunlog: run log $rlog shrank during the follower read ($sz2 < $sz) — append-mode violated; resetting the follower to the new EOF" >&2
            fi
            head -c $((sz - off + 1)) "$winf"
            off=$((sz + 1))
            return 0
          fi
          return 1
        }
        while :; do
          [ -e "$stopf" ] && break
          readwin
          i=0
          stop=0
          while [ "$i" -lt "$naps" ]; do
            if [ -e "$stopf" ]; then stop=1; break; fi
            sleep "$naplen"
            i=$((i + 1))
          done
          [ "$stop" -eq 1 ] && break
        done
        k=0
        while [ "$k" -lt 3 ]; do
          readwin || break
          k=$((k + 1))
        done
        killwin
        exit 0
AFKRUNLOG_FOLLOWER_EOF
}

afkrunlog_follower_pipeline() {
  local drained="$1" awkawk="$2" titlemap="$3"
  afkrunlog_mark_stage \
    | awk $AFKRUNLOG_AWK_W -v mode=select -v titlemap="$titlemap" -f "$awkawk" \
    | tee /dev/fd/6 \
    | { awk $AFKRUNLOG_AWK_W -v mode=console -f "$awkawk"; touch "$drained"; }
}

afkrunlog_runlog_path() {
  awk '/^  tail -f [^ \t]/{sub(/^  tail -f /,""); print; exit}' "$AFKRUNLOG_ERRCAP" 2>/dev/null
}

afkrunlog_plant_stop() {
  if ! touch "$stopf"; then
    printf 'afkrunlog: the stop marker %s could not be created — the run tail may outlive the run\n' "$stopf" >&2
  fi
}

afkrunlog_follower_launch() {
  trap 'exit 0' TERM
  local stopf="$1" presz="$2" tailpid="$3" drained="$4" awkawk="$5" titlemap="$6" _naps="$7" _rl _p _pre rlrc=0
  _rl=""
  _p=0
  while [[ "$_p" -lt "$AFKRUNLOG_POLLS" ]]; do
    rlrc=0
    _rl="$(afkrunlog_runlog_path)" || rlrc=$?
    if [[ $rlrc -ne 0 ]]; then _rl=""; fi
    if [[ -n $_rl ]]; then break; fi
    if [[ -e "$stopf" ]]; then break; fi
    _p=$((_p + 1))
    sleep "$AFKRUNLOG_POLL"
  done
  if [[ -n $_rl ]]; then
    _pre="$(awk -F'\t' -v f="$_rl" '$1 == f { print $2; exit }' "$presz" 2>/dev/null)" || _pre=0
    [[ -n "$_pre" ]] || _pre=0
    sh -c "$(afkrunlog_follower_script)" sh "$tailpid" "$_rl" "$((_pre + 1))" "$stopf" "${_naps% *}" "${_naps#* }" "$AFKRUNLOG_WORK/runlog-window" \
      | afkrunlog_follower_pipeline "$drained" "$awkawk" "$titlemap"
  fi
}

afkrunlog_chain() {
  tee -a "$AFKRUNLOG_ERRCAP" | awk $AFKRUNLOG_AWK_W -v titlemap="$titlemap" -f "$awkawk" | tee /dev/fd/6 | awk $AFKRUNLOG_AWK_W -v mode=console -f "$awkawk"
}

afkrunlog_exec() {
  local opid epid rc=0
  exec 7> >(afkrunlog_chain; touch "$outdone")
  opid=$!
  exec 8> >(afkrunlog_chain >&2; touch "$donef")
  epid=$!
  "$@" >&7 2>&8 6>&- 7>&- 8>&- || rc=$?
  exec 7>&- 8>&-
  local chainrc=0
  wait "$opid" "$epid" 2>/dev/null || chainrc=$?
  [[ $chainrc -eq 0 ]] || printf 'afkrunlog: a log chain stage exited %s — a console copy may be incomplete\n' "$chainrc" >&2
  return "$rc"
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
  local stopf="$AFKRUNLOG_WORK/runlog-tail.stop"
  local drained="$AFKRUNLOG_WORK/runlog-tail.drained"
  local presz="$AFKRUNLOG_WORK/prespawn-log-sizes.tsv"
  local watch_pid rc _naps
  afkrunlog_presz_snapshot "$presz"
  _naps="$(afkrunlog_nap_slice "$AFKRUNLOG_POLL" "$AFKRUNLOG_DRAIN_TICK")" || _naps="1 0.100000"
  local logdone="$AFKRUNLOG_WORK/log-written"
  exec 6> >(tee -a "$logfile" >/dev/null; touch "$logdone")
  local sink_pid=$!
  afkrunlog_follower_launch "$stopf" "$presz" "$tailpid" "$drained" "$awkawk" "$titlemap" "$_naps" 2>>"$logfile" &
  watch_pid=$!
  rc=0
  afkrunlog_exec "$@" || rc=$?
  afkrunlog_stop_follower "$donef" "$outdone" "$drained" "$watch_pid" "$stopf" "$tailpid"
  exec 6>&-
  afkrunlog_drain_wait "$logdone"
  local sinkrc=0
  wait "$sink_pid" 2>/dev/null || sinkrc=$?
  [[ $sinkrc -eq 0 ]] || printf 'afkrunlog: the log sink exited %s — %s may be short\n' "$sinkrc" "$logfile" >&2
  return "$rc"
}

afkrunlog_drain_wait() {
  local _i
  for (( _i=0; _i<AFKRUNLOG_DRAIN_TRIES; _i++ )); do [[ -e "$1" ]] && break; sleep "$AFKRUNLOG_DRAIN_TICK"; done
}

afkrunlog_stop_tail() {
  local tailpid="$1" drained="$2" stopf="$3" _tp _crc=0
  afkrunlog_plant_stop
  if [[ -e "$tailpid" ]]; then afkrunlog_drain_wait "$drained"; fi
  _tp="$(cat "$tailpid" 2>/dev/null)" || _crc=$?
  [[ $_crc -eq 0 ]] || _tp=""
  if [[ -n "$_tp" ]] && kill -0 "$_tp" 2>/dev/null; then
    if ! kill "$_tp" 2>/dev/null; then
      printf 'afkrunlog: the follower tail %s did not take the stop signal\n' "$_tp" >&2
    fi
    afkrunlog_drain_wait "$drained"
  fi
}

afkrunlog_stop_watch() {
  local watchrc=0
  if kill -0 "$watch_pid" 2>/dev/null; then
    if ! kill "$watch_pid" 2>/dev/null; then
      printf 'afkrunlog: the log follower %s did not take the stop signal\n' "$watch_pid" >&2
    fi
  fi
  wait "$watch_pid" 2>/dev/null || watchrc=$?
  [[ $watchrc -eq 0 ]] || printf 'afkrunlog: the log follower %s exited %s\n' "$watch_pid" "$watchrc" >&2
}

afkrunlog_stop_follower() {
  local donef="$1" outdone="$2" drained="$3" watch_pid="$4" stopf="$5" tailpid="$6" _i
  for (( _i=0; _i<AFKRUNLOG_DRAIN_TRIES; _i++ )); do [[ -e "$donef" && -e "$outdone" ]] && break; sleep "$AFKRUNLOG_DRAIN_TICK"; done
  afkrunlog_plant_stop
  for (( _i=0; _i<AFKRUNLOG_POLLS; _i++ )); do
    if [[ -e "$drained" ]] || ! kill -0 "$watch_pid" 2>/dev/null; then break; fi
    sleep "$AFKRUNLOG_POLL"
  done
  afkrunlog_stop_tail "$tailpid" "$drained" "$stopf"
  afkrunlog_stop_watch
}
