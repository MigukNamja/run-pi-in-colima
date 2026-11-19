import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import net from "node:net";
import { sleep, waitFor, talk, startBroker, hello, report, awaitUpstream } from "./herdrbroker-fixture.mjs";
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
  const dir = mkdtempSync(join(tmpdir(), "herdrbroker-"));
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

test("concurrent-connection cap: the overflow socket gets a cap_exceeded frame before the close", async () => {
  const dir = mkdtempSync(join(tmpdir(), "herdrbroker-"));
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
  const dir = mkdtempSync(join(tmpdir(), "herdrbroker-"));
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
