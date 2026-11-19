import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import net from "node:net";
import { PANE, CONTAINER, sleep, fakeUpstream, awaitFrames, startBroker, hello, report, isSessionFrame, connectAndReport } from "./herdrrestore-fixture.mjs";
const BROKER_SRC = resolve(import.meta.dirname, "..", "..", "src", "herdr-broker", "herdr-broker.mjs");

test("§4.4 degraded: missing sandbox id defers with a log line, then heals when the hook writes it", async () => {
  const modDir = mkdtempSync(join(tmpdir(), "herdrrestore-"));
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
  const dir = mkdtempSync(join(tmpdir(), "herdrrestore-"));
  const sockPath = join(dir, "herdr.sock");
  const upstream = await fakeUpstream(sockPath);
  const logLines = [];
  const foreignSessionsDir = join(dir, "elsewhere");
  mkdirSync(foreignSessionsDir, { recursive: true });
  writeFileSync(join(foreignSessionsDir, "first.jsonl"), "{}\n");
  try {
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

test("§4.5 posture: the resume leg is off without metadata (herdr restores a plain shell), never a crash", async () => {
  const mod = await import(BROKER_SRC);
  const dir = mkdtempSync(join(tmpdir(), "herdrrestore-"));
  const sockPath = join(dir, "herdr.sock");
  const upstream = await fakeUpstream(sockPath);
  const logLines = [];
  try {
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
