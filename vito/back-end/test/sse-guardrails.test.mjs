import { test } from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { handleEvents } from "../src/server-sse.mjs";

const RUN_ID = "20261109-101010-sse001";

class FakeRes extends EventEmitter {
  constructor() {
    super();
    this.status = null;
    this.body = "";
    this.ended = false;
    this.destroyed = false;
    this.writableEnded = false;
    this.writeThrows = false;
  }
  writeHead(status) {
    this.status = status;
    return this;
  }
  write(chunk) {
    if (this.writeThrows) throw new Error("EPIPE");
    this.body += chunk.toString();
    return true;
  }
  end() {
    this.ended = true;
    this.writableEnded = true;
    return this;
  }
}

function tempRuns(recordStatus) {
  const runsDir = mkdtempSync(join(tmpdir(), "sse-guards-"));
  mkdirSync(join(runsDir, RUN_ID), { recursive: true });
  writeFileSync(
    join(runsDir, RUN_ID, "record.json"),
    JSON.stringify({ id: RUN_ID, status: recordStatus, task: "t", createdAt: "2026-11-09T10:10:10.000Z" }),
  );
  return runsDir;
}

function subscribe(runsDir, res, { sseHeartbeatMs = 60_000 } = {}) {
  const ctx = {
    config: { runsDir, ssePollMs: 100, sseHeartbeatMs },
    supervisor: { failureFor: () => null },
    streams: new Set(),
  };
  handleEvents({ headers: {} }, res, ctx, RUN_ID, new URL(`http://127.0.0.1/runs/${RUN_ID}/events`));
  return ctx;
}

test("the run event stream ends quietly when the run record disappears", (t) => {
  t.mock.timers.enable({ apis: ["setInterval"] });
  const runsDir = tempRuns("running");
  const res = new FakeRes();
  const ctx = subscribe(runsDir, res);
  assert.equal(res.status, 200);
  rmSync(join(runsDir, RUN_ID, "record.json"));
  t.mock.timers.tick(100);
  assert.equal(res.ended, true, "a vanished record ends the stream without an error event");
  assert.equal(ctx.streams.size, 0);
});

test("a corrupt run record fails the stream with an error event", (t) => {
  t.mock.timers.enable({ apis: ["setInterval"] });
  const runsDir = tempRuns("running");
  const res = new FakeRes();
  const ctx = subscribe(runsDir, res);
  writeFileSync(join(runsDir, RUN_ID, "record.json"), "not json");
  t.mock.timers.tick(100);
  assert.match(res.body, /event: error/);
  assert.match(res.body, /not valid JSON/);
  assert.equal(res.ended, true, "the stream closes after reporting the failure");
  assert.equal(ctx.streams.size, 0);
});

test("a dead stream stops the tailer at the first failed write", (t) => {
  t.mock.timers.enable({ apis: ["setInterval"] });
  const runsDir = tempRuns("running");
  const res = new FakeRes();
  const ctx = subscribe(runsDir, res);
  writeFileSync(join(runsDir, RUN_ID, "events.ndjson"), `${JSON.stringify({ seq: 1, line: "hello" })}\n`);
  res.writeThrows = true;
  t.mock.timers.tick(100);
  assert.equal(ctx.streams.size, 0, "the failed write cleans the stream up");
  assert.equal(res.ended, true);
});

test("the run event stream heartbeats while the run stays live", (t) => {
  t.mock.timers.enable({ apis: ["setInterval", "Date"] });
  const runsDir = tempRuns("running");
  const res = new FakeRes();
  const ctx = subscribe(runsDir, res, { sseHeartbeatMs: 500 });
  t.mock.timers.tick(1000);
  assert.match(res.body, /: ping/, "the heartbeat comment landed on the stream");
  [...ctx.streams][0]();
  assert.equal(ctx.streams.size, 0);
});
