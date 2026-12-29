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
import { parseSearchTarget, searchRefusal, SEARCH_MAX_URL_BYTES, SEARCH_PATH } from "../../src/vitoproxy/vitoproxy-searchroute.mjs";
import { startProxy } from "../../src/vitoproxy/vitoproxy-lifecycle.mjs";
import { send } from "./vitoproxy-routesend.mjs";

const grants = parseGrants([{ name: "T", value: "v", hosts: ["api.one.test"], header: "x-a" }]);
const closers = [];
after(() => closers.forEach((c) => c.close()));

async function rig() {
  const seen = [];
  const searxng = http.createServer((req, res) => {
    seen.push({ method: req.method, url: req.url, headers: req.headers });
    res.end('{"results":[]}');
  });
  await new Promise((r) => searxng.listen(0, "127.0.0.1", r));
  const dir = mkdtempSync(join(tmpdir(), "vitosearch-"));
  const handoffPath = join(dir, "h.json");
  writeFileSync(handoffPath, renderHandoff(grants), { mode: 0o600 });
  const logDir = join(dir, "log");
  const searchUpstream = () => ({ host: "127.0.0.1", port: searxng.address().port, secure: false });
  const server = await startServer({ handoffPath, caDir: dir, logDir, port: 0, host: "127.0.0.1", search: "host.docker.internal:8888", searchPort: 0, searchUpstream });
  closers.push(server, searxng);
  const log = () => readFileSync(join(logDir, LOG_FILE), "utf8").trim().split("\n").map((l) => JSON.parse(l));
  return { port: server.searchRoute.address().port, seen, log };
}

test("the search target parses host:port only", () => {
  assert.deepEqual(parseSearchTarget("host.docker.internal:8888"), { host: "host.docker.internal", port: 8888 });
  for (const bad of ["", "host", "host:0", "host:70000", "http://h:8888", "h:8888/x", null]) assert.equal(parseSearchTarget(bad), null, String(bad));
});

test("searchRefusal names the one refusal each malformed request earns", () => {
  const req = (method, url, headers = {}) => ({ method, url, headers });
  assert.equal(searchRefusal(req("POST", "/search?q=1")), "search-route-get-only");
  assert.equal(searchRefusal(req("GET", "/")), "search-route-search-only");
  assert.equal(searchRefusal(req("GET", "/search/")), "search-route-search-only");
  assert.equal(searchRefusal(req("GET", "http://host.docker.internal:8888/search")), "search-route-search-only");
  assert.equal(searchRefusal(req("GET", `${SEARCH_PATH}?q=${"x".repeat(SEARCH_MAX_URL_BYTES)}`)), "search-route-url-bound");
  assert.equal(searchRefusal(req("GET", SEARCH_PATH, { "content-length": "5" })), "search-route-body-bound");
  assert.equal(searchRefusal(req("GET", SEARCH_PATH, { "transfer-encoding": "chunked" })), "search-route-body-bound");
  assert.equal(searchRefusal(req("GET", `${SEARCH_PATH}?q=hello&format=json`)), null);
});

test("GET /search is relayed with the query intact and credentials stripped", async () => {
  const r = await rig();
  const out = await send(r, "GET", "/search?q=hello&format=json", { headers: { authorization: "Bearer x", cookie: "c", "x-api-key": "k", "x-forwarded-for": "1.2.3.4" } });
  assert.equal(out.status, 200);
  assert.equal(r.seen.length, 1);
  assert.equal(r.seen[0].method, "GET");
  assert.equal(r.seen[0].url, "/search?q=hello&format=json");
  for (const h of ["authorization", "cookie", "x-api-key", "x-forwarded-for"]) assert.equal(r.seen[0].headers[h], undefined, h);
  assert.equal(r.seen[0].headers.host, "host.docker.internal:8888");
  assert.equal(r.log().at(-1).status, 200);
});

test("every other method, path and query is refused and never reaches SearXNG", async () => {
  const r = await rig();
  for (const [m, p] of [["POST", "/search?q=1"], ["PUT", "/search?q=1"], ["DELETE", "/search"], ["GET", "/"], ["GET", "/search/"], ["GET", "/health"], ["GET", "/preferences"], ["GET", "/searchx"]]) {
    assert.equal((await send(r, m, p, { body: m === "POST" || m === "PUT" ? "{}" : "" })).status, 403, `${m} ${p}`);
  }
  assert.equal(r.seen.length, 0);
});

test("a request carrying a body is refused even on the search path", async () => {
  const r = await rig();
  const out = await send(r, "GET", "/search?q=1", { headers: { "content-length": "5" }, body: "hello" });
  assert.equal(out.status, 403);
  assert.match(out.body, /search-route-body-bound/);
  assert.equal(r.seen.length, 0);
});

test("a malformed search target refuses to serve", async () => {
  const dir = mkdtempSync(join(tmpdir(), "vitosearch-"));
  const handoffPath = join(dir, "h.json");
  writeFileSync(handoffPath, renderHandoff(grants), { mode: 0o600 });
  await assert.rejects(startServer({ handoffPath, caDir: dir, logDir: dir, port: 0, host: "127.0.0.1", search: "nope" }), /not host:port/);
  assert.throws(() => startProxy({ docker: () => "", runId: "r", image: "i", command: ["x"], caDir: dir, logDir: dir, grants, search: "nope" }), /not host:port/);
});

test("startProxy hands the target to the container and returns the sandbox url", () => {
  const calls = [];
  const dir = mkdtempSync(join(tmpdir(), "vitosearch-"));
  const docker = (args) => { calls.push(args); return ""; };
  const handle = startProxy({ docker, runId: "r1", image: "i", command: ["node", "m.mjs"], caDir: dir, logDir: dir, grants, search: "host.docker.internal:8888" });
  assert.equal(handle.searchRoute.forward, "vitoproxy:8448");
  assert.equal(handle.searchRoute.path, "/search");
  assert.ok(calls.find((a) => a[0] === "run").join(" ").includes("-e VITO_SEARXNG_ROUTE=host.docker.internal:8888"));
  assert.equal(startProxy({ docker, runId: "r2", image: "i", command: ["node", "m.mjs"], caDir: dir, logDir: dir, grants }).searchRoute, null);
});