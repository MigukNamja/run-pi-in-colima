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

test("delete of main on run-pi-in-colima is refused and never forwarded", opts, async () => {
  const v = await verdict(MAIN, body([A, Z, "refs/heads/main"]));
  assert.deepEqual([v.status, v.forwarded], [403, 0]);
  assert.match(v.text, /delete of refs\/heads\/main/);
});

test("a mixed push of vito and a deleted main is refused, even split into tiny chunks", opts, async () => {
  const v = await verdict(MAIN, body([A, B, "refs/heads/vito"], [A, Z, "refs/heads/main"]), { size: 7 });
  assert.deepEqual([v.status, v.forwarded], [403, 0]);
});

test("deleting vito and updating main pass, with the body forwarded intact across chunks", opts, async () => {
  const del = body([A, Z, "refs/heads/vito"]);
  const a = await verdict(MAIN, del, { size: 13 });
  assert.deepEqual([a.status, a.forwarded, a.bytes.equals(del)], [200, 1, true]);
  const upd = body([A, B, "refs/heads/main"]);
  assert.deepEqual(a.asked, []);
  const b = await verdict(MAIN, upd);
  assert.deepEqual([b.status, b.bytes.equals(upd)], [200, true]);
  assert.deepEqual(b.asked, [`/repos/miguknamja/run-pi-in-colima/compare/${A}...${B}`]);
});

test("a fast-forward of main (ahead or identical) passes the compare check", opts, async () => {
  const same = await verdict(MAIN, body([A, B, "refs/heads/main"]), { compare: () => ({ status: 200, json: { status: "identical" } }) });
  assert.equal(same.status, 200);
});

test("a forced push of main (diverged or behind) is refused and never forwarded", opts, async () => {
  for (const status of ["diverged", "behind"]) {
    const v = await verdict(MAIN, body([A, B, "refs/heads/main"]), { compare: () => ({ status: 200, json: { status } }) });
    assert.deepEqual([v.status, v.forwarded], [403, 0]);
    assert.match(v.text, /force-push of refs\/heads\/main/);
  }
});

test("a compare error, bad body or timeout refuses the push", opts, async () => {
  for (const compare of [() => ({ status: 404 }), () => ({ status: 500 }), () => ({ status: 200, json: {} })]) {
    const v = await verdict(MAIN, body([A, B, "refs/heads/main"]), { compare });
    assert.deepEqual([v.status, v.forwarded], [403, 0]);
  }
});

test("creating main skips the compare check", opts, async () => {
  const v = await verdict(MAIN, body([Z, B, "refs/heads/main"]), { compare: () => ({ status: 500 }) });
  assert.deepEqual([v.status, v.asked], [200, []]);
});

test("a forced push of another branch is not compared", opts, async () => {
  const v = await verdict(MAIN, body([A, B, "refs/heads/vito"]), { compare: () => ({ status: 500 }) });
  assert.deepEqual([v.status, v.asked], [200, []]);
});

test("the repo name matches case-insensitively and without .git", opts, async () => {
  const v = await verdict("/migukNamja/RUN-pi-in-colima/git-receive-pack", body([A, Z, "refs/heads/main"]));
  assert.equal(v.status, 403);
});

test("another repo's main may be deleted by the proxy (the ruleset's job)", opts, async () => {
  const v = await verdict("/MigukNamja/cezar-fork.git/git-receive-pack", body([A, Z, "refs/heads/main"]));
  assert.equal(v.status, 200);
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
  assert.deepEqual(judge("miguknamja/run-pi-in-colima", [{ old: Z, new: B, ref: "refs/heads/main" }]), { check: [] });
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
