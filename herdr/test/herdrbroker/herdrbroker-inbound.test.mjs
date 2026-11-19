import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import net from "node:net";
import { sleep, startBroker, hello, report, awaitUpstream } from "./herdrbroker-fixture.mjs";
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
  const dir = mkdtempSync(join(tmpdir(), "herdrbroker-"));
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
  const dir = mkdtempSync(join(tmpdir(), "herdrbroker-"));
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

test("#302: the inbound buffer cap default stays pinned — the broker ships 1 MiB pre-auth inbound buffering", async () => {
  const dir = mkdtempSync(join(tmpdir(), "herdrbroker-"));
  try {
    const mod = await import(BROKER_SRC);
    assert.equal(mod.DEFAULT_MAX_BUFFER_BYTES, 1024 * 1024, "the broker's default cap on pre-auth inbound buffering is 1 MiB");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
