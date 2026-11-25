port_busy() {
  (exec 3<>"/dev/tcp/127.0.0.1/$1") >/dev/null 2>&1
}

free_port() {
  local port="$1" name="$2" hint="$3"
  port_busy "$port" || return 0
  vito_die "port $port ($name) is already in use — free it, or $hint"
}

tail_log() {
  printf '\n--- last 20 lines of %s ---\n' "$1" >&2
  tail -n 20 "$1" >&2 || true
}

wait_for() {
  local url="$1" name="$2" pid="$3" log="$4" i code
  for i in $(seq 1 120); do
    code="$(curl -s -o /dev/null -w '%{http_code}' --max-time 1 "$url" 2>/dev/null || true)"
    case "$code" in 000|"") ;; *) return 0 ;; esac
    if ! kill -0 "$pid" 2>/dev/null; then
      tail_log "$log"
      vito_die "$name exited before answering $url"
    fi
    sleep 0.25
  done
  tail_log "$log"
  vito_die "$name did not answer $url within 30s"
}

wait_for_port() {
  local port="$1" name="$2" pid="$3" log="$4" i
  for i in $(seq 1 120); do
    if port_busy "$port"; then return 0; fi
    if ! kill -0 "$pid" 2>/dev/null; then
      tail_log "$log"
      vito_die "$name exited before listening on $port"
    fi
    sleep 0.25
  done
  tail_log "$log"
  vito_die "$name did not listen on $port within 30s"
}
