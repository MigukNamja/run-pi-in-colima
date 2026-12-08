#!/usr/bin/env bash
set -u
. "$(dirname "${BASH_SOURCE[0]}")/runstate.sh"

candidates() {
  local dir
  dir="$(state_dir)" || exit 2
  python3 - "$dir" <<'PY'
import json, os, re, sys
d = sys.argv[1]
cap = int(os.environ.get("CEZAR_REQUEUE_ATTEMPTS", "3"))
limit = int(os.environ.get("CEZAR_REQUEUE_MAX", "2"))
try:
    runs = json.load(open(os.path.join(d, "runs.json")))
except (OSError, ValueError):
    sys.exit(2)
latest = {}
for r in sorted((r for r in runs if r.get("workflow") == "afk-ticket"), key=lambda r: r.get("createdAt", "")):
    m = re.search(r"/issues/(\d+)", r.get("task", "")) or re.match(r"(\d+):", r.get("title", ""))
    if m:
        latest[m.group(1)] = r
busy = {k for k, r in latest.items() if r.get("status") not in ("done", "cancelled", "failed", "error")}
def attempts(n):
    try:
        return sum(1 for _ in open(os.path.join(d, "requeue", n)))
    except OSError:
        return 0
out = []
for n, r in sorted(latest.items(), key=lambda kv: kv[1].get("createdAt", "")):
    taken = (r.get("graphState") or {}).get("taken") or []
    if n in busy or not taken or not taken[-1].endswith("->infraabandoned") or attempts(n) >= cap:
        continue
    out.append(n)
print("\n".join(out[:limit]))
PY
}

load_ok() {
  local max="${CEZAR_REQUEUE_MAX_LOAD:-0.6}" cpus load1
  cpus="$(nproc 2>/dev/null || echo 1)"
  load1="$(cut -d' ' -f1 "${CEZAR_LOADAVG_FILE:-/proc/loadavg}" 2>/dev/null || echo 0)"
  awk -v l="$load1" -v c="$cpus" -v m="$max" 'BEGIN { exit !(l / c < m) }'
}

relaunch() {
  local n="$1" dir repo info
  dir="$(state_dir)"
  repo="${CEZ_GITHUB_REPO:-}"
  info="$(gh issue view "$n" ${repo:+-R "$repo"} --json state,labels --jq '[.state, ([.labels[].name] | index("ready-for-agent") != null)] | @tsv')" \
    || { echo "requeue: #$n gh issue view failed, skipped"; return 1; }
  [ "$info" = "$(printf 'OPEN\ttrue')" ] || { echo "requeue: #$n is no longer an open ready-for-agent issue, skipped"; return 1; }
  mkdir -p "$dir/requeue"
  date -u +%Y-%m-%dT%H:%M:%SZ >> "$dir/requeue/$n"
  gh issue edit "$n" ${repo:+-R "$repo"} --remove-label ready-for-agent >/dev/null \
    && gh issue edit "$n" ${repo:+-R "$repo"} --add-label ready-for-agent >/dev/null \
    || { echo "requeue: #$n relabel failed"; return 1; }
  echo "requeue: #$n relabeled, the automation relaunches it"
}

run() {
  local list n rc
  load_ok || { echo "requeue: host load is above the threshold, nothing relaunched"; exit 0; }
  list="$(candidates)"; rc=$?
  [ "$rc" = 0 ] || { echo "requeue: cannot read the run list"; exit 2; }
  [ -n "$list" ] || { echo "requeue: no infra-abandoned ticket to relaunch"; exit 0; }
  for n in $list; do relaunch "$n"; done
}

case "${1:-}" in
  candidates) candidates ;;
  run) run ;;
  *) echo "usage: requeue.sh candidates|run"; exit 2 ;;
esac
