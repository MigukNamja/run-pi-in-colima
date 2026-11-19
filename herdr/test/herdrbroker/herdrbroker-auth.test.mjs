import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { PANE, SOURCE, AGENT, report } from "./herdrbroker-fixture.mjs";
const BROKER_SRC = resolve(import.meta.dirname, "..", "..", "src", "herdr-broker", "herdr-broker.mjs");

test("token: 256 random bits per call, never reused", async () => {
  const dir = mkdtempSync(join(tmpdir(), "herdrbroker-"));
  try {
    const mod = await import(BROKER_SRC);
    const t1 = mod.generateToken();
    const t2 = mod.generateToken();
    assert.match(t1, /^[0-9a-f]{64}$/, "256-bit hex token");
    assert.notEqual(t1, t2, "tokens must be fresh per call (rotation is structural, spec §3.3)");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("constant-time compare: equal passes, mismatch fails, length skew burns the same work and fails", async () => {
  const dir = mkdtempSync(join(tmpdir(), "herdrbroker-"));
  try {
    const mod = await import(BROKER_SRC);
    assert.equal(mod.constantTimeEqual("abc", "abc"), true);
    assert.equal(mod.constantTimeEqual("abc", "abd"), false);
    assert.equal(mod.constantTimeEqual("abc", "abcdef"), false, "length mismatch must not throw");
    assert.equal(mod.constantTimeEqual(undefined, "abc"), false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("sanitizer: forced rewrite of pane/source/agent/seq regardless of frame contents", async () => {
  const dir = mkdtempSync(join(tmpdir(), "herdrbroker-"));
  try {
    const mod = await import(BROKER_SRC);
    const r = mod.sanitizeReport(report({ message: "hi" }).params, {
      paneId: PANE,
      source: SOURCE,
      agent: AGENT,
      nextSeq: () => 12345,
      requireState: true,
    });
    assert.ok(r.ok);
    assert.equal(r.params.pane_id, PANE, "forged pane must be rewritten");
    assert.equal(r.params.source, SOURCE, "forged source must be rewritten");
    assert.equal(r.params.agent, AGENT, "forged agent must be rewritten");
    assert.equal(r.params.seq, 12345, "forged seq must be rewritten");
    assert.equal(r.params.state, "working", "state passes the enum");
    assert.equal(r.params.message, "hi", "message passes through");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("sanitizer: double strip — session/resume metadata cannot cross the broker (broker side)", async () => {
  const dir = mkdtempSync(join(tmpdir(), "herdrbroker-"));
  try {
    const mod = await import(BROKER_SRC);
    const r = mod.sanitizeReport(
      report({
        agent_session_id: "sid",
        agent_session_path: "/host/repo/.sandcastle/pi-sessions/x.jsonl",
        resume_argv: ["docker", "exec"],
      }).params,
      { paneId: PANE, source: SOURCE, agent: AGENT, nextSeq: () => 1, requireState: true },
    );
    assert.ok(r.ok);
    for (const key of mod.STRIPPED_KEYS) {
      assert.ok(!(key in r.params), `${key} must be stripped broker-side (spec §3.5 double strip)`);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("sanitizer: state-enum validation — every enum state passes, junk is refused, report frames require state", async () => {
  const dir = mkdtempSync(join(tmpdir(), "herdrbroker-"));
  try {
    const mod = await import(BROKER_SRC);
    const ctx = { paneId: PANE, source: SOURCE, agent: AGENT, nextSeq: () => 1, requireState: true };
    for (const state of ["idle", "working", "blocked", "unknown"]) {
      const r = mod.sanitizeReport(report({ state }).params, ctx);
      assert.ok(r.ok, `state ${state} must pass the enum`);
    }
    const bad = mod.sanitizeReport(report({ state: "evil" }).params, ctx);
    assert.equal(bad.ok, false, "junk state must be refused");
    const missing = mod.sanitizeReport({ pane_id: PANE, source: SOURCE, agent: AGENT, seq: 1 }, ctx);
    assert.equal(missing.ok, false, "report frame without state must be refused");
    const rel = mod.sanitizeReport({ pane_id: PANE, source: SOURCE, agent: AGENT, seq: 1 }, {
      paneId: PANE, source: SOURCE, agent: AGENT, nextSeq: () => 1, requireState: false,
    });
    assert.ok(rel.ok, "release frame without state is admissible");
    assert.equal(mod.sanitizeReport("junk", ctx).ok, false, "non-object params refused");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("allowlist: exactly pane.report_agent + pane.release_agent", async () => {
  const dir = mkdtempSync(join(tmpdir(), "herdrbroker-"));
  try {
    const mod = await import(BROKER_SRC);
    assert.deepEqual([...mod.ALLOWED_METHODS].sort(), ["pane.release_agent", "pane.report_agent"]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("fail-closed: missing socket path or pane id → no broker, nothing listening", async () => {
  const dir = mkdtempSync(join(tmpdir(), "herdrbroker-"));
  try {
    const mod = await import(BROKER_SRC);
    const logs = [];
    const gone1 = await mod.startHerdrBroker({ socketPath: "", paneId: PANE, log: (l) => logs.push(l) });
    assert.equal(gone1, undefined, "no HERDR_SOCKET_PATH → broker does not start (spec §3.2)");
    const gone2 = await mod.startHerdrBroker({ socketPath: join(dir, "x.sock"), paneId: "", log: (l) => logs.push(l) });
    assert.equal(gone2, undefined, "no pane id → broker does not start");
    assert.ok(logs.some((l) => l.includes("FAIL CLOSED")), "fail-closed must be a loud log line");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
