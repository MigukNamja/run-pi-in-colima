afk_post_run() {
  local log="$1" capture="$2" rc="$3"
  if [[ "$rc" -eq 130 || "$rc" -eq 143 ]]; then
    afkrunlog_cleanup
    return 0
  fi
  local sync_branch mid rsz
  if sync_branch="$(afksync_scan "$capture")"; then
    if git rev-parse -q --verify MERGE_HEAD >/dev/null 2>&1; then mid=1; else mid=0; fi
    rsz="$(wc -c <"$log" 2>/dev/null | tr -d '[:space:]')"
    rsz="${rsz:-0}"
    afkreport_sync_failed "$sync_branch" "$AFKREPORT_HOSTBRANCH" "$log"
    afkrunlog_echo_since "$log" "$rsz"
    afksync_guide "$sync_branch" "$mid" "$log"
    warn "captured run output kept at $capture — paste it on the issue if you report the failure."
    return 0
  fi
  rsz="$(wc -c <"$log" 2>/dev/null | tr -d '[:space:]')"
  rsz="${rsz:-0}"
  afkreport_emit "$AFKREPORT_BASE" "$AFKREPORT_HOSTBRANCH" "$log"
  afkrunlog_echo_since "$log" "$rsz"
  if [[ "$rc" -eq 0 ]]; then
    afklogrotate_run "$log"
  fi
  afkrunlog_cleanup
  if [[ "$rc" -ne 0 ]]; then
    info "AFK run finished — exit $rc (details: $log)"
  fi
  return 0
}