#!/usr/bin/env node
// PROTOTYPE (throwaway spike, never merge) — host-side narrow broker
//
// Implements the locked architecture in its smallest testable shape:
//   - binds ONLY the discovered gateway address (docker inspect), ephemeral port
//   - per-connection hello token, constant-time compare, reject+close on mismatch
//   - strict allowlist: pane.report_agent / pane.release_agent only
//   - force-rewrites pane_id, source, agent — AND seq (Date.now(), same scale as
//     the shipped scrape tier: fork seqs are Date.now()*1000 and would otherwise
//     permanently dominate the shared custom:pi-colima stream — seq-gate trap)
//   - strips agent_session_id / agent_session_path / resume_argv (2nd strip)
//   - validates state enum; unknown method -> error frame (fork gets a real ack)
//   - SIGINT: quiescent shutdown = pane.release_agent upstream, then exit
//   - logs every forward (broker-side observability: sources are invisible in
//     `agent list` — architecture requirement)
//
// Env: HERDR_PANE_ID, HERDR_SOCKET_PATH, HERDR_BROKER_TOKEN  Args: --container <name>

import net from "node:net";
import crypto from "node:crypto";
import { execFileSync } from "node:child_process";

const PANE = process.env.HERDR_PANE_ID;
const SOCK = process.env.HERDR_SOCKET_PATH;
const TOKEN = process.env.HERDR_BROKER_TOKEN;
const CONTAINER = process.argv[2] === "--container" ? process.argv[3] : undefined;
const SOURCE = "custom:pi-colima";
const AGENT = "pi";
const ALLOWED = new Set(["pane.report_agent", "pane.release_agent"]);
const STATES = new Set(["idle", "working", "blocked", "unknown"]);
const STRIP = ["agent_session_id", "agent_session_path", "resume_argv"];

function fail(msg) {
  console.error(`broker: ${msg}`);
  process.exit(1);
}
if (!PANE || !SOCK || !TOKEN) fail("need HERDR_PANE_ID, HERDR_SOCKET_PATH, HERDR_BROKER_TOKEN");

function discoverGateway() {
  if (!CONTAINER) {
    console.error("broker: no --container, binding localhost only (prototype default)");
    return "127.0.0.1";
  }
  try {
    const gw = execFileSync(
      "docker", ["inspect", "-f", "{{.NetworkSettings.Gateway}}", CONTAINER],
      { encoding: "utf8" },
    ).trim();
    console.log(`broker: gateway discovered: ${gw}`);
    return gw;
  } catch (e) {
    // fail closed: never widen the bind; caller decides what degraded means
    fail(`gateway discovery failed: ${e.message} — FAIL CLOSED (run the scrape tier instead)`);
  }
}

function constTimeEqual(a, b) {
  const ab = Buffer.from(String(a));
  const bb = Buffer.from(String(b));
  if (ab.length !== bb.length) {
    // compare against self to burn the same timing, then fail
    crypto.timingSafeEqual(ab, ab);
    return false;
  }
  return crypto.timingSafeEqual(ab, bb);
}

function sanitize(params) {
  const p = { ...params };
  for (const k of STRIP) delete p[k];
  p.pane_id = PANE;
  p.source = SOURCE;
  p.agent = AGENT;
  p.seq = Date.now(); // same scale as the shipped scrape tier
  if ("state" in p && !STATES.has(p.state)) throw new Error(`bad state ${JSON.stringify(p.state)}`);
  return p;
}

function forward(request) {
  return new Promise((resolve) => {
    const up = net.createConnection(SOCK);
    let got = false;
    const done = (frame) => {
      if (got) return;
      got = true;
      try { up.destroy(); } catch {}
      resolve(frame);
    };
    up.on("error", (e) => done(`{"id":"upstream","error":{"code":"upstream_failed","message":"${e.code || e.message}"}}\n`));
    up.on("connect", () => up.write(`${JSON.stringify(request)}\n`));
    let buf = "";
    up.on("data", (d) => {
      buf += d.toString();
      const nl = buf.indexOf("\n");
      if (nl >= 0) done(buf.slice(0, nl + 1)); // relay herdr's first response line verbatim
    });
    up.on("end", () => done(""));
  });
}

function sendUpstream(frame) {
  // one-shot upstream write used by release (no response needed)
  const up = net.createConnection(SOCK);
  up.on("error", () => {});
  up.on("connect", () => {
    up.write(`${JSON.stringify(frame)}\n`);
    up.end();
  });
}

const server = net.createServer((client) => {
  let buf = "";
  let authed = false;
  client.on("error", () => {});
  client.on("data", async (d) => {
    buf += d.toString();
    let nl;
    while ((nl = buf.indexOf("\n")) >= 0) {
      const line = buf.slice(0, nl);
      buf = buf.slice(nl + 1);
      if (!line.trim()) continue;
      let req;
      try { req = JSON.parse(line); } catch { client.destroy(); return; }

      if (!authed) {
        const ok =
          req?.method === "broker.hello" && constTimeEqual(req?.params?.token, TOKEN);
        if (!ok) {
          console.log(`broker: REJECTED connection (bad token) id=${req?.id}`);
          client.write(`{"id":"${req?.id ?? "?"}","error":{"code":"unauthorized"}}\n`);
          client.destroy();
          return;
        }
        authed = true;
        client.write(`{"id":"${req.id}","result":{"ok":true}}\n`);
        continue;
      }

      if (!ALLOWED.has(req?.method)) {
        console.log(`broker: method_not_allowed ${req?.method} (logged, rejected)`);
        client.write(`{"id":"${req?.id ?? "?"}","error":{"code":"method_not_allowed"}}\n`);
        continue;
      }
      try {
        const clean = { ...req, params: sanitize(req.params) };
        console.log(
          `broker: -> ${req.method} state=${req.params?.state ?? "-"} seq=${clean.params.seq} pane=${PANE}`,
        );
        const resp = await forward(clean);
        if (resp) client.write(resp);
      } catch (e) {
        client.write(`{"id":"${req?.id ?? "?"}","error":{"code":"invalid","message":"${e.message}"}}\n`);
      }
    }
  });
});

const gw = discoverGateway();
server.listen(0, gw, () => {
  const { address, port } = server.address();
  console.log(`broker: listening on ${address}:${port} (pane ${PANE}, upstream ${SOCK})`);
});

let released = false;
function quiesce() {
  if (released) return;
  released = true;
  console.log("broker: SIGINT — quiescent shutdown: releasing agent upstream");
  sendUpstream({
    id: `broker-release:${Date.now()}`,
    method: "pane.release_agent",
    params: { pane_id: PANE, source: SOURCE, agent: AGENT, seq: Date.now() },
  });
  setTimeout(() => process.exit(0), 200);
}
process.on("SIGINT", quiesce);
process.on("SIGTERM", quiesce);
