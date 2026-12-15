import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { PANE, SOURCE, AGENT, waitFor, talk, startHerdrbrokerFixture, hello, report, awaitUpstream, CLIENT_SEQ } from "./herdrbroker-fixture.mjs";
import { sockDir } from "../../../harness/lib/sockroot.mjs";
const BROKER_SRC = resolve(import.meta.dirname, "..", "..", "src", "herdr-broker", "herdr-broker.mjs");

test("end-to-end over loopback: hello admits the connection and the ack reaches the client verbatim", async () => {
  const dir = sockDir("herdrbroker-");
  try {
    const mod = await import(BROKER_SRC);
    const { broker, upstream, logLines, cleanup } = await startHerdrbrokerFixture(mod);
    try {
      const r = await talk(broker.port, [
        hello(broker.token),
        report({
          agent_session_path: "/host/repo/.sandcastle/pi-sessions/x.jsonl",
          resume_argv: ["docker", "exec", "-it"],
        }),
      ], { expect: 2 });
      assert.deepEqual(JSON.parse(r.lines[0]), { id: "h1", result: { ok: true } }, "hello ack");
      assert.deepEqual(JSON.parse(r.lines[1]), { id: "r1", result: { ok: true } }, "herdr's ack relayed verbatim");
      assert.equal(upstream.seen.length, 1, "exactly one frame forwarded upstream");
      assert.ok(logLines.some((l) => l.includes("connection authenticated")));
    } finally {
      broker.stop();
      cleanup();
      rmSync(dir, { recursive: true, force: true });
    }
  } catch (e) {
    rmSync(dir, { recursive: true, force: true });
    throw e;
  }
});

test("end-to-end over loopback: the forwarded frame is rewritten broker-side — identity forced, session fields stripped, seq rescaled, audit line emitted", async () => {
  const dir = sockDir("herdrbroker-");
  try {
    const mod = await import(BROKER_SRC);
    const { broker, upstream, logLines, cleanup } = await startHerdrbrokerFixture(mod);
    try {
      const r = await talk(broker.port, [
        hello(broker.token),
        report({
          agent_session_path: "/host/repo/.sandcastle/pi-sessions/x.jsonl",
          resume_argv: ["docker", "exec", "-it"],
        }),
      ], { expect: 2 });
      assert.equal(r.lines.length, 2);
      const fwd = upstream.seen[0];
      assert.equal(fwd.method, "pane.report_agent");
      assert.equal(fwd.params.pane_id, PANE, "pane forced");
      assert.equal(fwd.params.source, SOURCE, "source forced");
      assert.equal(fwd.params.agent, AGENT, "agent forced");
      assert.ok(!( "agent_session_path" in fwd.params), "session path stripped broker-side");
      assert.ok(!("resume_argv" in fwd.params), "resume_argv stripped broker-side");
      assert.equal(typeof fwd.params.seq, "number");
      assert.ok(fwd.params.seq > Date.now() - 60_000 && fwd.params.seq < 1e13, `seq rewritten to the broker's ms scale at forward time (got ${fwd.params.seq})`);
      assert.ok(logLines.some((l) => l.includes(`-> pane.report_agent state=working seq=${fwd.params.seq} pane=${PANE}`)), "every forward is logged (audit trail, spec §7)");
    } finally {
      broker.stop();
      cleanup();
      rmSync(dir, { recursive: true, force: true });
    }
  } catch (e) {
    rmSync(dir, { recursive: true, force: true });
    throw e;
  }
});

test("audit trail (spec §7, #68): every forward — state reports AND the restore leg's pane.report_agent_session — emits one line with method/state/seq/pane post-rewrite; every rejection emits kind+method; held frames emit", async () => {
  const dir = sockDir("herdrbroker-");
  try {
    const mod = await import(BROKER_SRC);
    const sessionsDir = join(dir, "repo", ".sandcastle", "pi-sessions");
    mkdirSync(sessionsDir, { recursive: true });
    const { broker, upstream, logLines, cleanup } = await startHerdrbrokerFixture(mod, {
      sessionsDir,
      containerIdPath: join(dir, "sandbox-id"),
      sessionPollMs: 30,
      containerRemovalPollMs: 0,
    });
    writeFileSync(join(dir, "sandbox-id"), "abcdef123456\n");
    writeFileSync(join(sessionsDir, "s1.jsonl"), "{}\n");
    try {
      await talk(broker.port, [hello(broker.token), report({ id: "a1", state: "working", seq: CLIENT_SEQ })], { expect: 2 });
      await awaitUpstream(upstream, 2);
      const forwards = logLines.filter((l) => l.startsWith("-> "));
      assert.ok(
        forwards.some((l) => l.startsWith("-> pane.report_agent ") && l.includes("state=working") && l.includes(`pane=${PANE}`)),
        "the state-report forward is audited with method/state/pane",
      );
      const metaLine = forwards.find((l) => l.startsWith("-> pane.report_agent_session "));
      assert.ok(metaLine, "the restore leg's session forward is audited by the same rule (every forward, §7)");
      assert.ok(/seq=\d+/.test(metaLine), "the audited forward carries its post-rewrite seq");
      assert.ok(metaLine.includes(`pane=${PANE}`), "the audited forward carries the pane");

      await talk(broker.port, [hello(broker.token), { id: "m1", method: "pane.clear_agent_authority", params: {} }], { expect: 2 });
      await talk(broker.port, [hello(broker.token), report({ id: "bs", state: "evil" })], { expect: 2 });
      assert.ok(logLines.some((l) => l.includes("REJECTED pane.clear_agent_authority (disallowed)")), "disallowed-method rejection audited");
      assert.ok(logLines.some((l) => l.includes('REJECTED pane.report_agent (invalid: bad state "evil")')), "bad-state rejection audited");

      broker.pause();
      await talk(broker.port, [hello(broker.token), report({ id: "h1", state: "idle", seq: CLIENT_SEQ })], { timeoutMs: 600, expect: 1 });
      assert.ok(
        await waitFor(() => logLines.some((l) => l.startsWith("HELD pane.report_agent "))),
        "held frames are audited",
      );
      broker.resume();
    } finally {
      broker.stop();
      cleanup();
      rmSync(dir, { recursive: true, force: true });
    }
  } catch (e) {
    rmSync(dir, { recursive: true, force: true });
    throw e;
  }
});

test("seq gate: consecutive forwards get strictly increasing ms-scale seqs (fork's *1000 seqs never survive)", async () => {
  const dir = sockDir("herdrbroker-");
  try {
    const mod = await import(BROKER_SRC);
    const { broker, upstream, cleanup } = await startHerdrbrokerFixture(mod);
    try {
      await talk(broker.port, [hello(broker.token), report({ id: "a" }), report({ id: "b" })], { expect: 3 });
      await awaitUpstream(upstream, 2);
      assert.equal(upstream.seen.length, 2);
      const [s1, s2] = [upstream.seen[0].params.seq, upstream.seen[1].params.seq];
      assert.ok(s2 > s1, "per-source seq must strictly increase (GT rule 3)");
      assert.ok(s1 < 1e13, `ms scale, not the fork's Date.now()*1000 (got ${s1})`);
    } finally {
      broker.stop();
      cleanup();
      rmSync(dir, { recursive: true, force: true });
    }
  } catch (e) {
    rmSync(dir, { recursive: true, force: true });
    throw e;
  }
});
