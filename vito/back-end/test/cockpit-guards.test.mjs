import { test } from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { readTaskBody, serveFixtureBytes, serveIdleSse } from "../src/cockpit-http.mjs";
import { failRequest } from "../src/server-replies.mjs";
import { handleStart } from "../src/server-start.mjs";

class FakeRes extends EventEmitter {
  constructor() {
    super();
    this.status = null;
    this.headers = null;
    this.body = "";
    this.ended = false;
  }
  writeHead(status, headers) {
    this.status = status;
    this.headers = headers;
    return this;
  }
  write(chunk) {
    this.body += chunk.toString();
    return true;
  }
  end(chunk) {
    this.ended = true;
    if (chunk) this.body += chunk.toString();
    return this;
  }
}

const START_CTX = { config: { bodyLimitChars: 100 }, supervisor: { start: () => "x" } };

test("readTaskBody settles undefined when the request stream errors", async () => {
  const req = new EventEmitter();
  const body = readTaskBody(req);
  req.emit("error", new Error("socket gone"));
  assert.equal(await body, undefined);
});

test("serveFixtureBytes answers 500 when the indexed fixture file is unreadable", () => {
  const res = new FakeRes();
  serveFixtureBytes(res, { abs: "/nonexistent/fixture.json", file: "fixture.json", status: 200 });
  assert.equal(res.status, 500);
  assert.match(res.body, /fixture\.json/);
  assert.match(res.body, /unreadable/);
});

test("failRequest ends an already-committed response and swallows the end failure", () => {
  const attempts = [];
  const res = { headersSent: true, end() { attempts.push("end"); throw new Error("EPIPE"); } };
  assert.doesNotThrow(() => failRequest(res, new Error("late failure")));
  assert.deepEqual(attempts, ["end"]);
});

test("handleStart refuses a declared body over the limit and drains the request", async () => {
  const req = new EventEmitter();
  req.headers = { "content-length": "9999" };
  let resumed = false;
  req.resume = () => {
    resumed = true;
  };
  await assert.rejects(handleStart(req, new FakeRes(), START_CTX), (e) => e.status === 413 && /exceeds 100 bytes/.test(e.message));
  assert.equal(resumed, true);
});

test("handleStart surfaces the request's own stream error", async () => {
  const req = new EventEmitter();
  req.headers = {};
  const res = new FakeRes();
  const pending = handleStart(req, res, START_CTX);
  req.emit("error", new Error("aborted"));
  await assert.rejects(pending, /aborted/);
  assert.equal(res.status, null, "the refusal must not have written a reply");
});

test("the idle SSE keep-alive fires on its tick and tolerates a dead stream", (t) => {
  t.mock.timers.enable({ apis: ["setInterval"] });
  const streams = new Set();
  const res = new FakeRes();
  let writes = 0;
  res.write = (chunk) => {
    writes += 1;
    if (writes > 1) throw new Error("EPIPE");
    return FakeRes.prototype.write.call(res, chunk);
  };
  serveIdleSse(res, streams);
  assert.equal(streams.size, 1, "the SSE handler registers its cleanup on the shared set");
  t.mock.timers.tick(25_000);
  assert.equal(writes, 2, "the keep-alive tick attempted its write");
  assert.match(res.body, /steward event stream/);
  [...streams][0]();
  assert.equal(streams.size, 0, "the cleanup removes itself from the shared set");
});
