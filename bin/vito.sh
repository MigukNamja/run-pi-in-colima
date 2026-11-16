#!/usr/bin/env bash
set -euo pipefail

usage() {
  cat <<'EOF'
usage: bin/vito.sh [--api-port <n>] [--web-port <n>] [--cockpit] [--logs <dir>]
                   [--spawn <task>] [-- <vite args>] [--help]

No arguments starts the Vito steward and the cockpit: the steward (one loopback
service answering /api/vito and /api/v1, running one orchestrator task at a
time, VITO_STEWARD_PORT default 4400) plus vite serving the cockpit at
http://127.0.0.1:5173/ (VITO_WEB_PORT). The steward is the API behind the
cockpit; there is no second surface. Start a run from the cockpit and watch it
live. Ctrl-C stops both servers and any child they started.

  --api-port <n>    the steward's port   (default $VITO_STEWARD_PORT or 4400)
  --web-port <n>    the cockpit's vite port  (default $VITO_WEB_PORT or 5173)
  --cockpit         accepted no-op alias for the default (the old flag; the
                    cockpit is the only surface now)
  --logs <dir>      log directory      (default .scratch/vito-logs)
  --spawn <task>    once the servers are up, run one orchestrator task in the
                    foreground: node vito/orchestrator/spawn-one.mjs "<task>"
  -h, --help        this text

Env: VITO_STEWARD_PORT, VITO_WEB_PORT, NO_COLOR

Exit codes: 0 clean stop, 2 bad usage, 3 preflight refusal.
EOF
}

vito_dir="${BASH_SOURCE[0]%/*}"
if [ "$vito_dir" = "${BASH_SOURCE[0]}" ]; then vito_dir=.; fi
here="$(cd "$vito_dir" && pwd)"
root="$(cd "$here/.." && pwd)"
front="$root/vito/front-end"
spawn_one="$root/vito/orchestrator/spawn-one.mjs"
steward_entry="$root/vito/back-end/src/server.mjs"

steward_port="${VITO_STEWARD_PORT:-4400}"
web_port="${VITO_WEB_PORT:-5173}"
logs="$root/.scratch/vito-logs"
spawn_task=""
vite_args=()

vito_lib="$here/lib/vitolib"
source "$vito_lib/fail.sh"
source "$vito_lib/net.sh"
source "$vito_lib/proc.sh"
source "$vito_lib/servers.sh"
source "$vito_lib/ui.sh"

while [ $# -gt 0 ]; do
  case "$1" in
    -h|--help) usage; exit 0 ;;
    --cockpit) shift ;;
    --api-port) [ $# -ge 2 ] || vito_die "--api-port needs a value" 2; steward_port="$2"; shift 2 ;;
    --web-port) [ $# -ge 2 ] || vito_die "--web-port needs a value" 2; web_port="$2"; shift 2 ;;
    --logs) [ $# -ge 2 ] || vito_die "--logs needs a value" 2; logs="$2"; shift 2 ;;
    --spawn) [ $# -ge 2 ] || vito_die "--spawn needs a task" 2; spawn_task="$2"; shift 2 ;;
    --) shift; vite_args=("$@"); break ;;
    *) vito_die "unknown argument '$1' (try --help)" 2 ;;
  esac
done

case "$steward_port$web_port" in
  *[!0-9]*) vito_die "ports must be numbers (api=$steward_port web=$web_port)" 2 ;;
esac
[ "$steward_port" != "$web_port" ] || vito_die "api and web ports must differ (both $steward_port)" 2

command -v node >/dev/null 2>&1 || vito_die "node is not on PATH"
command -v curl >/dev/null 2>&1 || vito_die "curl is not on PATH"
if [ -n "$spawn_task" ] && [ ! -f "$spawn_one" ]; then
  vito_die "missing $spawn_one"
fi

start_vito
banner_vito
run_spawn
supervise
