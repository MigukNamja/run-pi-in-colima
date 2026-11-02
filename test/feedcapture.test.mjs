import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import net from "node:net";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const ROOT = resolve(import.meta.dirname, "..");
const CAPTURE_MJS = resolve(ROOT, "bin", "lib", "feed-capture.mjs");

const FIXTURE_UNIVERSE = {
  ok: true,
  census: {
    ok: true,
    output: "pane-a\tpi\tidle\npane-b\tpi\tworking\n",
    error: "",
  },
  sessions: [
    { id: "sess-one", mtime: "2026-11-02T17:00:00.000Z", tail: "line1\nline2\n", truncated: false },
    { id: "sess-two", mtime: "2026-11-02T16:00:00.000Z", tail: "old\n", truncated: true },
  ],
  feedTruncated: false,
};

function makeSandbox(t) {
  const root = mkdtempSync(join(tmpdir(), "feedcapture-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return root;
}

function writeCreds(root, port, token) {
  writeFileSync(join(root, "proxy.port"), `${port}\n`);
  writeFileSync(join(root, "proxy.token"), `${token}\n`);
}

async function startFakeProxy(t, token, universe, behavior = {}) {
  const server = net.createServer((socket) => {
    let buf = "";
    socket.on("data", (d) => {
      buf += d.toString();
      let nl;
      while ((nl = buf.indexOf("\n")) >= 0) {
        const line = buf.slice(0, nl);
        buf = buf.slice(nl + 1);
        if (!line.trim()) continue;
        const req = JSON.parse(line);
        if (req?.method !== "broker.hello" || req?.params?.token !== token) {
          socket.write(`${JSON.stringify({ id: req?.id ?? "?", error: { code: "unauthorized", message: "bad token" } })}\n`);
          socket.destroy();
          return;
        }
        socket.write(`${JSON.stringify({ id: req.id, result: { ok: true } })}\n`);
        if (behavior.closeBeforeFeed) {
          socket.destroy();
          return;
        }
        socket.write(`${JSON.stringify({ id: "feed", result: { universe } })}\n`);
        if (behavior.closeAfterFeed) socket.destroy();
      }
    });
  });
  await await0(server.listen(0, "127.0.0.1"));
  t.after(() => server.close());
  return server.address().port;
}

function await0(server) {
  return new Promise((res) => server.once("listening", res));
}

function runCapture(root, extraEnv = {}) {
  return new Promise((resolvePromise) => {
    const child = spawn(process.execPath, [CAPTURE_MJS, join(root, "proxy.port"), join(root, "proxy.token")], {
      env: { ...process.env, FEED_CAPTURE_TIMEOUT_MS: "3000", ...extraEnv },
      stdio: ["ignore", "pipe", "pipe"],
      cwd: root,
    });
    let out = "";
    let err = "";
    child.stdout.on("data", (d) => (out += d));
    child.stderr.on("data", (d) => (err += d));
    child.once("exit", (code) => resolvePromise({ code, out, err }));
  });
}

test("feed-capture: hello + chief.feed against the live-shaped proxy prints the census and tails", async (t) => {
  const root = makeSandbox(t);
  const port = await startFakeProxy(t, "tok-123", FIXTURE_UNIVERSE, { closeAfterFeed: true });
  writeCreds(root, port, "tok-123");
  const r = await runCapture(root);
  assert.equal(r.code, 0, `exit 0; stderr: ${r.err}`);
  assert.match(r.out, /census ok: true/);
  assert.match(r.out, /pane-a\tpi\tidle/);
  assert.match(r.out, /pane-b\tpi\tworking/);
  assert.match(r.out, /session tails: 2 \(feedTruncated: false\)/);
  assert.match(r.out, /- sess-one \(mtime 2026-11-02T17:00:00\.000Z\)/);
  assert.match(r.out, /- sess-two \(mtime 2026-11-02T16:00:00\.000Z, tail truncated\)/);
});

test("feed-capture: wrong token is reported and exits 1", async (t) => {
  const root = makeSandbox(t);
  const port = await startFakeProxy(t, "tok-123", FIXTURE_UNIVERSE);
  writeCreds(root, port, "wrong-token");
  const r = await runCapture(root);
  assert.equal(r.code, 1);
  assert.match(r.err, /unauthorized/);
});

test("feed-capture: missing portfile fails with the start guidance", async (t) => {
  const root = makeSandbox(t);
  const r = await runCapture(root);
  assert.equal(r.code, 1);
  assert.match(r.err, /proxy is not running/);
});

test("feed-capture: proxy closing before the feed fails loudly", async (t) => {
  const root = makeSandbox(t);
  const port = await startFakeProxy(t, "tok-123", FIXTURE_UNIVERSE, { closeBeforeFeed: true });
  writeCreds(root, port, "tok-123");
  const r = await runCapture(root);
  assert.equal(r.code, 1);
  assert.match(r.err, /closed the connection before the feed/);
});

test("feed-capture: degraded census is printed truthfully and still exits 0", async (t) => {
  const root = makeSandbox(t);
  const degraded = { ...FIXTURE_UNIVERSE, census: { ok: false, output: "", error: "census cmd failed" } };
  const port = await startFakeProxy(t, "tok-123", degraded, { closeAfterFeed: true });
  writeCreds(root, port, "tok-123");
  const r = await runCapture(root);
  assert.equal(r.code, 0);
  assert.match(r.out, /census ok: false \(error: census cmd failed\)/);
});
