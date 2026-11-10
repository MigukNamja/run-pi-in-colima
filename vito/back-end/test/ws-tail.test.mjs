import { test } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createSteward } from "../src/server.mjs";
import { createFrameReader, parseRunTopic } from "../src/wsframes.mjs";
import { createRunRecord, transitionRunRecord, writeRunRecord } from "../../orchestrator/src/run-record.mjs";

const RUN_ID = "20261109-101010-abc123";
const REAL_FIXTURES = join(import.meta.dirname, "..", "..", "front-end", "server", "fixtures");

function stubSupervisor() {
  return { activeRunId: null, dispose: async () => {}, cancel: () => {}, failureFor: () => null, startReadiness: () => ({ ok: true }), start: () => RUN_ID };
}

function makeSteward() {
  const runsDir = mkdtempSync(join(tmpdir(), "steward-ws-"));
  return {
    runsDir,
    steward: createSteward({
      port: 0,
      runsDir,
      repoRoot: join(tmpdir(), "ws-repo-root"),
      fixturesDir: REAL_FIXTURES,
      unmatchedLog: null,
      ssePollMs: 20,
      supervisor: stubSupervisor(),
    }),
  };
}

function clientFrame(text) {
  const payload = Buffer.from(text, "utf8");
  const mask = Buffer.from([0x11, 0x22, 0x33, 0x44]);
  const header = Buffer.from([0x81, payload.length + 0x80]);
  const body = Buffer.alloc(payload.length);
  for (let i = 0; i < payload.length; i += 1) body[i] = payload[i] ^ mask[i % 4];
  return Buffer.concat([header, mask, body]);
}

async function upgrade(base) {
  const port = Number(new URL(base).port);
  return new Promise((resolveUpgrade, rejectUpgrade) => {
    const req = http.request({
      host: "127.0.0.1",
      port,
      path: "/api/v1/ws",
      headers: { connection: "Upgrade", upgrade: "websocket", "sec-websocket-key": Buffer.from("ws-tail-probe-key").toString("base64"), "sec-websocket-version": "13" },
    });
    req.on("upgrade", (_res, socket) => resolveUpgrade(socket));
    req.on("response", (res) => rejectUpgrade(new Error(`expected an upgrade, got response ${res.statusCode}`)));
    req.on("error", rejectUpgrade);
    req.end();
  });
}

class ServerFrames {
  constructor(socket) {
    this.socket = socket;
    this.reader = createFrameReader();
    this.buffer = [];
    this.waiters = [];
    socket.on("data", (chunk) => {
      for (const frame of this.reader.push(chunk)) {
        const message = JSON.parse(frame.payload.toString("utf8"));
        if (this.waiters.length > 0) this.waiters.shift()(message);
        else this.buffer.push(message);
      }
    });
  }

  next(timeoutMs = 2000) {
    if (this.buffer.length > 0) return Promise.resolve(this.buffer.shift());
    return new Promise((resolveWait, rejectWait) => {
      const timer = setTimeout(() => rejectWait(new Error(`no frame within ${timeoutMs}ms`)), timeoutMs);
      this.waiters.push((message) => {
        clearTimeout(timer);
        resolveWait(message);
      });
    });
  }

  async quiet(ticks, timeoutMs = 2000) {
    const settle = () => new Promise((done) => {
      const timer = setTimeout(done, ticks * 20 + 120);
      this.socket.once("data", () => {
        clearTimeout(timer);
        done();
      });
    });
    const before = this.buffer.length;
    await settle();
    if (this.buffer.length !== before) throw new Error(`expected silence, got ${this.buffer.length - before} extra frame(s)`);
    return this.buffer.splice(before);
  }

  close() {
    this.socket.destroy();
  }
}

test("#522 a subscription tails the run record: current state on subscribe, one frame per transition, silence after terminal", async () => {
  const { runsDir, steward } = makeSteward();
  const record = createRunRecord({ runId: RUN_ID, task: "prove the socket" });
  writeRunRecord(runsDir, record);
  const base = `http://127.0.0.1:${(await steward.listen()).port}`;
  let frames = null;
  try {
    frames = new ServerFrames(await upgrade(base));
    frames.socket.write(clientFrame(JSON.stringify({ type: "subscribe", topic: `run:${RUN_ID}` })));
    const first = await frames.next();
    assert.deepEqual(first, {
      type: "event",
      topic: `run:${RUN_ID}`,
      data: {
        kind: "run-status",
        id: RUN_ID,
        status: "queued",
        startedAt: null,
        closedAt: null,
        exitReason: null,
        updatedAt: record.updatedAt,
      },
    });

    await frames.quiet(3);
    const running = transitionRunRecord(readRecord(runsDir), "running");
    writeRunRecord(runsDir, running);
    const started = await frames.next();
    assert.equal(started.data.status, "running");
    assert.equal(started.data.startedAt, running.startedAt);

    await frames.quiet(3);
    writeRunRecord(runsDir, { ...readRecord(runsDir), updatedAt: new Date().toISOString(), worktree: "/tmp/vito-worktrees/touched" });
    await frames.quiet(3);
    const touched = readRecord(runsDir);
    assert.equal(touched.status, "running");
    assert.notEqual(touched.worktree, undefined);

    const done = transitionRunRecord(readRecord(runsDir), "done", { exitCode: 0 });
    writeRunRecord(runsDir, done);
    const finished = await frames.next();
    assert.equal(finished.data.status, "done");
    assert.equal(finished.data.closedAt, done.closedAt);

    await frames.quiet(3);
  } finally {
    frames?.close();
    await steward.close();
    rmSync(runsDir, { recursive: true, force: true });
  }
});

test("#522 an unknown run answers one error frame and the tail does not start; a non-run topic is refused", async () => {
  const { runsDir, steward } = makeSteward();
  const base = `http://127.0.0.1:${(await steward.listen()).port}`;
  let frames = null;
  try {
    frames = new ServerFrames(await upgrade(base));
    frames.socket.write(clientFrame(JSON.stringify({ type: "subscribe", topic: "run:20260101-000000-missing" })));
    const refused = await frames.next();
    assert.deepEqual(refused, { type: "error", topic: "run:20260101-000000-missing", error: "unknown run '20260101-000000-missing'" });
    await frames.quiet(3);

    frames.socket.write(clientFrame(JSON.stringify({ type: "subscribe", topic: "tracker:watch" })));
    const unknownTopic = await frames.next();
    assert.deepEqual(unknownTopic, { type: "error", topic: "tracker:watch", error: "unknown topic 'tracker:watch'" });
    await frames.quiet(3);
  } finally {
    frames?.close();
    await steward.close();
    rmSync(runsDir, { recursive: true, force: true });
  }
});

test("#522 unsubscribe stops the tail; a later subscribe starts a fresh one", async () => {
  const { runsDir, steward } = makeSteward();
  writeRunRecord(runsDir, createRunRecord({ runId: RUN_ID, task: "prove the unsubscribe" }));
  const base = `http://127.0.0.1:${(await steward.listen()).port}`;
  let frames = null;
  try {
    frames = new ServerFrames(await upgrade(base));
    frames.socket.write(clientFrame(JSON.stringify({ type: "subscribe", topic: `run:${RUN_ID}` })));
    await frames.next();
    frames.socket.write(clientFrame(JSON.stringify({ type: "unsubscribe", topic: `run:${RUN_ID}` })));
    await frames.quiet(3);
    writeRunRecord(runsDir, transitionRunRecord(readRecord(runsDir), "running"));
    await frames.quiet(3);

    frames.socket.write(clientFrame(JSON.stringify({ type: "subscribe", topic: `run:${RUN_ID}` })));
    const resumed = await frames.next();
    assert.equal(resumed.data.status, "running");
  } finally {
    frames?.close();
    await steward.close();
    rmSync(runsDir, { recursive: true, force: true });
  }
});

test("#522 parseRunTopic round-trips the ids the tails subscribe with", () => {
  assert.equal(parseRunTopic(`run:${RUN_ID}`), RUN_ID);
});

function readRecord(runsDir) {
  return JSON.parse(readFileSync(join(runsDir, RUN_ID, "record.json"), "utf8"));
}
