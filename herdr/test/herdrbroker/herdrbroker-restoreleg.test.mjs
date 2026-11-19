import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { PANE, sleep, talk, startBroker, hello, report, awaitUpstream } from "./herdrbroker-fixture.mjs";
const BROKER_SRC = resolve(import.meta.dirname, "..", "..", "src", "herdr-broker", "herdr-broker.mjs");

test("tier controls: pause drops the restore leg's authority — after resume the metadata re-reports only after the next ACCEPTED state report", async () => {
  const dir = mkdtempSync(join(tmpdir(), "herdrbroker-"));
  try {
    const mod = await import(BROKER_SRC);
    const sessionsDir = join(dir, "repo", ".sandcastle", "pi-sessions");
    mkdirSync(sessionsDir, { recursive: true });
    const { broker, upstream, logLines, cleanup } = await startBroker(mod, {
      sessionsDir,
      containerIdPath: join(dir, "sandbox-id"),
      sessionPollMs: 30,
      containerRemovalPollMs: 0,
    });
    writeFileSync(join(dir, "sandbox-id"), "abcdef123456\n");
    writeFileSync(join(sessionsDir, "first.jsonl"), "{}\n");
    const metaFrames = () => upstream.seen.filter((f) => f.method === "pane.report_agent_session");
    try {
      await talk(broker.port, [hello(broker.token), report({ id: "a1", state: "working", seq: Date.now() * 1000 })], { expect: 2 });
      await awaitUpstream(upstream, 2);
      assert.equal(metaFrames().length, 1, "the accepted state report installed authority → metadata forwarded");
      broker.pause();
      writeFileSync(join(sessionsDir, "second.jsonl"), "{}\n");
      await sleep(120);
      assert.equal(metaFrames().length, 1, "while paused the restore leg stays off (the engage release dropped the resume command, §5.2/§5.3)");
      broker.resume();
      await sleep(120);
      assert.equal(metaFrames().length, 1, "resume alone must not re-report metadata — re-gated on pane authority");
      await talk(broker.port, [hello(broker.token), report({ id: "a2", state: "idle", seq: Date.now() * 1000 })], { expect: 2 });
      await awaitUpstream(upstream, 4);
      assert.ok(metaFrames().length >= 2, "the next accepted state report re-arms the restore leg");
      assert.match(metaFrames()[metaFrames().length - 1].params.agent_session_path, /second\.jsonl$/, "the re-report maps the newest observed session");
      assert.match(logLines.join("\n"), /broker tier PAUSED/, "the gate-off is loud");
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

test("restore leg: an accepted release clears the paneHeld latch — no metadata for a new session until the next accepted state report (#420)", async () => {
  const dir = mkdtempSync(join(tmpdir(), "herdrbroker-"));
  try {
    const mod = await import(BROKER_SRC);
    const sessionsDir = join(dir, "repo", ".sandcastle", "pi-sessions");
    mkdirSync(sessionsDir, { recursive: true });
    const { broker, upstream, logLines, cleanup } = await startBroker(mod, {
      sessionsDir,
      containerIdPath: join(dir, "sandbox-id"),
      sessionPollMs: 30,
      containerRemovalPollMs: 0,
    });
    writeFileSync(join(dir, "sandbox-id"), "abcdef123456\n");
    writeFileSync(join(sessionsDir, "first.jsonl"), "{}\n");
    const metaFrames = () => upstream.seen.filter((f) => f.method === "pane.report_agent_session");
    try {
      await talk(broker.port, [hello(broker.token), report({ id: "a1", state: "working", seq: Date.now() * 1000 })], { expect: 2 });
      await awaitUpstream(upstream, 2);
      assert.equal(metaFrames().length, 1, "the accepted state report installed authority → metadata forwarded");

      const rel = await talk(broker.port, [
        hello(broker.token),
        { id: "rel1", method: "pane.release_agent", params: { pane_id: PANE, seq: 1 } },
      ], { expect: 2 });
      assert.deepEqual(JSON.parse(rel.lines[1]), { id: "rel1", result: { ok: true } }, "the release is accepted upstream");
      await awaitUpstream(upstream, 3);

      writeFileSync(join(sessionsDir, "second.jsonl"), "{}\n");
      await sleep(150);
      assert.equal(metaFrames().length, 1, "no metadata after the release — the latch cleared, the restore leg is gated off");
      assert.match(logLines.join("\n"), /pane RELEASED upstream/, "the unlatch is loud");

      await talk(broker.port, [hello(broker.token), report({ id: "a2", state: "idle", seq: Date.now() * 1000 })], { expect: 2 });
      await awaitUpstream(upstream, 5);
      assert.ok(metaFrames().length >= 2, "the next accepted state report re-arms the restore leg");
      assert.match(metaFrames()[metaFrames().length - 1].params.agent_session_path, /second\.jsonl$/, "the re-report maps the newest session");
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

test("#530: a session poll over an unreadable sessions dir returns null every tick — the leg survives, and a dir created later is observed", async () => {
  const dir = mkdtempSync(join(tmpdir(), "herdrbroker-"));
  const sessionsDir = join(dir, "never-created", ".sandcastle", "pi-sessions");
  const logLines = [];
  const mod = await import(BROKER_SRC);
  const broker = await mod.startHerdrBroker({
    socketPath: join(dir, "herdr.sock"),
    paneId: PANE,
    sessionsDir,
    containerIdPath: join(dir, "sandbox-id"),
    sessionPollMs: 20,
    containerRemovalPollMs: 0,
    log: (line) => logLines.push(line),
  });
  assert.ok(broker, "broker must start with a socket path and a pane id");
  try {
    await sleep(80);
    assert.ok(
      !logLines.some((l) => l.includes("RESUME session observed")),
      `no session may be observed while the dir cannot be read (got: ${JSON.stringify(logLines)})`,
    );
    mkdirSync(sessionsDir, { recursive: true });
    writeFileSync(join(sessionsDir, "late.jsonl"), "{}\n");
    const deadline = Date.now() + 2000;
    while (!logLines.some((l) => l.includes("RESUME session observed")) && Date.now() < deadline) await sleep(10);
    assert.ok(
      logLines.some((l) => l.includes("RESUME session observed: late.jsonl")),
      `the same leg observes the session the moment the dir exists — the throwing ticks returned null and were swallowed (got: ${JSON.stringify(logLines)})`,
    );
  } finally {
    broker.stop();
    rmSync(dir, { recursive: true, force: true });
  }
});
