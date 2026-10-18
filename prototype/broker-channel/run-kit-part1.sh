#!/usr/bin/env bash
# PROTOTYPE (throwaway spike) — part 1: setup, broker, negatives, G-probes.
# Run this INSIDE a scratch herdr pane (it reads HERDR_PANE_ID), from the repo
# root. Never echoes keys. Leaves the broker running; part 2 finishes the job.
set -u
OUT=/tmp/broker-proto
mkdir -p "$OUT"
B="$OUT/bundle1.txt"
: > "$B"
say() { echo "$@" | tee -a "$B"; }
run() { echo "\$ $*" | tee -a "$B"; "$@" 2>&1 | tee -a "$B"; echo | tee -a "$B"; }
trap 'echo "KIT ERROR line $LINENO (bundle: $B)" | tee -a "$B"' ERR

say "════ broker-prototype kit, part 1 — $(date) ════"
say "pane: ${HERDR_PANE_ID:-UNSET}   cwd: $(pwd)"

# ── preflight ────────────────────────────────────────────────────────────
for cmd in herdr docker node; do command -v "$cmd" >/dev/null || { say "MISSING: $cmd — run inside the herdr pane on the host"; exit 1; }; done
[ -n "${HERDR_PANE_ID:-}" ] || { say "HERDR_PANE_ID unset — run inside a herdr pane"; exit 1; }
# key gate (ADR-0002 posture: source .env into env, never echo)
if [ -f .sandcastle/.env ]; then
  set -a; source .sandcastle/.env; set +a
fi
for k in GREENPT_API_KEY GH_TOKEN; do
  eval "v=\${$k:-}"
  case "$v" in "" | PASTE_* | \"*\"*) say "KEY GATE: $k is missing/placeholder in .sandcastle/.env — containerized pi will not run"; exit 1 ;; esac
done
say "preflight ok (keys present, not echoed)"

# ── scratch container (throwaway; reuses the built sandbox image) ────────
IMG=$(docker images --format '{{.Repository}}:{{.Tag}}' | grep -i sandcastle | head -1)
[ -n "$IMG" ] || { say "no sandcastle image found — build via bin/tui.sh once, then rerun"; exit 1; }
say "image: $IMG"
C=sandcastle-proto-$$
run docker rm -f $(docker ps -aq --filter name=sandcastle-proto-) 2>/dev/null | true
run docker run -d --name "$C" --entrypoint sleep -v "$(pwd):/home/agent/workspace" "$IMG" infinity
sleep 1
STATE=$(docker inspect -f '{{.State.Status}}' "$C" 2>/dev/null || echo missing)
if [ "$STATE" != "running" ]; then
  say "SCRATCH CONTAINER DID NOT START (state: $STATE) — last logs:"
  run docker logs --tail 10 "$C" 2>&1 || true
  exit 1
fi
say "scratch container up: $C (state: $STATE)"
echo "$C" > "$OUT/container"

# ── G1: exact report surface on the installed build ─────────────────────
say "── G1: herdr api schema (report methods) ──"
run herdr api schema --json

# ── G2: definitive image inventory (running image is what counts) ───────
say "── G2: in-container dial-capability inventory ──"
run docker exec "$C" sh -c 'dpkg -l 2>/dev/null | grep -E "socat|netcat" ; echo "dpkg-match-done"'
run docker exec "$C" sh -c 'command -v wget curl nc socat node; true'

# ── broker: token, gateway, bind, background ─────────────────────────────
KITDIR=$(cd "$(dirname "$0")" && pwd)
TOKEN=$(node -e 'console.log(require("crypto").randomBytes(32).toString("hex"))')
run docker inspect -f "gateway={{.NetworkSettings.Gateway}}" "$C"
GW=$(docker inspect -f '{{.NetworkSettings.Gateway}}' "$C")
say "── broker starting (gateway bind, ephemeral port) ──"
HERDR_PANE_ID="$HERDR_PANE_ID" HERDR_SOCKET_PATH="${HERDR_SOCKET_PATH:?}" \
HERDR_BROKER_TOKEN="$TOKEN" node "$KITDIR/broker.mjs" --container "$C" \
  > "$OUT/broker.log" 2>&1 &
echo $! > "$OUT/broker.pid"
for i in $(seq 1 20); do grep -q "listening on" "$OUT/broker.log" && break; sleep 0.25; done
run cat "$OUT/broker.log"
PORT=$(grep -o "listening on [0-9.]*:[0-9]*" "$OUT/broker.log" | grep -o "[0-9]*$")
[ -n "${PORT:-}" ] || { say "BROKER DID NOT START (fail-closed path exercised — record it)"; exit 1; }
ADDR="$GW:$PORT"
say "broker: $ADDR   token: (32B hex, held in env only)"
printf 'GREENPT_API_KEY=%s\nGH_TOKEN=%s\nHERDR_ENV=1\nHERDR_PANE_ID=%s\nHERDR_BROKER_ADDR=%s\nHERDR_BROKER_TOKEN=%s\nHERDR_CHANNEL_MARKER=/home/agent/workspace/.sandcastle/channel-state\n' \
  "$GREENPT_API_KEY" "$GH_TOKEN" "$HERDR_PANE_ID" "$ADDR" "$TOKEN" > "$OUT/exec.env"
chmod 600 "$OUT/exec.env"

# ── G3 + auth negative: container -> broker, wrong token ────────────────
say "── G3: in-container reachability ($ADDR) + wrong-token rejection ──"
run docker exec "$C" node -e '
const net=require("net");
const [h,p]=process.argv[1].split(":");
const s=net.createConnection({host:h,port:+p});
let out="";
s.on("error",e=>{console.log("DIAL_ERROR",e.code);process.exit(1)});
s.on("connect",()=>s.write(JSON.stringify({id:"g3",method:"broker.hello",params:{token:"deadbeef".repeat(8)}})+"\n"));
s.on("data",d=>{out+=d;setTimeout(()=>{console.log("RESPONSE:",out.trim());process.exit(0)},300)});
setTimeout(()=>{console.log("TIMEOUT out="+out);process.exit(1)},3000);
' "$ADDR"

# ── host-side rogue probes ───────────────────────────────────────────────
say "── negatives: host-side rogue clients ──"
export HERDR_BROKER_TOKEN="$TOKEN" HERDR_PANE_ID
run node "$KITDIR/probe-negative.mjs" "$GW" "$PORT" wrong-token
run node "$KITDIR/probe-negative.mjs" "$GW" "$PORT" bad-method
run node "$KITDIR/probe-negative.mjs" "$GW" "$PORT" bad-state

# ── G6: reserved herdr: source prefix — actually rejected? ───────────────
say "── G6: reserved source prefix probe ──"
run herdr pane report-agent "$HERDR_PANE_ID" --source herdr:fake --agent fake --state working --seq 1
run herdr agent list
run herdr pane release-agent "$HERDR_PANE_ID" --source herdr:fake --agent fake --seq 2

# ── fork into the scratch container ──────────────────────────────────────
say "── fork sync into scratch container ──"
run docker exec "$C" sh -c 'ls /home/agent/.pi/agent/extensions/ ; true'
run docker cp "$KITDIR/fork/herdr-agent-state-colima.ts" "$C":/home/agent/.pi/agent/extensions/herdr-agent-state.ts
run docker exec -u 0 "$C" chown agent:agent /home/agent/.pi/agent/extensions/herdr-agent-state.ts
run docker exec "$C" grep -c "PROTOTYPE" /home/agent/.pi/agent/extensions/herdr-agent-state.ts

say "════ part 1 done. bundle: $B ════"
say "NEXT — launch pi IN THIS PANE (foreground):"
say "  set -a; source $OUT/exec.env; set +a"
say "  docker exec -it -e GREENPT_API_KEY -e GH_TOKEN -e HERDR_ENV=1 -e HERDR_PANE_ID -e HERDR_BROKER_ADDR -e HERDR_BROKER_TOKEN -e HERDR_CHANNEL_MARKER -w /home/agent/workspace $C pi"
say "Drive a short turn. While pi runs, do part 2 in your OTHER terminal, then exit pi and run: bash $(dirname "$0")/finish.sh"
