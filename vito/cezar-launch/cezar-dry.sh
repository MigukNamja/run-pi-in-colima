DRY_FAILS=0

dry_ok() { echo "ok   $1"; }
dry_fail() { echo "FAIL $1"; DRY_FAILS=$((DRY_FAILS + 1)); }
dry_info() { echo "info $1"; }

nearest_dir_writable() {
  local d="$1"
  while [ ! -d "$d" ] && [ "$d" != "/" ]; do d="$(dirname "$d")"; done
  [ -w "$d" ]
}

dry_common() {
  if [ -f "$LAUNCH" ]; then dry_ok "launcher present: $LAUNCH"; else dry_fail "launcher missing: $LAUNCH"; fi
  if command -v node >/dev/null 2>&1; then dry_ok "node on PATH"; else dry_fail "node not on PATH"; fi
  if nearest_dir_writable "$STATE_DIR"; then dry_ok "state dir writable: $STATE_DIR"; else dry_fail "state dir not writable: $STATE_DIR"; fi
  if is_running; then
    dry_info "pidfile: running pid $(read_pid)"
  elif [ -f "$PIDFILE" ]; then
    dry_info "pidfile: stale ($PIDFILE)"
  else
    dry_info "pidfile: absent"
  fi
}

dry_docker() {
  if ! command -v docker >/dev/null 2>&1; then dry_fail "docker CLI not on PATH"; return 1; fi
  if docker info >/dev/null 2>&1; then dry_ok "docker reachable"; else dry_fail "docker daemon not reachable"; return 1; fi
}

dry_start() {
  if is_running; then
    dry_info "would not start: already running (pid $(read_pid))"
    return
  fi
  local refusal
  if dry_docker; then
    dry_sweep
    if refusal="$(preflight_failure)"; then dry_ok "preflight: keyring, fork tree, port, lease"; else dry_fail "preflight: $refusal"; fi
  fi
  if [ -n "${VITO_GRANTS:-}" ]; then dry_info "grants from VITO_GRANTS: $VITO_GRANTS"; else dry_info "grants default: $(default_grants)"; fi
  if web_enabled; then dry_info "web search on (--web; CEZAR_WEB=0 turns it off)"; else dry_info "web search off (CEZAR_WEB=0)"; fi
  if tailnet_enabled; then dry_info "tailnet on: hosted mode (CEZ_HOSTED=1, CEZ_REMOTE=1, CEZ_TERMINAL=1); needs a Serve rule: tailscale serve --bg --https=8443 $PORT"; else dry_info "tailnet off (loopback only)"; fi
  dry_info "would run: bash $LAUNCH start . (detached, log $LOGFILE)"
}

dry_sweep() {
  local plan
  plan="$(sweep_plan)"
  if [ -n "$plan" ]; then printf '%s\n' "$plan" | sed 's/^/info /'; else dry_info "sweep: nothing to remove"; fi
}

dry_stop() {
  if is_running; then
    dry_info "would SIGTERM pid $(read_pid) and wait up to ${STOP_WAIT}s"
  else
    dry_info "would do nothing: not running"
  fi
  dry_sweep
}

dry_attach() {
  if ! is_running; then dry_fail "cezar not running: attach would exit 3"; return; fi
  dry_docker
  if command -v docker >/dev/null 2>&1; then
    local c
    c="$(cockpit_containers | head -n 1)"
    if [ -n "$c" ]; then dry_ok "cockpit container: $c"; else dry_fail "no cockpit container yet"; fi
  fi
}

cmd_dry_run() {
  echo "dry run: $1 (nothing is started, signalled or removed)"
  dry_common
  case "$1" in
    start) dry_start ;;
    stop) dry_stop ;;
    restart) dry_stop; dry_docker; dry_info "would then start (grants and launcher as for start)" ;;
    status) dry_info "would report launcher, container, port, lease, stray; exit 0 running, 3 stopped, 1 inconsistent" ;;
    attach) dry_attach ;;
  esac
  echo "not checked: image, keychain and secrets"
  if [ "$DRY_FAILS" -gt 0 ]; then
    echo "dry run: $DRY_FAILS check(s) failed"
    return 4
  fi
  echo "dry run: checks passed (a live start is not proven)"
}
