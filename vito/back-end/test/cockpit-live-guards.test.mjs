import { test } from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { liveHealth } from "../src/cockpit-live.mjs";
import { routeReply } from "../src/cockpit-routes.mjs";
import { cockpitUpgrade } from "../src/cockpit-ws.mjs";
import { signalGroup } from "../src/supervisor-child.mjs";

test("liveHealth reads the origin remote from the repo's .git/config", () => {
  const repoRoot = mkdtempSync(join(tmpdir(), "steward-git-"));
  mkdirSync(join(repoRoot, ".git"));
  writeFileSync(join(repoRoot, ".git", "config"), '[remote "origin"]\n\turl = git@github.com:owner/repo.git\n');
  const body = liveHealth({
    config: { repoRoot, modelsStorePath: join(repoRoot, "models.json") },
    supervisor: { activeRunId: null },
    version: "test",
    runtimeId: "runtime-1",
    gitVersion: "git",
    startedAt: new Date().toISOString(),
    startedAtMs: Date.now(),
  });
  assert.equal(body.repo.remote, "git@github.com:owner/repo.git");
  assert.deepEqual(body.forge, { kind: "github", available: true });
});

test("routeReply falls through to null for a route kind the table does not own", () => {
  const res = new EventEmitter();
  const reply = routeReply({}, res, new URL("http://127.0.0.1/api/v1/x"), { config: {} }, { kind: "mystery" }, {});
  assert.equal(reply, null, "an unknown kind must keep cockpitRequest scanning toward its 404");
});

test("signalGroup survives a process group that vanished before the signal", () => {
  assert.doesNotThrow(() => signalGroup({ done: false, pid: 999999999 }, "SIGTERM"));
});

test("the run socket's ping interval writes and tolerates a dead socket", (t) => {
  t.mock.timers.enable({ apis: ["setInterval"] });
  const streams = new Set();
  const socket = new EventEmitter();
  const writes = [];
  socket.write = (chunk) => {
    writes.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
    if (writes.length > 1) throw new Error("EPIPE");
    return true;
  };
  let destroyed = false;
  socket.destroy = () => {
    destroyed = true;
  };
  cockpitUpgrade({ url: "/api/v1/ws", headers: { host: "127.0.0.1:8123", "sec-websocket-key": "probe" } }, socket, { streams });
  assert.match(writes[0].toString(), /101 Switching Protocols/);
  t.mock.timers.tick(30_000);
  assert.equal(writes.length, 2, "the ping tick attempted its write");
  assert.equal(writes[1][0] & 0x0f, 0x9, "the ping is a websocket ping frame");
  socket.emit("close");
  assert.equal(destroyed, true, "closing the socket reaps the connection");
  assert.equal(streams.size, 0);
});
