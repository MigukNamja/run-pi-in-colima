import { test } from "node:test";
import assert from "node:assert/strict";
import { domainTimeoutSecs } from "../domainslib/runone.mjs";
import { runVerdictOutcome } from "../domainslib/outcomes.mjs";

const WHOLE_TREE_GATE_SECS = 900;
const MEASURED_HOST_SECS = 266;

test("#1234 the default domain deadline clears the measured host cost and stays inside the whole-tree gate", () => {
  const secs = domainTimeoutSecs({});
  assert.ok(secs >= MEASURED_HOST_SECS * 1.5, `${secs}s leaves the host domain under 1.5x headroom`);
  assert.ok(secs <= WHOLE_TREE_GATE_SECS, `${secs}s outlives the whole-tree gate`);
  assert.equal(domainTimeoutSecs({ VERIFY_DOMAIN_TIMEOUT_SECS: "7" }), 7);
});

test("#1234 every domain verdict prints its duration", () => {
  const out = [];
  process.stdout.write = (chunk) => (out.push(String(chunk)), true);
  try {
    runVerdictOutcome(process.cwd(), "host", { command: "x", tap: false }, "", { status: 0, logPath: "", elapsedSecs: 123 });
    runVerdictOutcome(process.cwd(), "afk-run", { command: "x", tap: false }, "", { status: 0, logPath: "", exceeded: { timeoutSecs: 5 }, elapsedSecs: 5 });
  } finally {
    const real = process.stdout.write;
    process.stdout.write = real;
  }
  const text = out.join("");
  assert.match(text, /duration host — 123s\n/);
  assert.match(text, /duration afk-run — 5s\n/);
});
