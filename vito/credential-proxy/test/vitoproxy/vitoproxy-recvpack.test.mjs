import { test, after } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createProxy } from "../../src/vitoproxy/vitoproxy-server.mjs";
import { parseGrants } from "../../src/vitoproxy/vitoproxy-policy.mjs";
import { parseHead, judge } from "../../src/vitoproxy/vitoproxy-recvpack.mjs";
import { makeAncestry } from "../../src/vitoproxy/vitoproxy-compare.mjs";
import { HAS_OPENSSL, makeCa } from "./vitoproxy-fixture.mjs";

const opts = { skip: !HAS_OPENSSL && "openssl absent" };
const Z = "0".repeat(40), A = "a".repeat(40), B = "b".repeat(40);
const pkt = (t) => (t.length + 4).toString(16).padStart(4, "0") + t;
const body = (...c) => Buffer.from(c.map(([o, n, r], i) => pkt(`${o} ${n} ${r}${i ? "" : "\0report-status"}\n`)).join("") + "0000PACK", "latin1");
const MAIN = "/MigukNamja/run-pi-in-colima.git/git-receive-pack";
const closers = [];
after(() => closers.forEach((c) => c.close()));
const listen = (s) => new Promise((r) => s.listen(0, "127.0.0.1", () => r(s.address().port)));

async function rig(compare = () => ({ status: 200, json: { status: "ahead" } })) {
  const got = [];
  const asked = [];
  const api = http.createServer((req, res) => {
    asked.push(req.url);
    const out = compare();
    if (out.hang) return;
    res.writeHead(out.status, { "content-type": "application/json" });
    res.end(JSON.stringify(out.json ?? {}));
  });
  const apiPort = await listen(api);
  const up = http.createServer((req, res) => {
    const parts = [];
    req.on("data", (c) => parts.push(c));
    req.on("end", () => { got.push(Buffer.concat(parts)); res.end("up"); });
  });
  const upPort = await listen(up);
  const proxy = createProxy({ grants: parseGrants([]), ...makeCa(), logDir: mkdtempSync(join(tmpdir(), "vitolog-")), unbound: "pass", upstream: (host) => ({ host: "127.0.0.1", port: host === "api.github.com" ? apiPort : upPort, secure: false }) });
  const port = await listen(proxy);
  closers.push(up, proxy, api);
  return { got, port, asked };
}

function push(port, path, chunks, headers = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: "127.0.0.1", port, method: "POST", path: `http://github.com${path}`, headers }, (res) => {
      let text = "";
      res.on("data", (c) => { text += c; });
      res.on("end", () => resolve({ status: res.statusCode, text }));
    });
    req.on("error", reject);
    (async () => {
      for (const c of chunks) { req.write(c); await new Promise((r) => setTimeout(r, 15)); }
      req.end();
    })();
  });
}

const split = (buf, n) => Array.from({ length: Math.ceil(buf.length / n) }, (_, i) => buf.subarray(i * n, (i + 1) * n));

async function verdict(path, buf, { size = buf.length, headers, compare } = {}) {
  const r = await rig(compare);
  const res = await push(r.port, path, split(buf, size), headers);
  return { asked: r.asked, status: res.status, forwarded: r.got.length, bytes: r.got[0], text: res.text };
}

test("main is unprotected: a delete, an update and a mixed push all forward intact and are never compared", opts, async () => {
  const compare = () => ({ status: 500 });
  for (const buf of [body([A, Z, "refs/heads/main"]), body([A, B, "refs/heads/main"]), body([A, B, "refs/heads/vito"], [A, Z, "refs/heads/main"])]) {
    const v = await verdict(MAIN, buf, { size: 7, compare });
    assert.deepEqual([v.status, v.forwarded, v.bytes.equals(buf), v.asked], [200, 1, true, []]);
  }
});

test("any repo's main and the repo name casing pass the same way", opts, async () => {
  for (const path of ["/migukNamja/RUN-pi-in-colima/git-receive-pack", "/MigukNamja/cezar-fork.git/git-receive-pack"]) {
    assert.equal((await verdict(path, body([A, Z, "refs/heads/main"]))).status, 200);
  }
});

test("garbage, truncated, gzip, oversized and empty-with-pack heads are refused", opts, async () => {
  const refused = [
    Buffer.from("zzzz"),
    Buffer.from("0032" + "a".repeat(10)),
    Buffer.from("0000PACK"),
    Buffer.from("0010" + "a".repeat(12) + "0000"),
    Buffer.concat([Buffer.from("ffff"), Buffer.alloc(70000, 97)]),
  ];
  for (const buf of refused) assert.equal((await verdict(MAIN, buf)).status, 403, buf.subarray(0, 8).toString());
  assert.equal((await verdict(MAIN, body([A, B, "refs/heads/vito"]), { headers: { "content-encoding": "gzip" } })).status, 403);
});

test("the git auth probe body 0000 is forwarded", opts, async () => {
  const v = await verdict(MAIN, Buffer.from("0000"));
  assert.deepEqual([v.status, v.forwarded], [200, 1]);
});

test("parseHead and judge unit edges", () => {
  assert.deepEqual(parseHead(Buffer.from("00")), { more: true });
  assert.equal(parseHead(body([A, B, "refs/heads/x"])).cmds.length, 1);
  assert.deepEqual(judge("miguknamja/run-pi-in-colima", [{ old: A, new: B, ref: "refs/heads/main" }]), {});
});

test("makeAncestry sends the injected credential and rejects on a hung upstream", opts, async () => {
  const seen = [];
  let hang = false;
  const api = http.createServer((req, res) => {
    seen.push(req.headers.authorization);
    if (!hang) res.end(JSON.stringify({ status: "ahead" }));
  });
  const port = await listen(api);
  closers.push(api);
  const target = { upstream: () => ({ host: "127.0.0.1", port, secure: false }) };
  assert.equal(await makeAncestry(target, { header: "authorization", value: "Basic xyz" }, 500)(MAIN, A, B), true);
  assert.deepEqual(seen, ["Basic xyz"]);
  hang = true;
  await assert.rejects(makeAncestry(target, null, 100)("o/r", A, B), /timed out|socket hang up/);
});
