#!/usr/bin/env bash
# PROTOTYPE (throwaway spike) — part 2: authority + degraded ladder, from your
# OTHER terminal WHILE pi is open in the scratch pane (kit part 1 told you so).
# Reads all state from /tmp/broker-proto/ — safe to run from any cwd on the host.
set -u
OUT=/tmp/broker-proto
B="$OUT/bundle2.txt"
: > "$B"
say() { echo "$@" | tee -a "$B"; }
run() { echo "\$ $*" | tee -a "$B"; "$@" 2>&1 | tee -a "$B"; echo | tee -a "$B"; }

[ -f "$OUT/chosen.env" ] || { echo "run part 1 first"; exit 1; }
source "$OUT/chosen.env"
KITDIR="$(cd "$(dirname "$0")" && pwd)"
say "════ broker-prototype kit, part 2 — $(date) ════"
say "pane: $PANE  container: $C  broker: $ADDR (bind $BIND)"

# 0. pi guard: the fork leg is meaningless without pi actually running.
# v3 run: pi was launched but the fork was INERT (env names mismatch) — the
# debug log catches that; the ps check catches a skipped launch.
say "── preflight: is pi running in the container? did the fork load? ──"
run docker exec "$C" ps aux
say "── fork debug log (written by the fork on load/state/dial — empty file = fork loaded but never fired) ──"
run docker exec "$C" sh -c 'cat /home/agent/workspace/.sandcastle/fork-debug.log 2>/dev/null || echo "NO DEBUG LOG — fork never loaded (check pi startup output for extension errors)"'

# 1. authority flip: fork's reports should show as authoritative (pi running)
say "── authority snapshot (pi running, broker channel authoritative) ──"
run herdr agent list

# 2. degraded: SIGKILL the chosen broker (crashed-writer case, no release)
say "── kill -9 broker pid $PID (crashed writer, no release path) ──"
run kill -9 "$PID"
sleep 1

# 3. fork reaction: trigger a pi action, then read the marker
say "NOW: in the pane, send pi a short message so it changes state once (it should still work — report lost, nothing crashes). Then press ENTER here."
read -r _
say "── channel marker (bind mount, written by the fork) ──"
run cat .sandcastle/channel-state 2>/dev/null || { cd "$(dirname "$KITDIR")" 2>/dev/null; run cat .sandcastle/channel-state || true; }
say "── broker tail (should show rejections/timeouts, not crashes) ──"
run tail -5 "$OUT/brokerA.log" 2>/dev/null || true
run tail -5 "$OUT/brokerB.log" 2>/dev/null || true

# 4. fallback tier: renamed source, Date.now() seq (same scale as shipped scrape)
# v2+v3 anomaly: the report was accepted silently but NO row appeared — while
# the same-shaped report for agent "fake" DID create one. A/B the agent name:
# same source, same shape, agents pi vs pi-probe. If only the neutral one
# appears, herdr 0.9.3 merges/suppresses reported rows for screen-recognized
# agent names — a spec-level finding.
say "── degraded tier engages: manual scrape-style report (fallback source) ──"
run herdr pane report-agent "$PANE" --source custom:pi-colima-fallback --agent pi --state working --seq $(( $(date +%s) * 1000 ))
say "── agent list IMMEDIATELY after report ──"
run herdr agent list
say "── pane get (whatever the schema exposes for the pane) ──"
run herdr pane get "$PANE"
say "── A/B: same shape, NEUTRAL agent name ──"
run herdr pane report-agent "$PANE" --source custom:pi-colima-fallback --agent pi-probe --state working --seq $(( $(date +%s) * 1000 ))
run herdr agent list
sleep 2
say "── agent list again after 2s (safety-net window) ──"
run herdr agent list

# 5. hand back: restart the same bind, wait for ok-marker, fork resumes
say "── recovery: broker back up on bind $BIND ──"
HERDR_PANE_ID="$PANE" HERDR_SOCKET_PATH="$SOCK" HERDR_BROKER_TOKEN="$TOKEN" \
  node "$KITDIR/broker.mjs" --bind "$BIND" >> "$OUT/brokerA.log" 2>&1 &
NEWPID=$!
echo "$NEWPID" > "$OUT/broker.pid"
for i in $(seq 1 20); do grep -q "listening on\|FAIL CLOSED" <(tail -3 "$OUT/brokerA.log") && break; sleep 0.25; done
run tail -2 "$OUT/brokerA.log"
say "NOW: in the pane, send pi one more short message. Then press ENTER here."
read -r _
say "── marker should read ok; broker log should show a forwarded report ──"
run cat .sandcastle/channel-state 2>/dev/null || true
run tail -4 "$OUT/brokerA.log"
run herdr agent list

say "════ part 2 done. bundle: $B ════"
say "Now exit pi in the pane, then run finish.sh there."
