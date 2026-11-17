prepare_logs() {
  mkdir -p "$logs"
  abs_logs="$(cd "$logs" && pwd)"
}

start_steward() {
  [ -f "$steward_entry" ] || vito_die "missing $steward_entry"
  free_port "$steward_port" api "pass --api-port <n>"
  prepare_logs
  steward_log="$abs_logs/steward.log"
  : >"$steward_log"
  local steward_env=("VITO_STEWARD_PORT=$steward_port")
  if [ -n "${steward_unmatched_log:-}" ]; then
    steward_env+=("VITO_STEWARD_UNMATCHED_LOG=$steward_unmatched_log")
  fi
  env "${steward_env[@]}" node "$steward_entry" >"$steward_log" 2>&1 &
  steward_pid=$!
  pids+=("$steward_pid")
  wait_for "http://127.0.0.1:$steward_port/api/vito/health" "the vito steward" "$steward_pid" "$steward_log"
}

preflight_cockpit() {
  [ -x "$front/node_modules/.bin/vite" ] || vito_die "front-end deps are not installed — run: bash bin/lib/safeinstall.sh host --prefix vito/front-end ci"
  [ -d "$front/server/fixtures" ] || vito_die "missing $front/server/fixtures (the steward's fixture allowlist)"
  local probe_out=""
  if ! probe_out="$(cd "$front" && node_modules/.bin/vite --version 2>&1)"; then
    printf 'vito: the installed front-end deps cannot start vite:\n%s\n' "$(printf '%s\n' "$probe_out" | tail -n 6)" >&2
    vito_die "repair with: bash bin/lib/safeinstall.sh host --prefix vito/front-end ci — node_modules must carry this machine's platform bindings"
  fi
}

start_web() {
  web_log="$abs_logs/web.log"
  : >"$web_log"
  (
    cd "$front"
    exec env VITO_STEWARD_PORT="$steward_port" node_modules/.bin/vite --port "$web_port" --strictPort --host 127.0.0.1 ${vite_args[@]+"${vite_args[@]}"}
  ) >"$web_log" 2>&1 &
  web_pid=$!
  pids+=("$web_pid")
  wait_for_port "$web_port" "the web server" "$web_pid" "$web_log"
}

start_vito() {
  preflight_cockpit
  free_port "$web_port" web "pass --web-port <n>"
  prepare_logs
  steward_unmatched_log="$abs_logs/cockpit-unmatched.log"
  start_steward
  start_web
}
