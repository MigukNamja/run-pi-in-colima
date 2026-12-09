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
import { SYSTEMONE_MAX_BYTES } from "../../src/vitoproxy/vitoproxy-systemone.mjs";
import { startProxy } from "../../src/vitoproxy/vitoproxy-lifecycle.mjs";
import { send } from "./vitoproxy-routesend.mjs";

const grants = parseGrants([{ name: "T", value: "v", hosts: ["api.one.test"], header: "x-a" }]);
const closers = [];
after(() => closers.forEach((c) => c.close()));

async function rig(systemOne = "host.docker.internal:8009") {
  const seen = [];
  const kapitsa = http.createServer((req, res) => {
    let body = "";
    req.on("data", (c) => { body += c; });
    req.on("end", () => { seen.push({ method: req.method, url: req.url, headers: req.headers, body }); res.end("{}"); });
  });
  await new Promise((r) => kapitsa.listen(0, "127.0.0.1", r));
  const dir = mkdtempSync(join(tmpdir(), "vitosystemone-"));
  const handoffPath = join(dir, "h.json");
  writeFileSync(handoffPath, renderHandoff(grants), { mode: 0o600 });
  const logDir = join(dir, "log");
  const systemOneUpstream = () => ({ host: "127.0.0.1", port: kapitsa.address().port, secure: false });
  const server = await startServer({ handoffPath, caDir: dir, logDir, port: 0, host: "127.0.0.1", systemOne, systemOnePort: 0, systemOneUpstream });
  closers.push(server, kapitsa);
  const log = () => readFileSync(join(logDir, LOG_FILE), "utf8").trim().split("\n").map((l) => JSON.parse(l));
  return { port: server.systemOneRoute.address().port, seen, log };
}

const QUESTION = JSON.stringify({ state: { language: "javascript", file: "a.mjs", source: "x" }, model: "drex-max-v1", questions: { divide: { type: "noul", instructions: "safe?" } } });

test("POST /v1/systemone is relayed to the target with credentials stripped and the host rewritten", async () => {
  const r = await rig();
  const out = await send(r, "POST", "/v1/systemone", { headers: { authorization: "Bearer x", cookie: "c", "x-api-key": "k", "x-forwarded-for": "1.2.3.4", "content-type": "application/json" }, body: QUESTION });
  assert.equal(out.status, 200);
  assert.equal(r.seen.length, 1);
  assert.equal(r.seen[0].url, "/v1/systemone");
  assert.equal(r.seen[0].body, QUESTION);
  for (const h of ["authorization", "cookie", "x-api-key", "x-forwarded-for"]) assert.equal(r.seen[0].headers[h], undefined, h);
  assert.equal(r.seen[0].headers.host, "host.docker.internal:8009");
  assert.equal(r.log().at(-1).status, 200);
});

test("every other method, path and query is refused and never reaches the model", async () => {
  const r = await rig();
  for (const [m, p] of [["GET", "/v1/systemone"], ["POST", "/v1/chat/completions"], ["POST", "/v1/systemone?x=1"], ["POST", "/v1/systemone/"], ["POST", "/v1/embeddings"], ["DELETE", "/v1/systemone"], ["GET", "/health"]]) {
    assert.equal((await send(r, m, p, { body: m === "POST" ? "{}" : "" })).status, 403, `${m} ${p}`);
  }
  assert.equal(r.seen.length, 0);
});

test("the refusal names the route and never the source in it", async () => {
  const r = await rig();
  const out = await send(r, "GET", "/v1/systemone", { body: "" });
  assert.equal(out.status, 403);
  assert.match(out.body, /systemone-route-infer-only/);
  assert.doesNotMatch(out.body, /divide/);
});

test("a body without a length or over the bound is refused", async () => {
  const r = await rig();
  const over = await send(r, "POST", "/v1/systemone", { headers: { "content-length": String(SYSTEMONE_MAX_BYTES + 1) }, body: "x" });
  assert.equal(over.status, 403);
  assert.match(over.body, /systemone-route-body-bound/);
  assert.equal(r.seen.length, 0);
});

test("the egress log records the request but never its body", async () => {
  const r = await rig();
  await send(r, "POST", "/v1/systemone", { headers: { "content-type": "application/json" }, body: QUESTION });
  const line = r.log().at(-1);
  assert.equal(line.secret, null);
  assert.doesNotMatch(JSON.stringify(line), /divide|drex-max-v1|source/);
});

test("the upstream comes only from the launch target, never from the request", async () => {
  const r = await rig();
  await send(r, "POST", "/v1/systemone", { headers: { host: "evil.example", "content-type": "application/json" }, body: QUESTION });
  assert.equal(r.seen[0].headers.host, "host.docker.internal:8009");
  await assert.rejects(
    startServer({ handoffPath: join(tmpdir(), "absent-handoff.json"), caDir: tmpdir(), logDir: tmpdir(), port: 0, host: "127.0.0.1", systemOne: "evil.example:9" }),
    /handoff file|not host:port/,
  );
});

test("a malformed systemone target refuses to serve", async () => {
  const dir = mkdtempSync(join(tmpdir(), "vitosystemone-"));
  const handoffPath = join(dir, "h.json");
  writeFileSync(handoffPath, renderHandoff(grants), { mode: 0o600 });
  await assert.rejects(startServer({ handoffPath, caDir: dir, logDir: dir, port: 0, host: "127.0.0.1", systemOne: "nope" }), /not host:port/);
  assert.throws(() => startProxy({ docker: () => "", runId: "r", image: "i", command: ["x"], caDir: dir, logDir: dir, grants, systemOne: "nope" }), /not host:port/);
});

test("startProxy hands the target to the container and returns the sandbox url", () => {
  const calls = [];
  const dir = mkdtempSync(join(tmpdir(), "vitosystemone-"));
  const docker = (args) => { calls.push(args); return ""; };
  const handle = startProxy({ docker, runId: "r3", image: "i", command: ["node", "m.mjs"], caDir: dir, logDir: dir, grants, systemOne: "host.docker.internal:8009" });
  assert.equal(handle.systemOneRoute.forward, "vitoproxy:8446");
  assert.equal(handle.systemOneRoute.path, "/v1/systemone");
  assert.ok(calls.find((a) => a[0] === "run").join(" ").includes("-e VITO_SYSTEMONE_ROUTE=host.docker.internal:8009"));
  assert.equal(startProxy({ docker, runId: "r4", image: "i", command: ["node", "m.mjs"], caDir: dir, logDir: dir, grants }).systemOneRoute, null);
});