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
# v4 lesson: stale shell vars from earlier kit runs (v3 named them PANE/TOKEN)
# silently redirected the fallback reports and recovery broker to the WRONG
# pane/token. Everything below reads ONLY the chosen.env names.
say "════ broker-prototype kit, part 2 — $(date) ════"
say "pane: $HERDR_PANE_ID  container: $C  broker: $ADDR (bind $BIND)"

# 0. preflight: is pi running, did the fork load, and did it load with THIS
# run's pane + broker addr? (a mismatch means pi was launched with stale env —
# re-source chosen.env and relaunch pi before continuing)
say "── preflight: pi running? fork loaded with the RIGHT pane/addr? ──"
run docker exec "$C" ps aux
say "── fork debug log (container view of the bind mount) ──"
run docker exec "$C" cat /home/agent/workspace/.sandcastle/fork-debug.log
# the LAST load line wins: the log is append-only across runs (part 1 now
# truncates it, but belt-and-braces for logs written by pre-v5 runs)
LOADED=$(docker exec "$C" sh -c 'grep " loaded (pane" /home/agent/workspace/.sandcastle/fork-debug.log 2>/dev/null | tail -1')
case "$LOADED" in
  *"pane $HERDR_PANE_ID, broker $ADDR"*) say "preflight OK: fork matches chosen.env ($HERDR_PANE_ID @ $ADDR)" ;;
  "") say "PREFLIGHT FAIL: no fork load line — pi not launched or fork not loaded (check pi startup output)" ; exit 1 ;;
  *) say "PREFLIGHT FAIL: fork loaded with STALE env: $LOADED" ; say "  fix: in the pane, exit pi, then re-source chosen.env and relaunch pi with the printed command" ; exit 1 ;;
esac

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
run herdr pane report-agent "$HERDR_PANE_ID" --source custom:pi-colima-fallback --agent pi --state working --seq $(( $(date +%s) * 1000 ))
say "── agent list IMMEDIATELY after report ──"
run herdr agent list
say "── pane get (whatever the schema exposes for the pane) ──"
run herdr pane get "$HERDR_PANE_ID"
say "── A/B: same shape, NEUTRAL agent name ──"
run herdr pane report-agent "$HERDR_PANE_ID" --source custom:pi-colima-fallback --agent pi-probe --state working --seq $(( $(date +%s) * 1000 ))
run herdr agent list
sleep 2
say "── agent list again after 2s (safety-net window) ──"
run herdr agent list

# 5. hand back: restart the broker on the EXACT addr:port the fork dialed
# (v4 lesson: an ephemeral port + stale $PANE/$TOKEN made the fork's recovery
# impossible — it kept dialing the dead port forever; marker stayed "dead")
say "── recovery: broker rebinds ${ADDR} (the fork's exact dial target) ──"
RECPORT="${ADDR##*:}"
HERDR_PANE_ID="$HERDR_PANE_ID" HERDR_SOCKET_PATH="$SOCK" HERDR_BROKER_TOKEN="$HERDR_BROKER_TOKEN" \
  node "$KITDIR/broker.mjs" --bind "$BIND" --port "$RECPORT" >> "$OUT/brokerA.log" 2>&1 &
NEWPID=$!
echo "$NEWPID" > "$OUT/broker.pid"
for i in $(seq 1 20); do grep -q "listening on\|FAIL CLOSED" <(tail -3 "$OUT/brokerA.log") && break; sleep 0.25; done
run tail -2 "$OUT/brokerA.log"
say "NOW: in the pane, send pi one more short message. Then press ENTER here."
read -r _
say "── marker should read ok (fork redialed the rebound port); broker log should show a forwarded report ──"
run cat .sandcastle/channel-state 2>/dev/null || true
run tail -4 "$OUT/brokerA.log"
say "── fork debug log tail (expect: state lines + NO dial errors after the rebind) ──"
run docker exec "$C" tail -6 /home/agent/workspace/.sandcastle/fork-debug.log
run herdr agent list

say "════ part 2 done. bundle: $B ════"
say "Now exit pi in the pane, then run finish.sh there."
