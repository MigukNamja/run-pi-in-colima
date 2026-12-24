import { test } from "node:test";
import assert from "node:assert/strict";
import { rmSync } from "node:fs";
import { join, resolve } from "node:path";
import net from "node:net";
import { PANE, SOURCE, AGENT, waitFor, talk, startHerdrbrokerFixture, hello, report } from "./herdrbroker-fixture.mjs";
import { sockDir } from "../../../harness/lib/sockroot.mjs";
const BROKER_SRC = resolve(import.meta.dirname, "..", "..", "src", "herdr-broker", "herdr-broker.mjs");

test("negatives: wrong token → unauthorized + close; a rogue greeting (no hello first) gets the same frame", async () => {
  const dir = sockDir("herdrbroker-");
  try {
    const mod = await import(BROKER_SRC);
    const { broker, upstream, logLines, cleanup } = await startHerdrbrokerFixture(mod);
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
  const dir = sockDir("herdrbroker-");
  try {
    const mod = await import(BROKER_SRC);
    const { broker, upstream, logLines, cleanup } = await startHerdrbrokerFixture(mod);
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
  const dir = sockDir("herdrbroker-");
  try {
    const mod = await import(BROKER_SRC);
    const { broker, upstream, logLines, cleanup } = await startHerdrbrokerFixture(mod);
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
  try {
    const mod = await import(BROKER_SRC);
    assert.deepEqual(JSON.parse(mod.errorFrameLine("m9", "cap_exceeded")), { id: "m9", error: { code: "cap_exceeded" } });
    assert.deepEqual(JSON.parse(mod.errorFrameLine(undefined, "upstream_timeout", "no reply")), {
      id: "?",
      error: { code: "upstream_timeout", message: "no reply" },
    });
    assert.ok(mod.errorFrameLine("x", "y").endsWith("\n"), "newline-terminated for the NDJSON relay");
  } finally {
  }
});

test("#2210: a malformed frame id degrades — pre-auth bad-token and post-auth disallowed-method both reply instead of throwing", async () => {
  const dir = sockDir("herdrbroker-");
  try {
    const mod = await import(BROKER_SRC);
    const { broker, cleanup } = await startHerdrbrokerFixture(mod);
    try {
      const pre = await talk(broker.port, [{ id: {}, method: "broker.hello", params: { token: "bad" } }]);
      assert.match(pre.lines[0] ?? "", /"id":"\?"/, "a non-primitive hello id labels the error reply with ?");
      assert.match(pre.lines[0] ?? "", /unauthorized/);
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
      try {
        sock.write(`${JSON.stringify(hello(broker.token))}\n`);
        await waitFor(() => lines.length >= 1);
        sock.write(`${JSON.stringify({ id: { deep: [1] }, method: "pane.clear_agent_authority", params: {} })}\n`);
        await waitFor(() => lines.some((l) => l.includes("method_not_allowed")));
        assert.match(lines.find((l) => l.includes("method_not_allowed")) ?? "", /"id":"\?"/, "a non-primitive frame id labels the error reply with ?");
        sock.write(`${JSON.stringify(report({ id: "r-ok" }))}\n`);
        await waitFor(() => lines.length >= 3);
        assert.ok(lines.length >= 3, "the connection survives a malformed-id rejection and still serves a later valid frame");
      } finally {
        sock.destroy();
      }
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

test("#2210: errorFrameLine coerces a non-primitive id to ? instead of throwing at the socket", async () => {
  const mod = await import(BROKER_SRC);
  assert.deepEqual(JSON.parse(mod.errorFrameLine({ evil: true }, "unauthorized")), { id: "?", error: { code: "unauthorized" } });
  assert.deepEqual(JSON.parse(mod.errorFrameLine([1, 2], "invalid")), { id: "?", error: { code: "invalid" } });
  assert.deepEqual(JSON.parse(mod.errorFrameLine(true, "method_not_allowed")), { id: "?", error: { code: "method_not_allowed" } });
  assert.deepEqual(JSON.parse(mod.errorFrameLine(7, "invalid")), { id: 7, error: { code: "invalid" } }, "a numeric id still passes through");
  assert.deepEqual(JSON.parse(mod.errorFrameLine(null, "invalid")), { id: "?", error: { code: "invalid" } }, "a null id keeps the pre-fix ? label");
});

test("#2278: errorFrameLine normalizes a non-finite numeric id to ? instead of throwing at the socket", async () => {
  const mod = await import(BROKER_SRC);
  assert.deepEqual(JSON.parse(mod.errorFrameLine(Infinity, "unauthorized")), { id: "?", error: { code: "unauthorized" } });
  assert.deepEqual(JSON.parse(mod.errorFrameLine(-Infinity, "invalid")), { id: "?", error: { code: "invalid" } });
  assert.deepEqual(JSON.parse(mod.errorFrameLine(7, "invalid")), { id: 7, error: { code: "invalid" } }, "a finite numeric id still passes through");
});

test("#2278: a hello whose id overflows the JSON number range gets its ? error frame and the broker survives it", async () => {
  const dir = sockDir("herdrbroker-");
  try {
    const mod = await import(BROKER_SRC);
    const { broker, cleanup } = await startHerdrbrokerFixture(mod);
    try {
      for (const overflowing of ["1e400", "-1e400"]) {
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
        try {
          sock.write(`{"id": ${overflowing}, "method": "broker.hello", "params": {"token": "wrong"}}\n`);
          assert.ok(await waitFor(() => lines.length >= 1), `the overflowing id ${overflowing} gets a reply frame instead of a dead broker`);
          assert.match(lines[0] ?? "", /"id":"\?"/, `the overflowing id ${overflowing} labels the error reply with ?`);
          assert.match(lines[0] ?? "", /unauthorized/);
          assert.ok(await waitFor(() => sock.destroyed || sock.readyState !== "open", { timeoutMs: 1500 }), `the overflowing id ${overflowing}'s socket closes cleanly`);
        } finally {
          sock.destroy();
        }
      }
      const good = await talk(broker.port, [hello(broker.token)], { expect: 1 });
      assert.match(good.lines[0] ?? "", /"ok":true/, "the broker survives the malformed hello and still authenticates a valid client");
      assert.ok(broker.isListening(), "the broker is still listening after the malformed hellos");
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
