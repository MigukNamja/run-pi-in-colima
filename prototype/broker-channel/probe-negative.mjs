#!/usr/bin/env node
// PROTOTYPE (throwaway spike) — rogue client for the broker's negative tests.
// Usage: node probe-negative.mjs <host> <port> <case>
//   wrong-token : hello with a bad token            -> expect unauthorized + close
//   bad-method  : valid token, pane.clear_agent_authority -> expect method_not_allowed
//   bad-state   : valid token, report with state "evil"   -> expect invalid error
//
// v3 lesson: the first response on the wire is the HELLO ack, not the verdict —
// read until a response whose id matches the REQUEST arrives, then judge.

import net from "node:net";
import crypto from "node:crypto";

const [host, port, kase] = process.argv.slice(2);
const TOKEN = process.env.HERDR_BROKER_TOKEN; // the REAL token (wrong-token case mangles it)
const PANE = process.env.HERDR_PANE_ID;

function dial(frames, requestId, expectClose = false) {
  return new Promise((resolve) => {
    const s = net.createConnection({ host, port: Number(port) });
    let buf = "";
    const done = (v) => { try { s.destroy(); } catch {} resolve(v); };
    s.on("error", (e) => done(`dial error: ${e.code}`));
    s.on("connect", () => frames.forEach((f) => s.write(`${JSON.stringify(f)}\n`)));
    s.on("data", (d) => {
      buf += d.toString();
      for (const line of buf.split("\n")) {
        if (!line.trim()) continue;
        try {
          const msg = JSON.parse(line);
          if (msg.id === requestId) return done(line);
        } catch { /* partial line */ }
      }
    });
    s.on("close", () => done(buf.trim() || "closed-without-response"));
    setTimeout(() => done(buf.trim() || "timeout"), 3000).unref();
    if (expectClose) s.end(); // server closes after rejecting the hello; signal half-close
  });
}

const hello = (tok) => ({ id: "p1", method: "broker.hello", params: { token: tok, pane_hint: PANE } });

if (kase === "wrong-token") {
  const r = await dial([hello(crypto.randomBytes(32).toString("hex"))], "p1", true);
  console.log(`wrong-token   -> ${r}`);
  console.log(r.includes("unauthorized") ? "PASS (rejected)" : "FAIL (not rejected!)");
} else if (kase === "bad-method") {
  const r = await dial([
    hello(TOKEN),
    { id: "p2", method: "pane.clear_agent_authority", params: { pane_id: PANE } },
  ], "p2");
  console.log(`bad-method    -> ${r}`);
  console.log(r.includes("method_not_allowed") ? "PASS (rejected)" : "FAIL (not rejected!)");
} else if (kase === "bad-state") {
  const r = await dial([
    hello(TOKEN),
    {
      id: "p3", method: "pane.report_agent",
      params: { pane_id: PANE, source: "rogue", agent: "evil", state: "evil", seq: 1 },
    },
  ], "p3");
  console.log(`bad-state     -> ${r}`);
  console.log(r.includes("error") ? "PASS (rejected)" : "FAIL (not rejected!)");
} else {
  console.log("case must be wrong-token | bad-method | bad-state");
  process.exit(1);
}
