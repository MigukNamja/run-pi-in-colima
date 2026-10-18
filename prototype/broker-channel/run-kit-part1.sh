#!/usr/bin/env bash
# PROTOTYPE (throwaway spike) — part 1: setup, bind matrix, negatives, G-probes.
# Run this INSIDE a scratch herdr pane (it reads HERDR_PANE_ID), from the repo
# root. Never echoes keys. Leaves the winning broker running; part 2 finishes.
set -u
OUT=/tmp/broker-proto
mkdir -p "$OUT"
B="$OUT/bundle1.txt"
: > "$B"
say() { echo "$@" | tee -a "$B"; }
run() { echo "\$ $*" | tee -a "$B"; "$@" 2>&1 | tee -a "$B"; echo | tee -a "$B"; }

say "════ broker-prototype kit, part 1 — $(date) ════"
say "pane: ${HERDR_PANE_ID:-UNSET}   cwd: $(pwd)"

# ── preflight ────────────────────────────────────────────────────────────
for cmd in herdr docker node; do command -v "$cmd" >/dev/null || { say "MISSING: $cmd — run inside the herdr pane on the host"; exit 1; }; done
[ -n "${HERDR_PANE_ID:-}" ] || { say "HERDR_PANE_ID unset — run inside a herdr pane"; exit 1; }
[ -n "${HERDR_SOCKET_PATH:-}" ] || { say "HERDR_SOCKET_PATH unset — run inside a herdr pane"; exit 1; }
if [ -f .sandcastle/.env ]; then set -a; source .sandcastle/.env; set +a; fi
for k in GREENPT_API_KEY GH_TOKEN; do
  eval "v=\${$k:-}"
  case "$v" in "" | PASTE_* | \"*\"*) say "KEY GATE: $k is missing/placeholder in .sandcastle/.env — containerized pi will not run"; exit 1 ;; esac
done
say "preflight ok (keys present, not echoed)"

# ── scratch container (throwaway; reuses the built sandbox image) ────────
# Prefer the TUI image: the -afk variant bakes no /home/agent/.pi extensions
# (observed: v2 run picked it and the fork had nowhere to land).
IMG=$(docker images --format '{{.Repository}}:{{.Tag}}' | grep -i '^sandcastle:' | grep -v -- '-afk' | head -1)
[ -n "$IMG" ] || IMG=$(docker images --format '{{.Repository}}:{{.Tag}}' | grep -i sandcastle | head -1)
[ -n "$IMG" ] || { say "no sandcastle image found — build via bin/tui.sh once, then rerun"; exit 1; }
case "$IMG" in *-afk) say "WARNING: only the -afk image is present — extension dir will be created fresh; prefer the TUI image" ;; esac
say "image: $IMG"
C=sandcastle-proto-$$
docker rm -f $(docker ps -aq --filter name=sandcastle-proto-) >/dev/null 2>&1 || true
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

# ── G2: definitive image inventory, per-name (multi-arg command -v lies) ─
say "── G2: in-container dial-capability inventory (per-name) ──"
run docker exec "$C" sh -c 'for x in wget curl nc socat node pi; do command -v $x 2>/dev/null || echo "MISSING:$x"; done'
run docker exec "$C" /usr/local/bin/node --version 2>/dev/null || true
NP=$(docker exec "$C" sh -c 'command -v node 2>/dev/null || echo /usr/local/bin/node' | head -1)
say "node path for probes: $NP"

# ── bind matrix: which macOS-side bind can the container actually dial? ──
# Research says the container reaches the macOS host via gvproxy at
# 192.168.5.2 (user-v2), possibly INCLUDING 127.0.0.1-bound services. The
# locked architecture says "bind the gateway address only" — but if macOS has
# no such interface, that bind is unsatisfiable and localhost is the live
# answer. Observe, don't assume: run both, dial both, record.
KITDIR=$(cd "$(dirname "$0")" && pwd)
TOKEN=$(node -e 'console.log(require("crypto").randomBytes(32).toString("hex"))')
GW=192.168.5.2   # research default; the matrix proves or refutes it live
say "── macOS-side candidate addresses (informational) ──"
run ifconfig -a 2>/dev/null | grep "inet " || true
run netstat -rn -f inet 2>/dev/null | grep -E '^192\.168\.5' || true

say "── broker A: bind 127.0.0.1 (narrowest) ──"
HERDR_PANE_ID="$HERDR_PANE_ID" HERDR_SOCKET_PATH="$HERDR_SOCKET_PATH" \
HERDR_BROKER_TOKEN="$TOKEN" node "$KITDIR/broker.mjs" --bind 127.0.0.1 \
  > "$OUT/brokerA.log" 2>&1 &
PID_A=$!
for i in $(seq 1 20); do grep -q "listening on\|FAIL CLOSED" "$OUT/brokerA.log" && break; sleep 0.25; done
run cat "$OUT/brokerA.log"
PORT_A=$(grep -o "listening on [0-9.]*:[0-9]*" "$OUT/brokerA.log" | grep -o "[0-9]*$")

say "── broker B: bind $GW (locked-architecture bind; may be unsatisfiable) ──"
HERDR_PANE_ID="$HERDR_PANE_ID" HERDR_SOCKET_PATH="$HERDR_SOCKET_PATH" \
HERDR_BROKER_TOKEN="$TOKEN" node "$KITDIR/broker.mjs" --bind "$GW" \
  > "$OUT/brokerB.log" 2>&1 &
PID_B=$!
for i in $(seq 1 20); do grep -q "listening on\|FAIL CLOSED" "$OUT/brokerB.log" && break; sleep 0.25; done
run cat "$OUT/brokerB.log"
PORT_B=$(grep -o "listening on [0-9.]*:[0-9]*" "$OUT/brokerB.log" | grep -o "[0-9]*$")
echo "$PID_A $PID_B" > "$OUT/brokers.pids"

# ── G3: in-container reachability matrix ─────────────────────────────────
say "── G3: container -> macOS dial matrix (wrong-token hello = reachability + auth in one) ──"
DIAL='
const net=require("net");
const [h,p]=process.argv[1].split(":");
const s=net.createConnection({host:h,port:+p});
let out="";
const t=setTimeout(()=>{console.log("TIMEOUT (no connection/no response)");process.exit(1)},3000);
s.on("error",e=>{console.log("DIAL_ERROR",e.code);process.exit(1)});
s.on("connect",()=>s.write(JSON.stringify({id:"g3",method:"broker.hello",params:{token:"deadbeef".repeat(8)}})+"\n"));
s.on("data",d=>{out+=d;clearTimeout(t);setTimeout(()=>{console.log("REACHED:",out.trim());process.exit(0)},300)});
'
say "── dial $GW:PORT_A (A bound 127.0.0.1 — tests gvproxy loopback NAT) ──"
[ -n "$PORT_A" ] && run docker exec "$C" "$NP" -e "$DIAL" "$GW:$PORT_A" || say "(A not up — skipped)"
say "── dial $GW:PORT_B (B bound $GW directly) ──"
[ -n "$PORT_B" ] && run docker exec "$C" "$NP" -e "$DIAL" "$GW:$PORT_B" || say "(B not up — skipped)"
say "── host.docker.internal resolution (dnsmasq chain) ──"
run docker exec "$C" getent hosts host.docker.internal || true
[ -n "$PORT_A" ] && run docker exec "$C" "$NP" -e "$DIAL" "host.docker.internal:$PORT_A" || true

# ── pick the working (bind, dial) pair for everything downstream ─────────
CHOSEN_ADDR=""; CHOSEN_BIND=""; CHOSEN_PID=""
[ -n "$PORT_A" ] && CHOSEN_ADDR="$GW:$PORT_A" && CHOSEN_BIND="127.0.0.1" && CHOSEN_PID="$PID_A"
if [ -n "$PORT_B" ]; then
  # prefer B (direct bind) if the container reaches it; else A via NAT
  REACHED_B=$(docker exec "$C" "$NP" -e "$DIAL" "$GW:$PORT_B" 2>/dev/null | grep -c "REACHED" || true)
  if [ "${REACHED_B:-0}" -ge 1 ]; then
    CHOSEN_ADDR="$GW:$PORT_B"; CHOSEN_BIND="$GW"; CHOSEN_PID="$PID_B"
  fi
fi
if [ -z "$CHOSEN_ADDR" ]; then
  say "NO VIABLE macOS-side BIND (A and B both unusable) — major spec finding; kit stops here (fail closed)"
  exit 1
fi
say "CHOSEN broker: bind=$CHOSEN_ADDR (bind addr $CHOSEN_BIND, pid $CHOSEN_PID)"
cat > "$OUT/chosen.env" <<EOF
# ── container env: sourced before the pi launch; names match the -e flags exactly ──
GREENPT_API_KEY=$GREENPT_API_KEY
GH_TOKEN=$GH_TOKEN
HERDR_ENV=1
HERDR_PANE_ID=$HERDR_PANE_ID
HERDR_BROKER_ADDR=$CHOSEN_ADDR
HERDR_BROKER_TOKEN=$TOKEN
HERDR_CHANNEL_MARKER=/home/agent/workspace/.sandcastle/channel-state
HERDR_FORK_DEBUG=/home/agent/workspace/.sandcastle/fork-debug.log
# ── kit bookkeeping (not passed to the container) ──
C=$C
GW=$GW
PID=$CHOSEN_PID
BIND=$CHOSEN_BIND
ADDR=$CHOSEN_ADDR
SOCK=$HERDR_SOCKET_PATH
EOF
chmod 600 "$OUT/chosen.env"

# ── host-side rogue probes against the chosen broker ─────────────────────
say "── negatives: host-side rogue clients (dial the broker's actual bind: $CHOSEN_BIND) ──"
export HERDR_BROKER_TOKEN="$TOKEN" HERDR_PANE_ID
run node "$KITDIR/probe-negative.mjs" "$CHOSEN_BIND" "${CHOSEN_ADDR##*:}" wrong-token
run node "$KITDIR/probe-negative.mjs" "$CHOSEN_BIND" "${CHOSEN_ADDR##*:}" bad-method
run node "$KITDIR/probe-negative.mjs" "$CHOSEN_BIND" "${CHOSEN_ADDR##*:}" bad-state

# ── G6: reserved herdr: source prefix — actually rejected? ───────────────
say "── G6: reserved source prefix probe ──"
run herdr pane report-agent "$HERDR_PANE_ID" --source herdr:fake --agent fake --state working --seq 1
run herdr agent list
run herdr pane release-agent "$HERDR_PANE_ID" --source herdr:fake --agent fake --seq 2

# ── fork into the scratch container ──────────────────────────────────────
say "── fork sync into scratch container ──"
UIDG=$(docker exec "$C" stat -c '%u:%g' /home/agent/workspace 2>/dev/null || echo 1000:1000)
# fresh debug log per run: the log is append-only on the mount, and a stale
# run's load line at the top would false-trigger part 2's preflight check
run docker exec "$C" rm -f /home/agent/workspace/.sandcastle/fork-debug.log
run docker exec -u 0 "$C" mkdir -p /home/agent/.pi/agent/extensions
run docker cp "$KITDIR/fork/herdr-agent-state-colima.ts" "$C":/home/agent/.pi/agent/extensions/herdr-agent-state.ts
run docker exec -u 0 "$C" chown "$UIDG" /home/agent/.pi/agent/extensions/herdr-agent-state.ts
run docker exec "$C" grep -c "PROTOTYPE" /home/agent/.pi/agent/extensions/herdr-agent-state.ts

# ── pi launchability (PATH truth for the printed command) ────────────────
PI_PLAIN=$(docker exec "$C" sh -c 'command -v pi 2>/dev/null' | head -1)
PI_LOGIN=$(docker exec "$C" sh -lc 'command -v pi 2>/dev/null' | head -1)
say "pi on exec PATH: ${PI_PLAIN:-NO}   pi on login PATH: ${PI_LOGIN:-NO}"

say "════ part 1 done. bundle: $B ════"
say ""
say "NEXT — three steps, in order. Read them fully before typing."
say ""
say "STEP A — stay in THIS pane (the scratch pane where part 1 just ran; its"
say "  shell prompt is back). Copy-paste BOTH lines together:"
say "  set -a; source $OUT/chosen.env; set +a"
say "  docker exec -it -e GREENPT_API_KEY -e GH_TOKEN -e HERDR_ENV -e HERDR_PANE_ID -e HERDR_BROKER_ADDR -e HERDR_BROKER_TOKEN -e HERDR_CHANNEL_MARKER -e HERDR_FORK_DEBUG -w /home/agent/workspace $C pi"
if [ -z "$PI_PLAIN" ] && [ -n "$PI_LOGIN" ]; then
say "  (if 'pi: not found', use this instead — env passes through the login shell):"
say "  set -a; source $OUT/chosen.env; set +a"
say "  docker exec -it -e GREENPT_API_KEY -e GH_TOKEN -e HERDR_ENV -e HERDR_PANE_ID -e HERDR_BROKER_ADDR -e HERDR_BROKER_TOKEN -e HERDR_CHANNEL_MARKER -e HERDR_FORK_DEBUG -w /home/agent/workspace $C sh -lc 'exec pi'"
fi
say ""
say "  WHY THIS PANE: part 1 read HERDR_PANE_ID=$HERDR_PANE_ID and the broker"
say "  stamps the container pi's reports onto THAT pane. Launching pi from a"
say "  different shell (different HERDR_PANE_ID, or stale vars from an earlier"
say "  run) wires the fork to the wrong pane or a dead broker — part 2 will"
say "  refuse to continue if the fork's load line doesn't match this run."
say ""
say "STEP B — after pi's UI is up, verify the fork loaded (in any OTHER terminal):"
say "  cat .sandcastle/fork-debug.log"
say "  Expect a 'loaded (pane $HERDR_PANE_ID, broker $ADDR)' line within a second."
say "  No file = the fork didn't load: paste pi's startup output and stop there."
say ""
say "STEP C — in pi, send one short message (watch it go working → idle), then"
say "  run part 2 from a DIFFERENT terminal: bash /tmp/proto/prototype/broker-channel/run-kit-part2.sh"
say ""
say "  IF YOU EVER RE-RUN PART 1: the brokers get NEW ports/tokens — you MUST"
say "  exit pi, re-source chosen.env, and relaunch pi. The fork bakes the broker"
say "  address at load and never re-reads it."
say "Drive a short turn. While pi runs, do part 2 in your OTHER terminal, then exit pi and run finish.sh in the pane."
