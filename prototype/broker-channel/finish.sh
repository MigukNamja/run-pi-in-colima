#!/usr/bin/env bash
# PROTOTYPE (throwaway spike) — finish: post-exit snapshots + cleanup. Run in
# the scratch pane after exiting pi (part 2 done).
set -u
OUT=/tmp/broker-proto
B="$OUT/bundle3.txt"
: > "$B"
say() { echo "$@" | tee -a "$B"; }
run() { echo "\$ $*" | tee -a "$B"; "$@" 2>&1 | tee -a "$B"; echo | tee -a "$B"; }

[ -f "$OUT/chosen.env" ] || { echo "run part 1 first"; exit 1; }
source "$OUT/chosen.env"
say "════ broker-prototype kit, finish — $(date) ════"

say "── post-pi-exit: idle safety net should clear the fork's agent row ──"
sleep 3
run herdr agent list
say "── fork debug log, full (the session's load/state/dial history — container view) ──"
run docker exec "$C" cat /home/agent/workspace/.sandcastle/fork-debug.log
say "── extensions as the container saw them at exit ──"
run docker exec "$C" ls -la /home/agent/.pi/agent/extensions/

say "── quiesce the recovered broker (SIGINT = release path) ──"
if [ -f "$OUT/broker.pid" ]; then
  run kill -INT "$(cat "$OUT/broker.pid")" 2>/dev/null || say "(broker not running — fine)"
else
  run kill -INT "$PID" 2>/dev/null || say "(broker not running — fine)"
fi
sleep 1
run tail -3 "$OUT/brokerA.log" 2>/dev/null || true

say "── cleanup: scratch container + secret files ──"
run docker rm -f "$C"
# macOS has no shred; chosen.env holds the per-run token — plain rm
run rm -f "$OUT/chosen.env"
run herdr pane release-agent "$HERDR_PANE_ID" --source custom:pi-colima --agent pi --seq $(( $(date +%s) * 1000 )) || true
say "════ done. paste bundles ($OUT/bundle1.txt, $OUT/bundle2.txt, $B) back to the agent ════"
