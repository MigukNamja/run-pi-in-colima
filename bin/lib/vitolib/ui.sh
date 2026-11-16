banner_vito() {
  cat <<EOF

Vito is up (the steward answers /api; vite serves the cockpit).
  cockpit    http://127.0.0.1:$web_port/
  api        http://127.0.0.1:$steward_port/api/vito/health   (the steward's internal API; /api/v1 is the cockpit's adapter)
  steward    $steward_log
  web log    $web_log
  unmatched  $steward_unmatched_log   (a route the steward's tables lack lands here)
  runs       $root/vito/orchestrator/.runs

Start a run from the cockpit, or in this terminal:

  node vito/orchestrator/spawn-one.mjs "do the thing"

Ctrl-C stops both servers and the child they started.
EOF
}

run_spawn() {
  [ -n "$spawn_task" ] || return 0
  printf '\n--- orchestrator: spawn-one "%s" ---\n' "$spawn_task" >&2
  local rc=0
  node "$spawn_one" "$spawn_task" || rc=$?
  printf '\n--- spawn exited %s; servers still up ---\n' "$rc" >&2
}

log_of_pid() {
  if [ "$1" = "$web_pid" ]; then
    printf '%s' "$web_log"
  else
    printf '%s' "$steward_log"
  fi
}

supervise() {
  local pid
  while :; do
    for pid in ${pids[@]+"${pids[@]}"}; do
      if ! kill -0 "$pid" 2>/dev/null; then
        tail_log "$(log_of_pid "$pid")"
        vito_die "a server exited unexpectedly; stopping the rest"
      fi
    done
    sleep 1
  done
}
