import { test } from "node:test";
import assert from "node:assert/strict";
import { rmSync } from "node:fs";
import { join, resolve } from "node:path";
import net from "node:net";
import { EventEmitter } from "node:events";
import { sleep, startBroker, hello, report, awaitUpstream } from "./herdrbroker-fixture.mjs";
import { sockDir } from "../../../harness/lib/sockroot.mjs";
const BROKER_SRC = resolve(import.meta.dirname, "..", "..", "src", "herdr-broker", "herdr-broker.mjs");

function flood(port, totalBytes, { chunkSize = 16 * 1024, timeoutMs = 3000 } = {}) {
  return new Promise((res) => {
    const sock = net.createConnection({ host: "127.0.0.1", port });
    const lines = [];
    let buf = "";
    let done = false;
    const finish = (closedByServer) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      try {
        sock.destroy();
      } catch {
      }
      res({ lines, closedByServer });
    };
    const timer = setTimeout(() => finish(false), timeoutMs);
    timer.unref?.();
    sock.on("error", () => {});
    sock.on("data", (d) => {
      buf += d.toString();
      let nl;
      while ((nl = buf.indexOf("\n")) >= 0) {
        lines.push(buf.slice(0, nl));
        buf = buf.slice(nl + 1);
      }
    });
    sock.on("close", () => finish(true));
    sock.on("connect", () => {
      const chunk = Buffer.alloc(chunkSize, 0x78);
      let sent = 0;
      const pump = () => {
        while (sent < totalBytes && sock.write(chunk)) sent += chunkSize;
      };
      pump();
      sock.on("drain", pump);
    });
  });
}

test("#302: inbound buffer cap — a huge newline-less record is refused pre-auth with the cap named, before any frame or token exists", async () => {
  const dir = sockDir("herdrbroker-");
  try {
    const mod = await import(BROKER_SRC);
    const { broker, upstream, logLines, cleanup } = await startBroker(mod, { maxBufferBytes: 64 * 1024 });
    try {
      const r = await flood(broker.port, 512 * 1024);
      assert.equal(upstream.seen.length, 0, "nothing forwarded — the flood never became a frame");
      const capLine = r.lines.find((l) => l.includes("inbound_overflow"));
      assert.ok(capLine, "the refusal names the inbound buffer cap");
      assert.match(capLine, /inbound buffer exceeds 65536 bytes/, "the message names the enforced cap");
      assert.ok(r.closedByServer, "the over-cap connection is closed by the server");
      assert.ok(logLines.some((l) => l.includes("inbound buffer cap")), "the operator log names the refusal and the cap");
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

test("#302: inbound buffer cap bounds the unconsumed buffer, not total traffic — complete frames consumed as they arrive never trip it", async () => {
  const dir = sockDir("herdrbroker-");
  try {
    const mod = await import(BROKER_SRC);
    const { broker, upstream, cleanup } = await startBroker(mod, { maxBufferBytes: 1024 });
    try {
      const sock = net.createConnection({ host: "127.0.0.1", port: broker.port });
      const lines = [];
      let rbuf = "";
      sock.on("error", () => {});
      sock.on("data", (d) => {
        rbuf += d.toString();
        let nl;
        while ((nl = rbuf.indexOf("\n")) >= 0) {
          lines.push(rbuf.slice(0, nl));
          rbuf = rbuf.slice(nl + 1);
        }
      });
      await new Promise((res) => sock.on("connect", res));
      sock.write(`${JSON.stringify(hello(broker.token))}\n`);
      for (let i = 0; i < 20; i++) {
        await sleep(5);
        sock.write(`${JSON.stringify(report({ id: `s${i}` }))}\n`);
      }
      await awaitUpstream(upstream, 20);
      assert.equal(upstream.seen.length, 20, "every complete frame forwarded — the stream's total traffic dwarfs the 1 KiB cap");
      assert.ok(!sock.destroyed, "the connection survived — the cap bounds the unconsumed buffer, not the stream");
      sock.destroy();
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

test("#2019: a multi-byte character split across a TCP chunk boundary survives framing intact", async () => {
  const CONNECTION_SRC = resolve(import.meta.dirname, "..", "..", "src", "herdr-broker", "herdr-broker-connection.mjs");
  const mod = await import(CONNECTION_SRC);
  const lines = [];
  const helloLines = [];
  const ctx = {
    maxBufferBytes: 1024 * 1024,
    maxFramesPerConnection: 10,
    maxConnections: 4,
    connections: new Set(),
    log: () => {},
    rejectAndClose: () => {},
    handleHello: (line) => {
      helloLines.push(line);
      return true;
    },
    handleRequest: (line) => lines.push(line),
  };
  mod.attachConnectionHandler(ctx);
  const client = new EventEmitter();
  client.destroy = () => {};
  ctx.onConnection(client);
  const eAccent = Buffer.from("é", "utf8");
  const frame = Buffer.from(`${JSON.stringify(report({ pane_id: "pé-1" }))}\n`, "utf8");
  const split = frame.indexOf(eAccent) + 1;
  client.emit("data", Buffer.from(`${JSON.stringify(hello("tok"))}\n`, "utf8"));
  client.emit("data", frame.subarray(0, split));
  client.emit("data", frame.subarray(split));
  assert.equal(helloLines.length, 1, "the hello frame is consumed by the auth gate, not the request gate");
  assert.equal(lines.length, 1, "only the split report frame reaches the request gate, dispatched exactly once");
  assert.deepEqual(JSON.parse(lines[0]).params, { ...report({ pane_id: "pé-1" }).params }, "the multi-byte character straddling the chunk boundary is not lost");
  ctx.connections.forEach((c) => c.emit("close"));
});

test("#2019: the inbound buffer cap counts bytes, not UTF-16 code units", async () => {
  const CONNECTION_SRC = resolve(import.meta.dirname, "..", "..", "src", "herdr-broker", "herdr-broker-connection.mjs");
  const mod = await import(CONNECTION_SRC);
  const refusals = [];
  const ctx = {
    maxBufferBytes: 1024,
    maxFramesPerConnection: 10,
    maxConnections: 4,
    connections: new Set(),
    log: () => {},
    rejectAndClose: (client, kind, code) => refusals.push(code),
    handleHello: () => true,
    handleRequest: () => {},
  };
  mod.attachConnectionHandler(ctx);
  const client = new EventEmitter();
  client.destroy = () => {};
  ctx.onConnection(client);
  const cjk = "中".repeat(100);
  const chunk = Buffer.from(cjk, "utf8");
  assert.ok(chunk.length > 100 && chunk.length < 1024, "each chunk is 300 bytes — under the cap alone, over 100 code units");
  for (let i = 0; i < 4 && refusals.length === 0; i++) client.emit("data", chunk);
  assert.deepEqual(refusals, ["inbound_overflow"], "the 4th chunk pushes the unconsumed buffer to 1200 bytes — refused in bytes, not in 400 code units");
  ctx.connections.forEach((c) => c.emit("close"));
});

test("#302: the inbound buffer cap default stays pinned — the broker ships 1 MiB pre-auth inbound buffering", async () => {
  const dir = sockDir("herdrbroker-");
  try {
    const mod = await import(BROKER_SRC);
    assert.equal(mod.DEFAULT_MAX_BUFFER_BYTES, 1024 * 1024, "the broker's default cap on pre-auth inbound buffering is 1 MiB");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
