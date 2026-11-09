#!/usr/bin/env bash
set -euo pipefail

usage() {
  cat <<'EOF'
usage: bin/vito.sh [--cockpit [--api-port <n>] [--web-port <n>] [--static <dir>] [-- <vite args>]]
                   [--logs <dir>] [--spawn <task>] [--help]

No arguments starts the Vito steward: one loopback service that serves the
prototype page at http://127.0.0.1:$VITO_STEWARD_PORT/ (default 4400), answers
/api/vito, and runs one orchestrator task at a time. The page can start, watch
and cancel a run with no terminal. Ctrl-C stops the steward and its child.

  --cockpit         start the steward and vite: the cezar cockpit with /api
                    proxied to the same steward — live health + config, the
                    allowlisted captured fixtures, real run starts to come (#6)
  --api-port <n>    cockpit /api port  (default $VITO_STEWARD_PORT or 4400;
                    implies --cockpit; in --static mode the stub's port,
                    default $VITO_API_PORT or 4399)
  --web-port <n>    cockpit vite port  (default $VITO_WEB_PORT or 5173; implies --cockpit)
  --static <dir>    preview a built SPA from <dir> over the captured fixture
                    corpus: the stub answers /api, vite proxies to it
  --logs <dir>      log directory      (default .scratch/vito-logs)
  --spawn <task>    once the servers are up, run one orchestrator task in the
                    foreground: node vito/orchestrator/spawn-one.mjs "<task>"
  -h, --help        this text

Env: VITO_STEWARD_PORT, VITO_API_PORT, VITO_WEB_PORT, VITO_STUB_HOST, NO_COLOR

Exit codes: 0 clean stop, 2 bad usage, 3 preflight refusal.
EOF
}

here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
root="$(cd "$here/.." && pwd)"
front="$root/vito/front-end"
spawn_one="$root/vito/orchestrator/spawn-one.mjs"
steward_entry="$root/vito/back-end/src/server.mjs"
prototype="$root/vito/prototype"

mode="steward"
steward_port="${VITO_STEWARD_PORT:-4400}"
api_port=""
web_port="${VITO_WEB_PORT:-5173}"
logs="$root/.scratch/vito-logs"
static_dir=""
spawn_task=""
vite_args=()

die() { printf 'vito: %s\n' "$1" >&2; exit "${2:-3}"; }

while [ $# -gt 0 ]; do
  case "$1" in
    -h|--help) usage; exit 0 ;;
    --cockpit) mode="cockpit"; shift ;;
    --api-port) [ $# -ge 2 ] || die "--api-port needs a value" 2; api_port="$2"; mode="cockpit"; shift 2 ;;
    --web-port) [ $# -ge 2 ] || die "--web-port needs a value" 2; web_port="$2"; mode="cockpit"; shift 2 ;;
    --static) [ $# -ge 2 ] || die "--static needs a value" 2; static_dir="$2"; mode="static"; shift 2 ;;
    --logs) [ $# -ge 2 ] || die "--logs needs a value" 2; logs="$2"; shift 2 ;;
    --spawn) [ $# -ge 2 ] || die "--spawn needs a task" 2; spawn_task="$2"; shift 2 ;;
    --) shift; vite_args=("$@"); mode="cockpit"; break ;;
    *) die "unknown argument '$1' (try --help)" 2 ;;
  esac
done

case "$mode" in
  cockpit) api_port="${api_port:-${VITO_STEWARD_PORT:-4400}}" ;;
  static)  api_port="${api_port:-${VITO_API_PORT:-4399}}"  ;;
esac

case "$steward_port" in
  *[!0-9]*) die "the steward port must be a number (got '$steward_port')" 2 ;;
esac
if [ "$mode" != "steward" ]; then
  case "$api_port$web_port" in
    *[!0-9]*) die "ports must be numbers (api=$api_port web=$web_port)" 2 ;;
  esac
  [ "$api_port" != "$web_port" ] || die "api and web ports must differ (both $api_port)" 2
fi

command -v node >/dev/null 2>&1 || die "node is not on PATH"
command -v curl >/dev/null 2>&1 || die "curl is not on PATH"
if [ -n "$spawn_task" ] && [ ! -f "$spawn_one" ]; then
  die "missing $spawn_one"
fi

port_busy() {
  (exec 3<>"/dev/tcp/127.0.0.1/$1") >/dev/null 2>&1
}

free_port() {
  local port="$1" name="$2" hint="$3"
  port_busy "$port" || return 0
  die "port $port ($name) is already in use — free it, or $hint"
}

pids=()
cleanup_done=0

stop_pid() {
  local pid="$1" i
  kill -0 "$pid" 2>/dev/null || return 0
  kill -TERM "$pid" 2>/dev/null || true
  for i in 1 2 3 4 5 6 7 8 9 10 11 12 13 14 15 16 17 18 19 20; do
    kill -0 "$pid" 2>/dev/null || return 0
    sleep 0.1
  done
  kill -KILL "$pid" 2>/dev/null || true
}

cleanup() {
  [ "$cleanup_done" -eq 0 ] || return 0
  cleanup_done=1
  trap - EXIT INT TERM HUP
  local pid
  for pid in ${pids[@]+"${pids[@]}"}; do stop_pid "$pid"; done
  wait 2>/dev/null || true
}

trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
trap 'exit 129' HUP

tail_log() {
  printf '\n--- last 20 lines of %s ---\n' "$1" >&2
  tail -n 20 "$1" >&2 || true
}

wait_for() {
  local url="$1" name="$2" pid="$3" log="$4" i
  for i in $(seq 1 120); do
    if curl -fsS -o /dev/null --max-time 1 "$url" 2>/dev/null; then
      return 0
    fi
    if ! kill -0 "$pid" 2>/dev/null; then
      tail_log "$log"
      die "$name exited before answering $url"
    fi
    sleep 0.25
  done
  tail_log "$log"
  die "$name did not answer $url within 30s"
}

wait_for_port() {
  local port="$1" name="$2" pid="$3" log="$4" i
  for i in $(seq 1 120); do
    if port_busy "$port"; then return 0; fi
    if ! kill -0 "$pid" 2>/dev/null; then
      tail_log "$log"
      die "$name exited before listening on $port"
    fi
    sleep 0.25
  done
  tail_log "$log"
  die "$name did not listen on $port within 30s"
}

prepare_logs() {
  mkdir -p "$logs"
  abs_logs="$(cd "$logs" && pwd)"
}

start_steward() {
  [ -f "$steward_entry" ] || die "missing $steward_entry"
  [ -d "$prototype" ] || die "missing $prototype (the page the steward serves)"
  free_port "$steward_port" steward "set VITO_STEWARD_PORT=<n>"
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

banner_steward() {
  cat <<EOF

Vito is up (steward, one run at a time).
  page      http://127.0.0.1:$steward_port/
  api       http://127.0.0.1:$steward_port/api/vito/health
  steward   $steward_log
  runs      $root/vito/orchestrator/.runs

Start a run from the page, or in this terminal:

  node vito/orchestrator/spawn-one.mjs "do the thing"

Ctrl-C stops the steward and the child it started.
EOF
}

preflight_cockpit() {
  [ -x "$front/node_modules/.bin/vite" ] || die "front-end deps are not installed — run: (cd vito/front-end && npm ci)"
  [ -d "$front/server/fixtures" ] || die "missing $front/server/fixtures (the cockpit's fixture corpus)"
  if [ "$mode" = "static" ]; then
    [ -f "$front/server/stub.mjs" ] || die "missing $front/server/stub.mjs"
  fi
  local probe_out=""
  if ! probe_out="$(cd "$front" && node_modules/.bin/vite --version 2>&1)"; then
    printf 'vito: the installed front-end deps cannot start vite:\n%s\n' "$(printf '%s\n' "$probe_out" | tail -n 6)" >&2
    die "repair with: (cd vito/front-end && npm ci) — node_modules must carry this machine's platform bindings"
  fi
  if [ -n "$static_dir" ] && [ ! -d "$static_dir" ]; then
    die "--static $static_dir is not a directory"
  fi
}

start_stub() {
  local stub_env=("VITO_API_PORT=$api_port")
  if [ -n "$static_dir" ]; then
    stub_env+=("VITO_STUB_STATIC=$(cd "$static_dir" && pwd)")
  fi
  stub_log="$abs_logs/stub.log"
  : >"$stub_log"
  env "${stub_env[@]}" node "$front/server/stub.mjs" >"$stub_log" 2>&1 &
  stub_pid=$!
  pids+=("$stub_pid")
  wait_for "http://127.0.0.1:$api_port/api/v1/health" "the api stub" "$stub_pid" "$stub_log"
}

start_web() {
  web_log="$abs_logs/web.log"
  : >"$web_log"
  (
    cd "$front"
    exec env VITO_STEWARD_PORT="$api_port" node_modules/.bin/vite --port "$web_port" --strictPort --host 127.0.0.1 ${vite_args[@]+"${vite_args[@]}"}
  ) >"$web_log" 2>&1 &
  web_pid=$!
  pids+=("$web_pid")
  wait_for_port "$web_port" "the web server" "$web_pid" "$web_log"
}

start_cockpit() {
  preflight_cockpit
  free_port "$api_port" api "pass --api-port <n>"
  free_port "$web_port" web "pass --web-port <n>"
  prepare_logs
  steward_port="$api_port"
  steward_unmatched_log="$abs_logs/cockpit-unmatched.log"
  start_steward
  start_web
}

start_static() {
  preflight_cockpit
  free_port "$api_port" api "pass --api-port <n>"
  free_port "$web_port" web "pass --web-port <n>"
  prepare_logs
  start_stub
  start_web
}

banner_cockpit() {
  cat <<EOF

Vito is up (cockpit: the steward answers /api).
  page       http://127.0.0.1:$web_port/
  api        http://127.0.0.1:$api_port/api/v1/health   (the steward: live health + config, allowlisted fixtures)
  steward    $steward_log
  web log    $web_log
  unmatched  $steward_unmatched_log   (a route the cockpit table lacks lands here)

Captured-corpus preview over the fixture stub instead:

  bin/vito.sh --static <built-spa-dir>

Ctrl-C stops both servers.
EOF
}

banner_static() {
  cat <<EOF

Vito is up (captured-corpus preview: the fixture stub answers /api).
  page       http://127.0.0.1:$web_port/
  api        http://127.0.0.1:$api_port/api/v1/health   (fixture stub, /api proxied by vite)
  stub log   $stub_log
  web log    $web_log
  unmatched  $front/server/unmatched.log   (a route the fixtures lack lands here)

Ctrl-C stops both servers.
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
  elif [ "$mode" = "static" ]; then
    printf '%s' "$stub_log"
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
        die "a server exited unexpectedly; stopping the rest"
      fi
    done
    sleep 1
  done
}

if [ "$mode" = "steward" ]; then
  start_steward
  banner_steward
elif [ "$mode" = "static" ]; then
  start_static
  banner_static
else
  start_cockpit
  banner_cockpit
fi

run_spawn
supervise
