import assert from "node:assert/strict";
import http from "node:http";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createSteward } from "../src/server.mjs";
import { createFrameReader } from "../src/wsframes.mjs";

export const RUN_ID = "20261109-101010-abc123";
export const REAL_FIXTURES = join(import.meta.dirname, "..", "..", "front-end", "server", "fixtures");

export function stubSupervisor() {
  return { activeRunId: null, dispose: async () => {}, cancel: () => {}, failureFor: () => null, startReadiness: () => ({ ok: true }), start: () => RUN_ID };
}

export function makeSteward() {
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

export function clientFrame(text) {
  const payload = Buffer.from(text, "utf8");
  const mask = Buffer.from([0x11, 0x22, 0x33, 0x44]);
  const header = Buffer.from([0x81, payload.length + 0x80]);
  const body = Buffer.alloc(payload.length);
  for (let i = 0; i < payload.length; i += 1) body[i] = payload[i] ^ mask[i % 4];
  return Buffer.concat([header, mask, body]);
}

export async function upgrade(base) {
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

export class ServerFrames {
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

export async function closeAll(runsDir, steward, frames) {
  frames?.close();
  await steward.close();
  rmSync(runsDir, { recursive: true, force: true });
}

export function readRecord(runsDir) {
  return JSON.parse(readFileSync(join(runsDir, RUN_ID, "record.json"), "utf8"));
}

export function assertSubscribeFrame(frame, record) {
  assert.deepEqual(frame, {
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
}
