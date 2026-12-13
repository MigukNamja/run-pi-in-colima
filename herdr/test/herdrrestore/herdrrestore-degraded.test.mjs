import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import net from "node:net";
import { PANE, CONTAINER, sleep, fakeUpstream, awaitFrames, startBroker, hello, report, isSessionFrame, connectAndReport } from "./herdrrestore-fixture.mjs";
import { sockDir } from "../../../harness/lib/sockroot.mjs";
const BROKER_SRC = resolve(import.meta.dirname, "..", "..", "src", "herdr-broker", "herdr-broker.mjs");

test("§4.4 degraded: missing sandbox id defers with a log line, then heals when the hook writes it", async () => {
  const modDir = sockDir("herdrrestore-");
  const mod = await import(BROKER_SRC);
  const ctx = await startBroker(mod, { hostDir: undefined });
  try {
    writeFileSync(join(ctx.sessionsDir, "first.jsonl"), "{}\n");
    const sock = await connectAndReport(ctx);
    await sleep(300);
    assert.equal(ctx.upstream.seen.filter(isSessionFrame).length, 0, "no container id → no host-typed docker target → no metadata");
    assert.match(ctx.logLines.join("\n"), /RESUME DEGRADED: sandbox id file missing\/invalid/, "the degrade is loud");
    writeFileSync(ctx.containerIdPath, `${CONTAINER}\n`);
    const [healed] = await awaitFrames(ctx.upstream.seen, isSessionFrame, { timeoutMs: 3000 });
    assert.ok(healed, "the leg self-heals once the id exists (pending, not failed)");
    sock.destroy();
  } finally {
    ctx.broker?.stop?.();
    ctx.cleanup();
    rmSync(ctx.dir, { recursive: true, force: true });
    rmSync(modDir, { recursive: true, force: true });
  }
});

test("§4.4 degraded: a broken prefix rewrite disables the leg at startup, log line, relay unaffected", async () => {
  const mod = await import(BROKER_SRC);
  const dir = sockDir("herdrrestore-");
  const sockPath = join(dir, "herdr.sock");
  const upstream = await fakeUpstream(sockPath);
  const foreignSessionsDir = join(dir, "elsewhere");
  mkdirSync(foreignSessionsDir, { recursive: true });
  writeFileSync(join(foreignSessionsDir, "first.jsonl"), "{}\n");
  try {
    const logLines = [];
    const broker = await mod.startHerdrBroker({
      socketPath: sockPath,
      paneId: PANE,
      sessionsDir: foreignSessionsDir,
      containerIdPath: join(dir, "sandbox-id"),
      sessionPollMs: 30,
      log: (l) => logLines.push(l),
    });
    assert.ok(broker);
    const sock = net.createConnection({ host: "127.0.0.1", port: broker.port });
    await new Promise((res) => {
      sock.on("connect", () => {
        sock.write(`${JSON.stringify(hello(broker.token))}\n`);
        sock.write(`${JSON.stringify(report({ state: "working", seq: Date.now() * 1000 }))}\n`);
      });
      sock.on("error", () => {});
      sock.on("data", () => res());
      setTimeout(res, 1500);
    });
    await sleep(250);
    assert.equal(upstream.seen.filter(isSessionFrame).length, 0, "no metadata when the prefix rewrite cannot hold");
    assert.ok(upstream.seen.some((f) => f.method === "pane.report_agent"), "the state relay itself is unaffected");
    assert.match(logLines.join("\n"), /RESUME DEGRADED: session prefix rewrite does not hold/, "startup degrade is loud");
    sock.destroy();
    broker.stop();
  } finally {
    upstream.server.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("#1755: a session that degrades does not displace the reported one — looking at the newest again reports nothing, and the next session still reports", async () => {
  const mod = await import(BROKER_SRC);
  const ctx = await startBroker(mod, { hostDir: CONTAINER });
  try {
    writeFileSync(join(ctx.sessionsDir, "good.jsonl"), "{}\n");
    const sock = await connectAndReport(ctx);
    const [first] = await awaitFrames(ctx.upstream.seen, isSessionFrame, { timeoutMs: 3000 });
    assert.ok(first, "the mappable session reports");
    writeFileSync(join(ctx.sessionsDir, "bad name.jsonl"), "{}\n");
    const [degraded] = await awaitFrames(ctx.logLines, (line) => /RESUME DEGRADED: unsafe session file name/.test(line), { timeoutMs: 3000 });
    assert.ok(degraded, "the unsafe session file name degrades loudly");
    assert.equal(ctx.upstream.seen.filter(isSessionFrame).length, 1, "the degrade sends no report");
    const observedGood = (line) => /RESUME session observed: good\.jsonl/.test(line);
    const observedGoodCount = () => ctx.logLines.filter(observedGood).length;
    const seenBefore = observedGoodCount();
    writeFileSync(join(ctx.sessionsDir, "good.jsonl"), "{}\n");
    const [reread] = await awaitFrames(ctx.logLines, (line) => observedGood(line) && observedGoodCount() > seenBefore, { timeoutMs: 3000 });
    assert.ok(reread, "the good session is the newest again, so the leg looks at it a second time");
    writeFileSync(join(ctx.sessionsDir, "next.jsonl"), "{}\n");
    const [next] = await awaitFrames(
      ctx.upstream.seen,
      (f) => isSessionFrame(f) && f.params.agent_session_path.endsWith("/next.jsonl"),
      { timeoutMs: 3000 },
    );
    assert.ok(next, "the leg keeps reporting the session that becomes newest after a degrade");
    assert.deepEqual(
      ctx.upstream.seen.filter(isSessionFrame).map((f) => f.params.agent_session_path.split("/").pop()),
      ["good.jsonl", "next.jsonl"],
      "looking at the good session a second time reports nothing: the degrade did not displace the session that reported",
    );
    assert.equal(
      ctx.logLines.filter((line) => line.startsWith("RESUME DEGRADED")).length,
      1,
      "the session that cannot report is re-evaluated silently: one degrade line, not one per session poll",
    );
    sock.destroy();
  } finally {
    ctx.broker?.stop?.();
    ctx.cleanup();
    rmSync(ctx.dir, { recursive: true, force: true });
  }
});

test("§4.5 posture: the resume leg is off without metadata (herdr restores a plain shell), never a crash", async () => {
  const mod = await import(BROKER_SRC);
  const dir = sockDir("herdrrestore-");
  const sockPath = join(dir, "herdr.sock");
  const upstream = await fakeUpstream(sockPath);
  try {
    const logLines = [];
    const broker = await mod.startHerdrBroker({
      socketPath: sockPath,
      paneId: PANE,
      log: (l) => logLines.push(l),
    });
    assert.ok(broker);
    const sock = net.createConnection({ host: "127.0.0.1", port: broker.port });
    await new Promise((res) => {
      sock.on("connect", () => {
        sock.write(`${JSON.stringify(hello(broker.token))}\n`);
        sock.write(`${JSON.stringify(report({ state: "working", seq: Date.now() * 1000 }))}\n`);
      });
      sock.on("error", () => {});
      sock.on("data", () => res());
      setTimeout(res, 1500);
    });
    await sleep(200);
    assert.equal(upstream.seen.filter(isSessionFrame).length, 0);
    assert.ok(upstream.seen.some((f) => f.method === "pane.report_agent"));
    assert.match(logLines.join("\n"), /RESUME OFF: no session\/container metadata configured/, "the off posture is declared, not silent");
    sock.destroy();
    broker.stop();
  } finally {
    upstream.server.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
