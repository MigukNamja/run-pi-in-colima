#!/usr/bin/env bash
# PROTOTYPE (throwaway spike) — finish: post-exit snapshots + cleanup. Run in
# the scratch pane after exiting pi (part 2 done).
set -u
OUT=/tmp/broker-proto
B="$OUT/bundle3.txt"
: > "$B"
say() { echo "$@" | tee -a "$B"; }
run() { echo "\$ $*" | tee -a "$B"; "$@" 2>&1 | tee -a "$B"; echo | tee -a "$B"; }

C=$(cat "$OUT/container" 2>/dev/null)
PANE=$(grep -o "HERDR_PANE_ID=.*" "$OUT/exec.env" | cut -d= -f2)
say "════ broker-prototype kit, finish — $(date) ════"

say "── post-pi-exit: idle safety net should clear the fork's agent row ──"
sleep 3
run herdr agent list

say "── release check: broker still up? quiesce it (SIGINT = release path) ──"
run kill -INT "$(cat "$OUT/broker.pid")" 2>/dev/null || say "(broker not running — fine)"
sleep 1
run tail -3 "$OUT/broker.log"

say "── cleanup: scratch container + exec.env (held token) ──"
run docker rm -f "$C"
run shred -u "$OUT/exec.env" 2>/dev/null || rm -f "$OUT/exec.env"
run herdr pane release-agent "$PANE" --source custom:pi-colima --agent pi --seq $(( $(date +%s) * 1000 )) || true
say "════ done. paste bundles 1–3 ($B, $OUT/bundle2.txt, $B) back to the agent ════"
