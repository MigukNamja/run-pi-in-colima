import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import net from "node:net";
import { PANE, SOURCE, AGENT, waitFor, talk, startBroker, hello, report } from "./herdrbroker-fixture.mjs";
const BROKER_SRC = resolve(import.meta.dirname, "..", "..", "src", "herdr-broker", "herdr-broker.mjs");

test("negatives: wrong token → unauthorized + close; a rogue greeting (no hello first) gets the same frame", async () => {
  const dir = mkdtempSync(join(tmpdir(), "herdrbroker-"));
  try {
    const mod = await import(BROKER_SRC);
    const { broker, upstream, logLines, cleanup } = await startBroker(mod);
    try {
      const wrong = await talk(broker.port, [hello("f".repeat(64)), report()]);
      assert.match(wrong.lines[0] ?? "", /unauthorized/, "bad token must get an unauthorized error frame");
      assert.equal(upstream.seen.length, 0, "nothing may be forwarded without auth");
      assert.ok(logLines.some((l) => l.includes("REJECTED connection (bad token)")), "bad-token logging unchanged");
      const rogue = await talk(broker.port, [report()]);
      assert.match(rogue.lines[0] ?? "", /unauthorized/, "non-hello first frame is a rogue client");
      assert.equal(upstream.seen.length, 0, "nothing may be forwarded without auth");
    } finally {
      cleanup();
      broker.stop();
      rmSync(dir, { recursive: true, force: true });
    }
  } catch (e) {
    rmSync(dir, { recursive: true, force: true });
    throw e;
  }
});

test("negatives: disallowed method → method_not_allowed, the connection survives and later allowed frames still forward", async () => {
  const dir = mkdtempSync(join(tmpdir(), "herdrbroker-"));
  try {
    const mod = await import(BROKER_SRC);
    const { broker, upstream, logLines, cleanup } = await startBroker(mod);
    try {
      const sock = net.createConnection({ host: "127.0.0.1", port: broker.port });
      await new Promise((r) => sock.on("connect", r));
      const lines = [];
      let buf = "";
      sock.on("data", (d) => {
        buf += d.toString();
        let nl;
        while ((nl = buf.indexOf("\n")) >= 0) {
          lines.push(buf.slice(0, nl));
          buf = buf.slice(nl + 1);
        }
      });
      sock.on("error", () => {});
      const send = (f) => sock.write(`${JSON.stringify(f)}\n`);
      send(hello(broker.token));
      await waitFor(() => lines.length >= 1);
      send({ id: "m1", method: "pane.clear_agent_authority", params: {} });
      await waitFor(() => lines.length >= 2);
      send(report({ id: "r9" }));
      await waitFor(() => lines.length >= 3);
      sock.destroy();
      assert.match(lines[0] ?? "", /"ok":true/, "hello ack");
      assert.match(lines[1] ?? "", /method_not_allowed/, "disallowed method rejected");
      assert.match(lines[2] ?? "", /"id":"r9"/, "the connection must survive a rejected frame");
      assert.equal(upstream.seen.length, 1, "only the allowed frame was forwarded");
      assert.ok(logLines.some((l) => l.includes("disallowed")));
    } finally {
      cleanup();
      broker.stop();
      rmSync(dir, { recursive: true, force: true });
    }
  } catch (e) {
    rmSync(dir, { recursive: true, force: true });
    throw e;
  }
});

test("negatives: bad state and missing state → invalid, rejected reports never reach herdr.sock", async () => {
  const dir = mkdtempSync(join(tmpdir(), "herdrbroker-"));
  try {
    const mod = await import(BROKER_SRC);
    const { broker, upstream, logLines, cleanup } = await startBroker(mod);
    try {
      const bad = await talk(broker.port, [hello(broker.token), report({ id: "bs", state: "evil" })], { expect: 2 });
      assert.match(bad.lines[1] ?? "", /"code":"invalid"/);
      assert.ok(logLines.some((l) => l.includes("bad state")), "bad-state rejection logged");
      const missing = await talk(
        broker.port,
        [hello(broker.token), { id: "ms", method: "pane.report_agent", params: { pane_id: PANE, source: SOURCE, agent: AGENT, seq: 1 } }],
        { expect: 2 },
      );
      assert.match(missing.lines[1] ?? "", /"code":"invalid"/);
      assert.equal(upstream.seen.length, 0, "rejected reports never reach herdr.sock");
    } finally {
      cleanup();
      broker.stop();
      rmSync(dir, { recursive: true, force: true });
    }
  } catch (e) {
    rmSync(dir, { recursive: true, force: true });
    throw e;
  }
});

test("#298: errorFrameLine is the one error-frame constructor — id passthrough, optional message, one wire line", async () => {
  const dir = mkdtempSync(join(tmpdir(), "herdrbroker-"));
  try {
    const mod = await import(BROKER_SRC);
    assert.deepEqual(JSON.parse(mod.errorFrameLine("m9", "cap_exceeded")), { id: "m9", error: { code: "cap_exceeded" } });
    assert.deepEqual(JSON.parse(mod.errorFrameLine(undefined, "upstream_timeout", "no reply")), {
      id: "?",
      error: { code: "upstream_timeout", message: "no reply" },
    });
    assert.ok(mod.errorFrameLine("x", "y").endsWith("\n"), "newline-terminated for the NDJSON relay");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
