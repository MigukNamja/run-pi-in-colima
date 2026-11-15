import { test } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import net from "node:net";
import { createCockpit } from "../src/cockpit.mjs";
import { REAL_FIXTURES, ROOT, fakeWritable, listen, makeSteward, stubSupervisor } from "./cockpit-fixture.mjs";

test("#516 the subscription WebSocket upgrades at /api/v1/ws and refuses other paths", async () => {
  const probeKey = Buffer.from("cockpit-ws-probe-key").toString("base64");
  const steward = makeSteward();
  const base = await listen(steward);
  const port = Number(new URL(base).port);
  try {
    const upgraded = await new Promise((resolveUpgrade, rejectUpgrade) => {
      const req = http.request({
        host: "127.0.0.1",
        port,
        path: "/api/v1/ws",
        headers: { connection: "Upgrade", upgrade: "websocket", "sec-websocket-key": probeKey, "sec-websocket-version": "13" },
      });
      req.on("upgrade", (res, socket) => resolveUpgrade({ status: res.statusCode, socket }));
      req.on("response", (res) => rejectUpgrade(new Error(`expected an upgrade, got response ${res.statusCode}`)));
      req.on("error", rejectUpgrade);
      req.end();
    });
    assert.equal(upgraded.status, 101);
    upgraded.socket.destroy();
    const refused = await new Promise((resolveRefused) => {
      const socket = net.connect(port, "127.0.0.1", () => {
        socket.write(`GET /api/vito/ws HTTP/1.1\r\nHost: 127.0.0.1\r\nConnection: Upgrade\r\nUpgrade: websocket\r\nSec-WebSocket-Key: ${probeKey}\r\nSec-WebSocket-Version: 13\r\n\r\n`);
      });
      let done = false;
      socket.on("close", () => {
        if (!done) {
          done = true;
          resolveRefused("destroyed");
        }
      });
      socket.on("data", (chunk) => {
        if (!done) {
          done = true;
          resolveRefused(chunk.toString("utf8"));
        }
        socket.destroy();
      });
      setTimeout(() => {
        if (!done) {
          done = true;
          resolveRefused("timeout");
        }
      }, 2000);
    });
    assert.equal(refused, "destroyed", "an upgrade to any other path must be destroyed, not answered");
  } finally {
    await steward.close();
  }
});

test("#516 the idle SSE surfaces answer and clean up on close", async () => {
  const steward = makeSteward();
  try {
    const base = await listen(steward);
    const controller = new AbortController();
    const res = await fetch(`${base}/api/v1/p/workspace/webhooks/events`, { signal: controller.signal });
    assert.equal(res.status, 200);
    assert.match(res.headers.get("content-type") ?? "", /text\/event-stream/);
    const reader = res.body.getReader();
    const first = await reader.read();
    assert.match(Buffer.from(first.value).toString("utf8"), /steward event stream/);
    controller.abort();
    await new Promise((r) => setTimeout(r, 50));
  } finally {
    await steward.close();
  }
});

test("#516 createCockpit shares the steward's stream set so a close reaps idle SSE handlers", async () => {
  const streams = new Set();
  const cockpit = createCockpit({
    config: { repoRoot: ROOT, fixturesDir: REAL_FIXTURES },
    supervisor: stubSupervisor(),
    streams,
    unmatchedLog: null,
  });
  assert.equal(streams.size, 0);
  const fakeRes = fakeWritable();
  await cockpit.request({ method: "GET" }, fakeRes, new URL("http://127.0.0.1/api/v1/events"));
  assert.equal(streams.size, 1, "the SSE handler registers its cleanup on the shared set");
  await [...streams][0]();
  assert.equal(streams.size, 0);
});
