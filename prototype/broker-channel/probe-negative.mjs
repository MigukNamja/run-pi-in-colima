#!/usr/bin/env node
// PROTOTYPE (throwaway spike) — rogue client for the broker's negative tests.
// Usage: node probe-negative.mjs <host> <port> <case>
//   wrong-token : hello with a bad token            -> expect unauthorized + close
//   bad-method  : valid token, pane.clear_agent_authority -> expect method_not_allowed
//   bad-state   : valid token, report with state "evil"   -> expect invalid error

import net from "node:net";
import crypto from "node:crypto";

const [host, port, kase] = process.argv.slice(2);
const TOKEN = process.env.HERDR_BROKER_TOKEN; // the REAL token (wrong-token case mangles it)
const PANE = process.env.HERDR_PANE_ID;

function dial(frames, expectClose = false) {
  return new Promise((resolve) => {
    const s = net.createConnection({ host, port: Number(port) });
    let out = "";
    const done = (v) => { try { s.destroy(); } catch {} resolve(v); };
    s.on("error", (e) => done(`dial error: ${e.code}`));
    s.on("connect", () => frames.forEach((f) => s.write(`${JSON.stringify(f)}\n`)));
    s.on("data", (d) => { out += d.toString(); if (!expectClose) done(out.trim()); });
    s.on("close", () => done(out.trim() || "closed-without-response"));
    setTimeout(() => done(out.trim() || "timeout"), 3000).unref();
  });
}

const hello = (tok) => ({ id: "p1", method: "broker.hello", params: { token: tok, pane_hint: PANE } });

if (kase === "wrong-token") {
  const r = await dial([hello(crypto.randomBytes(32).toString("hex"))], true);
  console.log(`wrong-token   -> ${r}`);
  console.log(r.includes("unauthorized") ? "PASS (rejected)" : "FAIL (not rejected!)");
} else if (kase === "bad-method") {
  const r = await dial([
    hello(TOKEN),
    { id: "p2", method: "pane.clear_agent_authority", params: { pane_id: PANE } },
  ]);
  console.log(`bad-method    -> ${r}`);
  console.log(r.includes("method_not_allowed") ? "PASS (rejected)" : "FAIL (not rejected!)");
} else if (kase === "bad-state") {
  const r = await dial([
    hello(TOKEN),
    {
      id: "p3", method: "pane.report_agent",
      params: { pane_id: PANE, source: "rogue", agent: "evil", state: "evil", seq: 1 },
    },
  ]);
  console.log(`bad-state     -> ${r}`);
  console.log(r.includes("error") ? "PASS (rejected)" : "FAIL (not rejected!)");
} else {
  console.log("case must be wrong-token | bad-method | bad-state");
  process.exit(1);
}
