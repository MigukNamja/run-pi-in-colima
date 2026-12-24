import { test, after } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import tls from "node:tls";
import { mkdtempSync, mkdirSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createProxy, LOG_FILE } from "../../src/vitoproxy/vitoproxy-server.mjs";
import { parseGrants } from "../../src/vitoproxy/vitoproxy-policy.mjs";
import { HAS_OPENSSL, makeCa, fakeUpstream } from "./vitoproxy-fixture.mjs";

const opts = { skip: !HAS_OPENSSL && "openssl absent" };
const SECRET = "real-secret-value";
const grants = parseGrants([{ name: "API_TOKEN", value: SECRET, hosts: ["api.example.test"], header: "authorization", scheme: "Bearer" }]);
const listen = (s) => new Promise((r) => s.listen(0, "127.0.0.1", () => r(s.address().port)));
const closers = [];
after(() => closers.forEach((c) => c.close?.() ?? c.destroy?.()));

async function rig(extra = {}) {
  const ca = makeCa();
  const seen = [];
  const up = await fakeUpstream(ca, seen);
  const plainSeen = [];
  const plain = http.createServer((req, res) => { plainSeen.push(req.headers.host); res.end("plain-ok"); });
  const upPort = up.address().port;
  const plainPort = await listen(plain);
  const logDir = mkdtempSync(join(tmpdir(), "vitolog-"));
  const caPem = readFileSync(ca.caCert);
  const upstream = (host, port, secure) => ({ host: "127.0.0.1", port: secure ? upPort : plainPort, secure, ca: caPem });
  const proxy = createProxy({ grants, ...ca, upstream, logDir, ...extra });
  const port = await listen(proxy);
  closers.push(proxy, up, plain);
  const log = () => readFileSync(join(logDir, LOG_FILE), "utf8").trim().split("\n").map((l) => JSON.parse(l));
  return { port, seen, plainSeen, log, caPem, logDir };
}

function plainGet(port, url, headers = {}) {
  return new Promise((resolve, reject) => {
    http.get({ host: "127.0.0.1", port, path: url, headers }, (res) => {
      let body = "";
      res.on("data", (c) => { body += c; });
      res.on("end", () => resolve({ status: res.statusCode, body }));
    }).on("error", reject);
  });
}

function requestThroughTunnel({ port, caPem }, authority, path, headers) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: "127.0.0.1", port, method: "CONNECT", path: authority });
    req.on("connect", (res, socket) => {
      if (res.statusCode !== 200) return resolve({ status: res.statusCode, body: "" });
      const host = authority.split(":")[0];
      const secure = tls.connect({ socket, servername: host, ca: caPem }, () => {
        const lines = Object.entries({ host, connection: "close", ...headers }).map(([k, v]) => `${k}: ${v}`);
        secure.write(`GET ${path} HTTP/1.1\r\n${lines.join("\r\n")}\r\n\r\n`);
      });
      let raw = "";
      secure.on("data", (c) => { raw += c; });
      secure.on("end", () => resolve({ status: Number(raw.split(" ")[1]), body: raw.split("\r\n\r\n").slice(1).join("") }));
      secure.on("error", reject);
    });
    req.on("error", reject);
    req.end();
  });
}

test("a log write that fails drops the record and the proxy keeps serving", opts, async () => {
  const blocked = mkdtempSync(join(tmpdir(), "vitolog-blocked-"));
  mkdirSync(join(blocked, LOG_FILE));
  const lines = [];
  let real;
  try {
    real = process.stderr.write.bind(process.stderr);
    process.stderr.write = (chunk) => { lines.push(String(chunk)); return true; };
    const r = await rig({ unbound: "pass", logDir: blocked });
    const res = await plainGet(r.port, "http://other.example.test:8080/p");
    assert.deepEqual([res.status, res.body], [200, "plain-ok"]);
  } finally {
    process.stderr.write = real;
  }
  assert.ok(lines.some((l) => /egress log write failed/.test(l)), `the dropped record must surface on stderr, got: ${lines.join("")}`);
});

test("CONNECT to a bound host terminates TLS with the run CA and injects the secret", opts, async () => {
  const r = await rig();
  const res = await requestThroughTunnel(r, "api.example.test:443", "/v1/x", { authorization: "Bearer PLACEHOLDER" });
  assert.equal(res.status, 200);
  assert.match(res.body, /upstream-ok/);
  assert.equal(r.seen[0].headers.authorization, `Bearer ${SECRET}`);
  assert.equal(r.seen[0].headers.host, "api.example.test");
  assert.deepEqual(r.log().at(-1), { host: "api.example.test", port: 443, method: "read", status: 200, bytes: 11, secret: "API_TOKEN" });
});

test("a bound host without the expected header is refused, and the body and log carry no secret value", opts, async () => {
  const r = await rig();
  const res = await requestThroughTunnel(r, "api.example.test:443", "/v1/x", {});
  assert.equal(res.status, 403);
  assert.match(res.body, /wrong-header-or-scheme/);
  assert.equal(r.seen.length, 0);
  assert.ok(!res.body.includes(SECRET));
  assert.ok(!readFileSync(join(r.logDir, LOG_FILE), "utf8").includes(SECRET));
});

test("CONNECT to an unbound host is refused by default and logged", opts, async () => {
  const r = await rig();
  const res = await requestThroughTunnel(r, "other.example.test:443", "/", {});
  assert.equal(res.status, 403);
  assert.deepEqual(r.log().at(-1), { host: "other.example.test", port: 443, method: "tunnel", status: 403, bytes: 0, secret: null });
});

test("plain proxy requests: unbound refused by default, passed when the caller says pass", opts, async () => {
  const refused = await rig();
  const a = await plainGet(refused.port, "http://other.example.test/p");
  assert.equal(a.status, 403);
  assert.match(a.body, /unbound-host/);
  const passing = await rig({ unbound: "pass" });
  const b = await plainGet(passing.port, "http://other.example.test:8080/p?q=1");
  assert.deepEqual([b.status, b.body], [200, "plain-ok"]);
  assert.equal(passing.plainSeen[0], "other.example.test:8080");
  assert.equal(passing.log().at(-1).method, "read");
});

test("a bound host over cleartext is refused rather than injected", opts, async () => {
  const r = await rig();
  const res = await plainGet(r.port, "http://api.example.test/v1", { authorization: "Bearer PLACEHOLDER" });
  assert.equal(res.status, 403);
  assert.match(res.body, /cleartext-injection/);
  assert.equal(r.plainSeen.length, 0);
});

test("an unbound CONNECT under pass is a blind tunnel and logs bytes", opts, async () => {
  const r = await rig({ unbound: "pass" });
  const res = await new Promise((resolve) => {
    const req = http.request({ host: "127.0.0.1", port: r.port, method: "CONNECT", path: "other.example.test:80" });
    req.on("connect", (response, socket) => {
      socket.write("GET / HTTP/1.1\r\nhost: other.example.test\r\nconnection: close\r\n\r\n");
      let raw = "";
      socket.on("data", (c) => { raw += c; });
      socket.on("close", () => resolve(raw));
    });
    req.end();
  });
  assert.match(res, /plain-ok/);
  await new Promise((r2) => setTimeout(r2, 50));
  const rec = r.log().at(-1);
  assert.deepEqual([rec.method, rec.status, rec.secret], ["tunnel", 200, null]);
  assert.ok(rec.bytes > 0);
});
