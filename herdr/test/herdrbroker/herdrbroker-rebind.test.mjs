import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import net from "node:net";
import { PANE, sleep, talk, startBroker, hello, report, awaitUpstream } from "./herdrbroker-fixture.mjs";
const BROKER_SRC = resolve(import.meta.dirname, "..", "..", "src", "herdr-broker", "herdr-broker.mjs");

test("engage signal #1 wiring: the onUpstreamFailure hook fires with the dial error when a forward fails", async () => {
  const dir = mkdtempSync(join(tmpdir(), "herdrbroker-"));
  try {
    const mod = await import(BROKER_SRC);
    const failures = [];
    const logLines = [];
    const broker = await mod.startHerdrBroker({
      socketPath: join(dir, "does-not-exist.sock"),
      paneId: PANE,
      onUpstreamFailure: (code) => failures.push(code),
      log: (l) => logLines.push(l),
    });
    assert.ok(broker);
    try {
      await talk(broker.port, [hello(broker.token), report({ id: "f1" })], { timeoutMs: 800, expect: 2 });
      await sleep(150);
      assert.equal(failures.length, 1, "the hook fires for the failed forward");
      assert.match(String(failures[0]), /ENOENT|ECONNREFUSED|EACCES/, "the hook carries the dial error code (the ladder hangs off this, §5.2)");
    } finally {
      broker.stop();
      rmSync(dir, { recursive: true, force: true });
    }
  } catch (e) {
    rmSync(dir, { recursive: true, force: true });
    throw e;
  }
});

test("recovery rebind (§5.4): isListening tracks the listener; rebind restores the EXACT port the fork dials and serves again", async () => {
  const dir = mkdtempSync(join(tmpdir(), "herdrbroker-"));
  try {
    const mod = await import(BROKER_SRC);
    const { broker, upstream, cleanup } = await startBroker(mod);
    try {
      assert.equal(broker.isListening(), true, "listening right after start");
      assert.equal(await broker.rebind(), true, "rebind while listening is a no-op");
      const baked = broker.port;
      broker.stop();
      assert.equal(broker.isListening(), false);
      let refused = false;
      for (let i = 0; i < 20 && !refused; i++) {
        await sleep(50);
        await new Promise((res) => {
          const s = net.createConnection({ host: "127.0.0.1", port: baked });
          s.on("error", (e) => {
            if (e.code === "ECONNREFUSED") refused = true;
            res();
          });
          s.on("connect", () => {
            s.destroy();
            res();
          });
        });
      }
      assert.ok(refused, "the down state is real before the rebind");
      assert.equal(await broker.rebind(), true, "rebind succeeds");
      assert.equal(broker.port, baked, "the rebind must restore the EXACT port the fork dials — a fresh ephemeral port strands the channel (prototype v4 failure, v6 fix)");
      assert.equal(broker.isListening(), true);
      const r = await talk(broker.port, [hello(broker.token), report({ id: "rb1" })], { expect: 2 });
      assert.match(r.lines[0] ?? "", /"ok":true/, "hello authenticates on the rebound listener");
      await awaitUpstream(upstream, 1);
      assert.equal(upstream.seen.length, 1, "the rebound broker forwards again");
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

test("bind is always 127.0.0.1 ephemeral; stop() releases the listener", async () => {
  const dir = mkdtempSync(join(tmpdir(), "herdrbroker-"));
  try {
    const mod = await import(BROKER_SRC);
    const { broker, cleanup } = await startBroker(mod);
    assert.equal(broker.port > 0, true);
    assert.match(broker.addr, /^192\.168\.5\.2:\d+$/, "the container dial addr is the gateway + the bound ephemeral port");
    broker.stop();
    cleanup();
    let refused = false;
    for (let i = 0; i < 20 && !refused; i++) {
      await sleep(50);
      await new Promise((res) => {
        const s = net.createConnection({ host: "127.0.0.1", port: broker.port });
        s.on("error", (e) => {
          if (e.code === "ECONNREFUSED") refused = true;
          res();
        });
        s.on("connect", () => {
          s.destroy();
          res();
        });
      });
    }
    assert.ok(refused, "after stop() the port must be released");
    rmSync(dir, { recursive: true, force: true });
  } catch (e) {
    rmSync(dir, { recursive: true, force: true });
    throw e;
  }
});
