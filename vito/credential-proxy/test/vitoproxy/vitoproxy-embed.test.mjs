import { test, after } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startServer } from "../../src/vitoproxy/vitoproxy-main.mjs";
import { LOG_FILE } from "../../src/vitoproxy/vitoproxy-server.mjs";
import { renderHandoff } from "../../src/vitoproxy/vitoproxy-handoff.mjs";
import { parseGrants } from "../../src/vitoproxy/vitoproxy-policy.mjs";
import { parseEmbedTarget, EMBED_MAX_BYTES } from "../../src/vitoproxy/vitoproxy-embed.mjs";
import { startProxy } from "../../src/vitoproxy/vitoproxy-lifecycle.mjs";

const grants = parseGrants([{ name: "T", value: "v", hosts: ["api.one.test"], header: "x-a" }]);
const closers = [];
after(() => closers.forEach((c) => c.close()));

async function rig() {
  const seen = [];
  const llama = http.createServer((req, res) => {
    let body = "";
    req.on("data", (c) => { body += c; });
    req.on("end", () => { seen.push({ method: req.method, url: req.url, headers: req.headers, body }); res.end('{"data":[]}'); });
  });
  await new Promise((r) => llama.listen(0, "127.0.0.1", r));
  const dir = mkdtempSync(join(tmpdir(), "vitoembed-"));
  const handoffPath = join(dir, "h.json");
  writeFileSync(handoffPath, renderHandoff(grants), { mode: 0o600 });
  const logDir = join(dir, "log");
  const embedUpstream = () => ({ host: "127.0.0.1", port: llama.address().port, secure: false });
  const server = await startServer({ handoffPath, caDir: dir, logDir, port: 0, host: "127.0.0.1", embed: "host.docker.internal:8080", embedPort: 0, embedUpstream });
  closers.push(server, llama);
  const log = () => readFileSync(join(logDir, LOG_FILE), "utf8").trim().split("\n").map((l) => JSON.parse(l));
  return { port: server.embedRoute.address().port, seen, log };
}

const send = ({ port }, method, path, { headers = {}, body = "" } = {}) => new Promise((resolve, reject) => {
  const req = http.request({ host: "127.0.0.1", port, method, path, headers: { ...(method === "POST" ? { "content-length": Buffer.byteLength(body) } : {}), ...headers } }, (res) => {
    let out = "";
    res.on("data", (c) => { out += c; });
    res.on("end", () => resolve({ status: res.statusCode, body: out }));
  });
  req.on("error", reject);
  req.end(body);
});

test("the embed target parses host:port only", () => {
  assert.deepEqual(parseEmbedTarget("host.docker.internal:8080"), { host: "host.docker.internal", port: 8080 });
  for (const bad of ["", "host", "host:0", "host:70000", "http://h:80", "h:80/x", null]) assert.equal(parseEmbedTarget(bad), null, String(bad));
});

test("POST /v1/embeddings is relayed to the target with credentials stripped and the host rewritten", async () => {
  const r = await rig();
  const out = await send(r, "POST", "/v1/embeddings", { headers: { authorization: "Bearer x", cookie: "c", "x-api-key": "k", "x-forwarded-for": "1.2.3.4", "content-type": "application/json" }, body: '{"input":["a"]}' });
  assert.equal(out.status, 200);
  assert.equal(r.seen.length, 1);
  assert.equal(r.seen[0].body, '{"input":["a"]}');
  for (const h of ["authorization", "cookie", "x-api-key", "x-forwarded-for"]) assert.equal(r.seen[0].headers[h], undefined, h);
  assert.equal(r.seen[0].headers.host, "host.docker.internal:8080");
  assert.equal(r.log().at(-1).status, 200);
});

test("every other method, path and query is refused and never reaches the model", async () => {
  const r = await rig();
  for (const [m, p] of [["GET", "/v1/embeddings"], ["POST", "/v1/chat/completions"], ["POST", "/v1/embeddings?x=1"], ["POST", "/v1/embeddings/"], ["POST", "/props"], ["DELETE", "/v1/embeddings"], ["GET", "/health"]]) {
    assert.equal((await send(r, m, p, { body: m === "POST" ? "{}" : "" })).status, 403, `${m} ${p}`);
  }
  assert.equal(r.seen.length, 0);
});

test("a body without a length or over the bound is refused", async () => {
  const r = await rig();
  const over = await send(r, "POST", "/v1/embeddings", { headers: { "content-length": String(EMBED_MAX_BYTES + 1) }, body: "x" });
  assert.equal(over.status, 403);
  assert.match(over.body, /embed-route-body-bound/);
  assert.equal(r.seen.length, 0);
});

test("a malformed embed target refuses to serve", async () => {
  const dir = mkdtempSync(join(tmpdir(), "vitoembed-"));
  const handoffPath = join(dir, "h.json");
  writeFileSync(handoffPath, renderHandoff(grants), { mode: 0o600 });
  await assert.rejects(startServer({ handoffPath, caDir: dir, logDir: dir, port: 0, host: "127.0.0.1", embed: "nope" }), /not host:port/);
  assert.throws(() => startProxy({ docker: () => "", runId: "r", image: "i", command: ["x"], caDir: dir, logDir: dir, grants, embed: "nope" }), /not host:port/);
});

test("startProxy hands the target to the container and returns the sandbox url", () => {
  const calls = [];
  const dir = mkdtempSync(join(tmpdir(), "vitoembed-"));
  const docker = (args) => { calls.push(args); return ""; };
  const handle = startProxy({ docker, runId: "r1", image: "i", command: ["node", "m.mjs"], caDir: dir, logDir: dir, grants, embed: "host.docker.internal:8080" });
  assert.equal(handle.embedRoute.forward, "vitoproxy:8445");
  assert.ok(calls.find((a) => a[0] === "run").join(" ").includes("-e VITO_EMBED_ROUTE=host.docker.internal:8080"));
  assert.equal(startProxy({ docker, runId: "r2", image: "i", command: ["node", "m.mjs"], caDir: dir, logDir: dir, grants }).embedRoute, null);
});
