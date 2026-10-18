#!/usr/bin/env bash
# PROTOTYPE (throwaway spike) — part 2: authority + degraded ladder, from your
# OTHER terminal WHILE pi is open in the scratch pane (kit part 1 told you so).
# Safe to run as-is: reads state files part 1 wrote to /tmp/broker-proto/.
set -u
OUT=/tmp/broker-proto
B="$OUT/bundle2.txt"
: > "$B"
say() { echo "$@" | tee -a "$B"; }
run() { echo "\$ $*" | tee -a "$B"; "$@" 2>&1 | tee -a "$B"; echo | tee -a "$B"; }

C=$(cat "$OUT/container" 2>/dev/null)
[ -n "${C:-}" ] || { echo "run part 1 first"; exit 1; }
PANE=$(grep -o "HERDR_PANE_ID=.*" "$OUT/exec.env" | cut -d= -f2)
say "════ broker-prototype kit, part 2 — $(date) ════"
say "pane: $PANE  container: $C"

# 1. authority flip: fork's reports should show as authoritative (pi running)
say "── authority snapshot (pi running, broker channel authoritative) ──"
run herdr agent list

# 2. degraded: SIGKILL the broker (crashed-writer case, no release)
say "── kill -9 broker (crashed writer, no release path) ──"
run kill -9 "$(cat "$OUT/broker.pid")"
sleep 1

# 3. fork reaction: trigger a pi action (ask it anything), then read the marker
say "NOW: in the pane, send pi a short message so it changes state once (it should still work — report lost, nothing crashes). Then press ENTER here."
read -r _
say "── channel marker (bind mount, written by the fork) ──"
run cat .sandcastle/channel-state || true
say "── broker tail (should show rejections/timeouts, not crashes) ──"
run tail -5 "$OUT/broker.log"

# 4. fallback tier: renamed source, Date.now() seq (same scale as shipped scrape)
say "── degraded tier engages: manual scrape-style report (fallback source) ──"
run herdr pane report-agent "$PANE" --source custom:pi-colima-fallback --agent pi --state working --seq $(( $(date +%s) * 1000 ))
run herdr agent list

# 5. hand back: restart broker, wait for ok-marker, fork resumes
say "── recovery: broker back up (same command part 1 used, new token? no — reuse) ──"
TOKEN=$(grep -o "HERDR_BROKER_TOKEN=.*" "$OUT/exec.env" | cut -d= -f2)
GW=$(docker inspect -f '{{.NetworkSettings.Gateway}}' "$C")
HERDR_PANE_ID="$PANE" HERDR_SOCKET_PATH="${HERDR_SOCKET_PATH:?}" HERDR_BROKER_TOKEN="$TOKEN" \
  node "$(dirname "$0")/broker.mjs" --container "$C" >> "$OUT/broker.log" 2>&1 &
echo $! > "$OUT/broker.pid"
for i in $(seq 1 20); do grep -q "listening on" <(tail -3 "$OUT/broker.log") && break; sleep 0.25; done
run tail -2 "$OUT/broker.log"
say "NOW: in the pane, send pi one more short message. Then press ENTER here."
read -r _
say "── marker should read ok; broker log should show a forwarded report ──"
run cat .sandcastle/channel-state || true
run tail -4 "$OUT/broker.log"
run herdr agent list

say "════ part 2 done. bundle: $B ════"
say "Now exit pi in the pane, then run finish.sh there."
