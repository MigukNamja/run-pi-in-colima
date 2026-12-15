import { test } from "node:test";
import assert from "node:assert/strict";
import { rmSync } from "node:fs";
import { EventEmitter } from "node:events";
import { resolve } from "node:path";
import { attachAuth } from "../../src/herdr-broker/herdr-broker-auth.mjs";
import { attachConnectionHandler, PRE_AUTH_TIMEOUT_MS } from "../../src/herdr-broker/herdr-broker-connection.mjs";
import { openClient, waitFor, startHerdrbrokerFixture, hello } from "./herdrbroker-fixture.mjs";
import { sockDir } from "../../../harness/lib/sockroot.mjs";
const BROKER_SRC = resolve(import.meta.dirname, "..", "..", "src", "herdr-broker", "herdr-broker.mjs");

function fakeCtx(maxConnections, logs = []) {
  const ctx = {
    log: (l) => logs.push(l),
    token: "t",
    maxBufferBytes: 1024 * 1024,
    maxFramesPerConnection: 100,
    maxConnections,
    connections: new Set(),
    handleRequest: () => {},
  };
  attachAuth(ctx);
  attachConnectionHandler(ctx);
  return ctx;
}

function fakeClient(ctx) {
  const client = new EventEmitter();
  client.destroyed = false;
  client.writes = [];
  client.write = (line) => client.writes.push(line);
  client.destroy = () => {
    client.destroyed = true;
    client.emit("close");
  };
  ctx.onConnection(client);
  return client;
}

test("#1796: 16 silent sockets are destroyed past the deadline; a 17th is admitted and an early auth is never cut", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const ctx = fakeCtx(17);
  const early = fakeClient(ctx);
  early.emit("data", Buffer.from(`${JSON.stringify(hello("t"))}\n`));
  const silent = [];
  for (let i = 0; i < 16; i++) silent.push(fakeClient(ctx));
  t.mock.timers.tick(PRE_AUTH_TIMEOUT_MS + 100);
  for (const c of silent) assert.equal(c.destroyed, true, "a silent socket is destroyed past the pre-auth deadline");
  assert.equal(early.destroyed, false, "a socket that authenticates before the deadline is never destroyed by it");
  const late = fakeClient(ctx);
  assert.equal(late.destroyed, false, "the freed slots admit a later connection instead of cap_exceeded");
  t.mock.timers.tick(PRE_AUTH_TIMEOUT_MS * 2);
  assert.equal(early.destroyed, false, "auth cleared the deadline timer");
});

test("#1796: closing an unauthenticated socket clears its deadline — no timer outlives the connection", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const logs = [];
  const ctx = fakeCtx(4, logs);
  fakeClient(ctx).destroy();
  t.mock.timers.tick(PRE_AUTH_TIMEOUT_MS * 2);
  assert.ok(!logs.some((l) => l.includes("pre-auth deadline")), "a closed socket's deadline never fires");
});

test("#1796: the deadline changes no counting — a genuine over-subscription still gets cap_exceeded", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const ctx = fakeCtx(4);
  for (let i = 0; i < 4; i++) fakeClient(ctx);
  const overflow = fakeClient(ctx);
  assert.ok(
    overflow.writes.some((w) => w.includes("cap_exceeded")),
    "the overflow connection gets its cap_exceeded frame — the deadline never counts as a refusal",
  );
});

const connected = (s) => waitFor(() => s.readyState === "open", { timeoutMs: 2000 });
const sawLine = (s, re) => waitFor(() => s.lines.some((l) => re.test(l)), { timeoutMs: 2000 });

test("#1796: e2e — 16 silent sockets pin every slot until the deadline, then a real client connects", async () => {
  const dir = sockDir("herdrbroker-");
  try {
    const mod = await import(BROKER_SRC);
    const { broker, cleanup } = await startHerdrbrokerFixture(mod);
    const sockets = [];
    try {
      for (let i = 0; i < 16; i++) {
        const s = openClient(broker.port);
        sockets.push(s);
        await connected(s);
      }
      assert.ok(
        await waitFor(() => sockets.every((s) => s.destroyed || s.readyState !== "open"), {
          timeoutMs: PRE_AUTH_TIMEOUT_MS + 2000,
        }),
        "every silent socket is destroyed past the deadline",
      );
      const late = openClient(broker.port);
      sockets.push(late);
      await connected(late);
      late.write(`${JSON.stringify(hello(broker.token))}\n`);
      assert.ok(await sawLine(late, /"ok":true/), "the 17th connection is admitted once the silent sockets die");
      assert.ok(!late.lines.some((l) => l.includes("cap_exceeded")), "the admitted connection is served, never refused");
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

test("#1796: a bad-token hello gets its socket destroyed within the grace period, not left half-open", async () => {
  const dir = sockDir("herdrbroker-");
  try {
    const mod = await import(BROKER_SRC);
    const { broker, cleanup } = await startHerdrbrokerFixture(mod);
    const s = openClient(broker.port);
    try {
      await connected(s);
      s.write(`${JSON.stringify(hello("f".repeat(64)))}\n`);
      assert.ok(await sawLine(s, /unauthorized/), "the bad token still answers with its error frame");
      assert.ok(
        await waitFor(() => s.destroyed || s.readyState !== "open", { timeoutMs: 1500 }),
        "the refused socket is destroyed — a bad-token peer cannot hold the slot open",
      );
    } finally {
      s.destroy();
      broker.stop();
      cleanup();
      rmSync(dir, { recursive: true, force: true });
    }
  } catch (e) {
    rmSync(dir, { recursive: true, force: true });
    throw e;
  }
});
