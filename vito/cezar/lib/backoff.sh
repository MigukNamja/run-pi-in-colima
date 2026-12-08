#!/usr/bin/env bash
set -u
. "$(dirname "${BASH_SOURCE[0]}")/runstate.sh"

classify() {
  local log
  log="$(state_dir)/runs/${CEZ_RUN_ID:-}.ndjson"
  [ -r "$log" ] || { echo "backoff: no event log at $log, treating the failure as not transient"; exit 1; }
  python3 - "$log" <<'PY'
import json, re, sys
events = []
for line in open(sys.argv[1], errors="replace"):
    try:
        events.append(json.loads(line))
    except ValueError:
        pass
last = max((i for i, e in enumerate(events) if e.get("type") == "step-start" and e.get("stepId") in ("implement", "review")), default=-1)
msgs = [e.get("message") or e.get("error") or "" for e in events[last + 1:] if e.get("type") in ("error", "step-end") and e.get("stepId") in ("implement", "review")]
if any("without any output" in m for m in msgs):
    print("backoff: the silence watchdog killed the session, a wait would not help")
    sys.exit(1)
hit = [m for m in msgs if re.search(r"\b50[23]\b|server is shutting down|server_shutdown|Bad Gateway|Service Unavailable", m)]
if hit:
    print("backoff: transient provider error: " + hit[0][:160])
    sys.exit(0)
print("backoff: the failure is not a transient provider error")
sys.exit(1)
PY
}

wait_out() {
  local n delay left
  n="$(cat tmp/backoff.n 2>/dev/null)"
  case "$n" in '' | *[!0-9]*) n=0 ;; esac
  delay="${CEZAR_BACKOFF_SECONDS:-}"
  if [ -z "$delay" ]; then
    case "$n" in 0) delay=30 ;; *) delay=120 ;; esac
  fi
  mkdir -p tmp
  echo $((n + 1)) > tmp/backoff.n
  echo "backoff: attempt $((n + 1)), waiting ${delay}s before the session restarts"
  left="$delay"
  while [ "$left" -gt 0 ]; do
    sleep "$([ "$left" -gt 10 ] && echo 10 || echo "$left")"
    left=$((left - 10))
    [ "$left" -gt 0 ] && echo "backoff: ${left}s left"
  done
  exit 0
}

case "${1:-}" in
  classify) classify ;;
  wait) wait_out ;;
  *) echo "usage: backoff.sh classify|wait"; exit 2 ;;
esac
