import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import net from "node:net";
import { talk, startBroker, hello, report } from "./herdrbroker-fixture.mjs";
const BROKER_SRC = resolve(import.meta.dirname, "..", "..", "src", "herdr-broker", "herdr-broker.mjs");

function lineExchange(port, payload) {
  return new Promise((res) => {
    const sock = net.createConnection({ host: "127.0.0.1", port });
    const lines = [];
    let buf = "";
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      try {
        sock.destroy();
      } catch {
      }
      res(lines);
    };
    const timer = setTimeout(finish, 2000);
    timer.unref?.();
    sock.on("connect", () => sock.write(payload));
    sock.on("data", (d) => {
      buf += d.toString();
      let nl;
      while ((nl = buf.indexOf("\n")) >= 0) {
        lines.push(buf.slice(0, nl));
        buf = buf.slice(nl + 1);
      }
      if (lines.length >= 1) finish();
    });
    sock.on("close", () => finish());
    sock.on("error", () => {});
  });
}

test("#118: an unparseable hello logs its rejection and relays an error frame before the destroy", async () => {
  const dir = mkdtempSync(join(tmpdir(), "herdrbroker-"));
  const mod = await import(BROKER_SRC);
  const { broker, upstream, logLines, cleanup } = await startBroker(mod, {});
  try {
    const garbageLog = await lineExchange(broker.port, "not json at all — just garbage\n");
    assert.equal(garbageLog.length, 1, "exactly one error frame — the refusal reaches the caller, never silence (#420)");
    assert.match(garbageLog[0] ?? "", /"id":"\?"/, "unparseable input carries no id — the frame answers with the placeholder id");
    assert.match(garbageLog[0] ?? "", /"code":"invalid"/, "an unparseable line relays the invalid code");
    assert.equal(upstream.seen.length, 0, "nothing may be forwarded without auth");
    assert.ok(
      logLines.some((l) => l.includes("REJECTED unparseable hello")),
      `the unparseable hello must produce a rejection log line like every other class (got: ${JSON.stringify(logLines)})`,
    );
    await talk(broker.port, [hello("f".repeat(64)), report()]);
    assert.ok(logLines.some((l) => l.includes("REJECTED connection (bad token)")), "bad-token logging unchanged");
    const rogue = await talk(broker.port, [report()]);
    assert.match(rogue.lines[0] ?? "", /unauthorized/, "rogue greeting still gets the unauthorized frame");
  } finally {
    cleanup();
    broker.stop();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("#530: an unparseable request frame after auth logs its own rejection class, answers invalid and closes the connection", async () => {
  const dir = mkdtempSync(join(tmpdir(), "herdrbroker-"));
  const mod = await import(BROKER_SRC);
  const { broker, upstream, logLines, cleanup } = await startBroker(mod, {});
  try {
    const outcome = await new Promise((res) => {
      const sock = net.createConnection({ host: "127.0.0.1", port: broker.port });
      const lines = [];
      let buf = "";
      sock.on("connect", () => {
        sock.write(`${JSON.stringify(hello(broker.token))}\n`);
        sock.write("not json at all — just garbage\n");
      });
      sock.on("data", (d) => {
        buf += d.toString();
        let nl;
        while ((nl = buf.indexOf("\n")) >= 0) {
          lines.push(buf.slice(0, nl));
          buf = buf.slice(nl + 1);
        }
      });
      sock.on("close", () => res({ lines }));
      sock.on("error", () => {});
    });
    assert.equal(outcome.lines.length, 2, "hello ack, then the refusal frame — the server closed the socket after it");
    assert.match(outcome.lines[0] ?? "", /"ok":true/, "the authenticated hello still acks");
    assert.match(outcome.lines[1] ?? "", /"id":"\?"/, "unparseable input carries no id — the frame answers with the placeholder id");
    assert.match(outcome.lines[1] ?? "", /"code":"invalid"/);
    assert.match(outcome.lines[1] ?? "", /frame is not a JSON line/, "the reason is the request-gate wording, distinct from the hello gate's");
    assert.equal(upstream.seen.length, 0, "garbage never reaches herdr.sock");
    assert.ok(
      logLines.some((l) => l.includes("REJECTED unparseable frame 1 — closing")),
      `the post-auth unparseable frame logs its own class with the request-frame number (got: ${JSON.stringify(logLines)})`,
    );
  } finally {
    cleanup();
    broker.stop();
    rmSync(dir, { recursive: true, force: true });
  }
});
