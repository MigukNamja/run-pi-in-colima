import { test } from "node:test";
import assert from "node:assert/strict";
import { rmSync } from "node:fs";
import { join, resolve } from "node:path";
import net from "node:net";
import { PANE, talk, hello, report, waitFor } from "./herdrbroker-fixture.mjs";
import { frameAccepted } from "../../src/herdr-broker/herdr-broker-wire.mjs";
import { sockDir } from "../../../harness/lib/sockroot.mjs";
const BROKER_SRC = resolve(import.meta.dirname, "..", "..", "src", "herdr-broker", "herdr-broker.mjs");

function upstreamOn(sockPath, onLine) {
  const server = net.createServer((client) => {
    client.on("data", (d) => onLine(client, d.toString()));
    client.on("error", () => {});
  });
  return new Promise((resolveUp) => server.listen(sockPath, () => resolveUp(server)));
}

const silentUpstream = (sockPath) => upstreamOn(sockPath, () => {});

const eofUpstream = (sockPath) => upstreamOn(sockPath, (client) => client.end());

const replyEachLine = (sockPath) =>
  upstreamOn(sockPath, (client, text) => {
    for (const line of text.split("\n").filter(Boolean)) {
      client.write(`${JSON.stringify({ id: JSON.parse(line).id })}\n`);
    }
  });

test("#1753: an ack is a JSON object carrying a result and no error key — the two keys the in-container client reads", () => {
  assert.equal(frameAccepted('{"id":"a1","result":{"ok":true}}'), true, "the conforming ack is accepted");
  assert.equal(frameAccepted('{"result":{"ok":true}}'), true, "the request id is not the gate — the carried result is");
  assert.equal(frameAccepted('{"result":null}'), true, "the gate is the carried result key, not its value");
  assert.equal(frameAccepted('{"id":"a1","error":{"code":"invalid"}}'), false, "an error frame is never accepted");
  assert.equal(
    frameAccepted('{"result":{"ok":true},"error":null}'),
    false,
    "an error key at all refuses the frame — the client reads it the same way",
  );
  for (const bad of ["null", "false", "0", "[]", '"ok"', "{}", '{"id":"a1"}', "not json"]) {
    assert.equal(frameAccepted(bad), false, `${bad} is not an ack`);
  }
});

test("#1753: a shapeless reply installs no authority — the report is refused and the restore leg stays silent", async () => {
  const dir = sockDir("herdrbroker-");
  try {
    const upstream = await replyEachLine(join(dir, "shapeless.sock"));
    try {
      const mod = await import(BROKER_SRC);
      const logLines = [];
      const broker = await mod.startHerdrBroker({
        socketPath: join(dir, "shapeless.sock"),
        paneId: PANE,
        sessionPollMs: 20,
        log: (l) => logLines.push(l),
      });
      try {
        await talk(broker.port, [hello(broker.token), report({ id: "s1" })], { expect: 2 });
        assert.ok(
          await waitFor(() => logLines.some((l) => l.includes("state report NOT accepted upstream"))),
          "a shapeless reply is not an ack — resume reporting stays gated",
        );
        assert.ok(
          !logLines.some((l) => l.includes("RESUME session reported")),
          "no authority was installed, so the restore leg never fires",
        );
      } finally {
        broker.stop();
      }
    } finally {
      upstream.close();
      rmSync(dir, { recursive: true, force: true });
    }
  } catch (e) {
    rmSync(dir, { recursive: true, force: true });
    throw e;
  }
});

test("upstream failure: a dead herdr.sock yields a synthesized upstream_failed frame, and the broker keeps serving", async () => {
  const dir = sockDir("herdrbroker-");
  try {
    const mod = await import(BROKER_SRC);
    const logLines = [];
    const broker = await mod.startHerdrBroker({
      socketPath: join(dir, "does-not-exist.sock"),
      paneId: PANE,
      log: (l) => logLines.push(l),
    });
    assert.ok(broker);
    try {
      const r = await talk(broker.port, [hello(broker.token), report({ id: "u1" })], { expect: 2 });
      assert.match(r.lines[1] ?? "", /upstream_failed/, "error frame relayed to the client");
      assert.ok(logLines.some((l) => l.includes("upstream dial FAILED")), "upstream failure logged (engage signal #1 lives with the ladder, #67)");
      const again = await talk(broker.port, [hello(broker.token), report({ id: "u2" })], { expect: 2 });
      assert.match(again.lines[1] ?? "", /upstream_failed/, "broker keeps serving after an upstream failure");
    } finally {
      broker.stop();
      rmSync(dir, { recursive: true, force: true });
    }
  } catch (e) {
    rmSync(dir, { recursive: true, force: true });
    throw e;
  }
});

test("#298: a hung upstream times out into an upstream_timeout error frame — the client degrades promptly and the report counts as not accepted", async () => {
  const dir = sockDir("herdrbroker-");
  try {
    const server = await silentUpstream(join(dir, "hung.sock"));
    try {
      const mod = await import(BROKER_SRC);
      const logLines = [];
      const broker = await mod.startHerdrBroker({
        socketPath: join(dir, "hung.sock"),
        paneId: PANE,
        upstreamTimeoutMs: 250,
        log: (l) => logLines.push(l),
      });
      assert.ok(broker);
      try {
        const r = await talk(broker.port, [hello(broker.token), report({ id: "t1" })], { timeoutMs: 1200, expect: 2 });
        assert.equal(r.lines.length, 2, "hello ack plus an error frame — no reply-less wedge");
        const err = JSON.parse(r.lines[1]);
        assert.equal(err.id, "t1", "the error frame answers the pending request's own id");
        assert.equal(err.error.code, "upstream_timeout", "the computed upstream_timeout error is relayed, not dropped");
        assert.match(err.error.message, /250ms/, "the message names the enforced reply deadline");
        assert.ok(logLines.some((l) => l.includes("state report NOT accepted upstream")), "the timed-out report is not accepted — resume reporting stays gated");
      } finally {
        broker.stop();
      }
    } finally {
      server.close();
      rmSync(dir, { recursive: true, force: true });
    }
  } catch (e) {
    rmSync(dir, { recursive: true, force: true });
    throw e;
  }
});

test("#298: a clean upstream end-of-stream yields an upstream_failed error frame, same shape as the dial-failure path", async () => {
  const dir = sockDir("herdrbroker-");
  try {
    const server = await eofUpstream(join(dir, "eof.sock"));
    try {
      const mod = await import(BROKER_SRC);
      const logLines = [];
      const broker = await mod.startHerdrBroker({
        socketPath: join(dir, "eof.sock"),
        paneId: PANE,
        log: (l) => logLines.push(l),
      });
      assert.ok(broker);
      try {
        const r = await talk(broker.port, [hello(broker.token), report({ id: "e1" })], { timeoutMs: 1200, expect: 2 });
        assert.equal(r.lines.length, 2, "hello ack plus an error frame");
        const err = JSON.parse(r.lines[1]);
        assert.equal(err.id, "e1");
        assert.equal(err.error.code, "upstream_failed", "same error class as the dial-failure path");
        assert.match(err.error.message, /closed without a reply/);
        assert.ok(logLines.some((l) => l.includes("state report NOT accepted upstream")), "the unanswered report is not accepted — resume reporting stays gated");
      } finally {
        broker.stop();
      }
    } finally {
      server.close();
      rmSync(dir, { recursive: true, force: true });
    }
  } catch (e) {
    rmSync(dir, { recursive: true, force: true });
    throw e;
  }
});
