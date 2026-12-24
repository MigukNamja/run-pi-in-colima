import { test, after } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { EventEmitter, once } from "node:events";
import { mkdtempSync, mkdirSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { LOG_FILE } from "../../src/vitoproxy/vitoproxy-server.mjs";
import { createSystemOneRoute } from "../../src/vitoproxy/vitoproxy-systemone.mjs";
import { RELAY_IDLE_MS } from "../../src/vitoproxy/vitoproxy-forward.mjs";

const BOUND = 4000;
const closers = [];
after(() => closers.forEach((c) => c.close()));

const QUESTION = JSON.stringify({ state: { language: "javascript", file: "a.mjs", source: "x" }, model: "drex-max-v1", questions: { divide: { type: "noul", instructions: "safe?" } } });

const bounded = (promise) => Promise.race([promise, new Promise((_, reject) => { AbortSignal.timeout(BOUND).addEventListener("abort", () => reject(new Error("the event never came"))); })]);

async function rig({ upstream, idleMs, brokenLog = false } = {}) {
  const events = new EventEmitter();
  const state = { connected: 0, ended: 0, bytes: 0, sockets: [] };
  const kapitsa = http.createServer((req, res) => {
    state.connected += 1;
    state.sockets.push(req.socket);
    req.on("error", () => {});
    req.on("data", (c) => { state.bytes += c.length; events.emit("bytes"); });
    req.on("end", () => { state.ended += 1; events.emit("ended"); if (upstream) upstream(res); });
  });
  await new Promise((r) => kapitsa.listen(0, "127.0.0.1", r));
  kapitsa.on("clientError", (_e, socket) => socket.destroy());
  const dir = mkdtempSync(join(tmpdir(), "vitorelay-"));
  const logDir = join(dir, "log");
  mkdirSync(logDir, { recursive: true });
  if (brokenLog) mkdirSync(join(logDir, LOG_FILE), { recursive: true });
  const port = kapitsa.address().port;
  const route = createSystemOneRoute({
    target: { host: "127.0.0.1", port },
    logDir, logFile: LOG_FILE, idleMs,
    upstream: () => ({ host: "127.0.0.1", port, secure: false }),
  });
  await new Promise((r) => route.listen(0, "127.0.0.1", r));
  closers.push(route, kapitsa);
  const log = () => readFileSync(join(logDir, LOG_FILE), "utf8").trim().split("\n").map((l) => JSON.parse(l));
  return { port: route.address().port, state, log, when: (name) => bounded(once(events, name).then(() => true)) };
}

const relayed = (port, options) => new Promise((resolve) => {
  const headers = { "content-type": "application/json", "content-length": String(Buffer.byteLength(QUESTION)) };
  const req = http.request({ host: "127.0.0.1", port, method: "POST", path: "/v1/systemone", headers, ...options }, (res) => {
    res.resume();
    res.on("end", () => resolve({ status: res.statusCode }));
  });
  req.on("error", () => resolve({ status: 0 }));
  req.end(QUESTION);
});

test("a log write that fails drops the record and the route keeps serving", async () => {
  const lines = [];
  let real;
  try {
    real = process.stderr.write.bind(process.stderr);
    process.stderr.write = (chunk) => { lines.push(String(chunk)); return true; };
    const r = await rig({ upstream: (res) => res.end("{}"), brokenLog: true });
    assert.equal((await relayed(r.port)).status, 200);
  } finally {
    process.stderr.write = real;
  }
  assert.ok(lines.some((l) => /egress log write failed/.test(l)), `the dropped record must surface on stderr, got: ${lines.join("")}`);
});

test("an answering upstream is relayed whole and logged once", async () => {
  const r = await rig({ upstream: (res) => res.end("{}") });
  assert.equal((await relayed(r.port)).status, 200);
  assert.equal(r.state.ended, 1);
  assert.equal(r.log().at(-1).status, 200);
});

test("a client that leaves mid-ask cuts off the upstream's work", async () => {
  const r = await rig({ upstream: () => {} });
  const controller = new AbortController();
  const asked = relayed(r.port, { signal: controller.signal });
  assert.equal((await r.when("ended")), true, "the upstream had the whole ask");
  controller.abort();
  assert.equal((await asked).status, 0);
  assert.equal((await bounded(once(r.state.sockets[0], "close").then(() => true))), true, "the proxy tore down the upstream connection");
});

test("a client that never finishes its ask leaves the upstream without one", async () => {
  const r = await rig({ upstream: (res) => res.end("{}") });
  const req = http.request({ host: "127.0.0.1", port: r.port, method: "POST", path: "/v1/systemone", headers: { "content-type": "application/json", "content-length": String(Buffer.byteLength(QUESTION) + 500) } });
  req.on("error", () => {});
  req.write(QUESTION.slice(0, 20));
  assert.equal((await r.when("bytes")), true, "the upstream saw a partial ask");
  req.destroy();
  assert.equal((await bounded(once(r.state.sockets[0], "close").then(() => true))), true);
  assert.equal(r.state.ended, 0, "no complete ask reached the upstream");
});

test("an upstream that stays silent past the idle bound is cut off with 504", async () => {
  const r = await rig({ idleMs: 300, upstream: () => {} });
  assert.equal((await relayed(r.port)).status, 504);
  assert.equal(r.log().at(-1).status, 504);
});

test("a configured bound does not disturb an answering upstream", async () => {
  const r = await rig({ idleMs: 5000, upstream: (res) => res.end("{}") });
  assert.equal((await relayed(r.port)).status, 200);
  assert.equal(r.state.ended, 1);
});

test("the idle bound is a named constant long enough for a real ask", () => {
  assert.ok(Number.isInteger(RELAY_IDLE_MS));
  assert.ok(RELAY_IDLE_MS >= 60_000);
});