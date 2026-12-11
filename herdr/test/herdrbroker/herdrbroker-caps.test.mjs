import { test } from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { rmSync } from "node:fs";
import { join, resolve } from "node:path";
import net from "node:net";
import { attachAuth } from "../../src/herdr-broker/herdr-broker-auth.mjs";
import { attachConnectionHandler } from "../../src/herdr-broker/herdr-broker-connection.mjs";
import { sleep, waitFor, talk, startBroker, hello, report, awaitUpstream } from "./herdrbroker-fixture.mjs";
import { sockDir } from "../../../harness/lib/sockroot.mjs";
const BROKER_SRC = resolve(import.meta.dirname, "..", "..", "src", "herdr-broker", "herdr-broker.mjs");

function collectClient(port) {
  const s = net.createConnection({ host: "127.0.0.1", port });
  s.lines = [];
  let buf = "";
  s.on("data", (d) => {
    buf += d.toString();
    let nl;
    while ((nl = buf.indexOf("\n")) >= 0) {
      s.lines.push(buf.slice(0, nl));
      buf = buf.slice(nl + 1);
    }
  });
  s.on("error", () => {});
  return s;
}

test("per-connection frame cap: excess frames get cap_exceeded and the connection is closed", async () => {
  const dir = sockDir("herdrbroker-");
  try {
    const mod = await import(BROKER_SRC);
    const { broker, upstream, logLines, cleanup } = await startBroker(mod, { maxFramesPerConnection: 3 });
    try {
      const frames = [hello(broker.token)];
      for (let i = 0; i < 5; i++) frames.push(report({ id: `f${i}` }));
      const r = await talk(broker.port, frames);
      await awaitUpstream(upstream, 3);
      assert.equal(upstream.seen.length, 3, "only the capped number of frames forwarded");
      const capLine = r.lines.find((l) => l.includes("cap_exceeded"));
      assert.ok(capLine, "cap_exceeded error frame sent");
      assert.ok(r.closedByServer, "the capped connection is closed by the server");
      assert.ok(logLines.some((l) => l.includes("per-connection cap")));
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

function capConnection(maxFramesPerConnection) {
  const writes = [];
  const ctx = {
    log: () => {},
    token: "t",
    maxBufferBytes: 1024 * 1024,
    maxFramesPerConnection,
    maxConnections: 4,
    connections: new Set(),
    handleRequest: () => {},
  };
  attachAuth(ctx);
  attachConnectionHandler(ctx);
  const client = new EventEmitter();
  client.destroyed = false;
  client.write = (line) => writes.push(line);
  client.destroy = () => { client.destroyed = true; };
  ctx.onConnection(client);
  return { client, writes };
}

const refusals = (writes) => writes.filter((w) => w.includes("cap_exceeded")).length;

test("#1754: the frame cap refusal flushes before the close and latches — one refusal, never a same-tick destroy", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { client, writes } = capConnection(1);
  client.emit("data", Buffer.from(`${JSON.stringify(hello("t"))}\n{"a":1}\n{"b":2}\n{"c":3}\n`));
  assert.equal(refusals(writes), 1, "the excess lines after the trip are dropped, not refused again");
  assert.equal(client.destroyed, false, "the close waits for the flush window — the cap path never destroys on the same tick");
  client.emit("data", Buffer.from(`{"d":4}\n`));
  assert.equal(refusals(writes), 1, "a chunk inside the flush window is dropped");
  t.mock.timers.tick(2_000);
  assert.equal(client.destroyed, true, "the flush window's close still lands");
});

test("concurrent-connection cap: the overflow socket gets a cap_exceeded frame before the close", async () => {
  const dir = sockDir("herdrbroker-");
  try {
    const mod = await import(BROKER_SRC);
    const { broker, logLines, cleanup } = await startBroker(mod, { maxConnections: 2 });
    const sockets = [];
    try {
      for (let i = 0; i < 3; i++) sockets.push(collectClient(broker.port));
      await waitFor(() => {
        const refused = sockets.find((s) => s.lines.some((l) => l.includes("cap_exceeded")));
        return refused && (refused.destroyed || refused.readyState !== "open");
      });
      const refused = sockets.find((s) => s.lines.some((l) => l.includes("cap_exceeded")));
      assert.ok(refused, "the overflow connection gets an error frame — never silence (#420)");
      assert.match(refused.lines[0] ?? "", /concurrent-connection cap \(2\)/, "the frame names the enforced cap");
      assert.ok(refused.destroyed || refused.readyState !== "open", "the overflow connection is closed after its refusal");
      assert.ok(logLines.some((l) => l.includes("concurrent-connection cap")));
    } finally {
      for (const s of sockets) s.destroy();
      broker.stop();
      cleanup();
      rmSync(dir, { recursive: true, force: true });
    }
  } catch (e) {
    rmSync(dir, { recursive: true, force: true });
    throw e;
  }
});

test("concurrent-connection cap: closing a client frees its slot for the next connection", async () => {
  const dir = sockDir("herdrbroker-");
  try {
    const mod = await import(BROKER_SRC);
    const { broker, cleanup } = await startBroker(mod, { maxConnections: 2 });
    const sockets = [];
    try {
      for (let i = 0; i < 2; i++) sockets.push(collectClient(broker.port));
      sockets[0].destroy();
      await sleep(80);
      const freed = collectClient(broker.port);
      sockets.push(freed);
      await sleep(80);
      assert.equal(freed.readyState, "open", "closing a client frees its slot for the next connection");
      assert.ok(!freed.lines.some((l) => l.includes("cap_exceeded")), "the admitted connection is served, never refused");
    } finally {
      for (const s of sockets) s.destroy();
      broker.stop();
      cleanup();
      rmSync(dir, { recursive: true, force: true });
    }
  } catch (e) {
    rmSync(dir, { recursive: true, force: true });
    throw e;
  }
});
