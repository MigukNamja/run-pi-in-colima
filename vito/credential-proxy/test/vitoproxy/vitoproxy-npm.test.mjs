import { test, after } from "node:test";
import assert from "node:assert/strict";
import https from "node:https";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startServer } from "../../src/vitoproxy/vitoproxy-main.mjs";
import { LOG_FILE } from "../../src/vitoproxy/vitoproxy-server.mjs";
import { renderHandoff } from "../../src/vitoproxy/vitoproxy-handoff.mjs";
import { parseGrants } from "../../src/vitoproxy/vitoproxy-policy.mjs";
import { mintLeaf } from "../../src/vitoproxy/vitoproxy-leaf.mjs";
import { vitoproxyNpmClientEnv, wantsNpmRoute } from "../../src/vitoproxy/vitoproxy-npm.mjs";
import { HAS_OPENSSL, makeCa } from "./vitoproxy-fixture.mjs";

const opts = { skip: !HAS_OPENSSL && "openssl absent" };
const grants = parseGrants([{ name: "GH", value: "ghp-secret", hosts: ["github.com"], header: "authorization", scheme: "Bearer" }]);
const closers = [];
after(() => closers.forEach((c) => c.close()));

async function rig() {
  const ca = makeCa();
  const seen = [];
  const registry = https.createServer(mintLeaf({ host: "registry.npmjs.org", ...ca }), (req, res) => {
    seen.push({ method: req.method, url: req.url, headers: req.headers });
    res.end("tarball");
  });
  await new Promise((r) => registry.listen(0, "127.0.0.1", r));
  const dir = mkdtempSync(join(tmpdir(), "vitonpm-"));
  const handoffPath = join(dir, "h.json");
  writeFileSync(handoffPath, renderHandoff(grants), { mode: 0o600 });
  const caDir = join(dir, "ca");
  const logDir = join(dir, "log");
  const upstream = (host, port) => ({ host: "127.0.0.1", port: registry.address().port, secure: true, ca: readFileSync(ca.caCert) });
  const server = await startServer({ handoffPath, caDir: ca.dir, logDir, port: 0, host: "127.0.0.1", npm: true, npmPort: 0, npmUpstream: upstream });
  closers.push(server, registry);
  const log = () => readFileSync(join(logDir, LOG_FILE), "utf8").trim().split("\n").map((l) => JSON.parse(l));
  return { port: server.npmRoute.address().port, seen, log, ca: readFileSync(ca.caCert) };
}

const send = ({ port, ca }, method, path, headers = {}) => new Promise((resolve, reject) => {
  const req = https.request({ host: "127.0.0.1", port, method, path, headers, ca, servername: "vitoproxy" }, (res) => {
    let body = "";
    res.on("data", (c) => { body += c; });
    res.on("end", () => resolve({ status: res.statusCode, body }));
  });
  req.on("error", reject);
  req.end();
});

test("the npm env names the proxy alias registry, the CA and keeps the alias off the proxy", () => {
  const env = vitoproxyNpmClientEnv("/ca/ca.crt");
  assert.equal(env.npm_config_registry, "https://vitoproxy:8444/");
  assert.equal(env.npm_config_cafile, "/ca/ca.crt");
  for (const k of ["NO_PROXY", "no_proxy", "npm_config_noproxy"]) assert.match(env[k], /vitoproxy/);
});

test("the route is wanted only when a grant binds a GitHub host", () => {
  assert.equal(wantsNpmRoute(grants), true);
  assert.equal(wantsNpmRoute(parseGrants([{ name: "T", value: "v", hosts: ["api.one.test"], header: "x-a" }])), false);
});

test("a GET reaches the registry without credentials and is logged without a secret", opts, async () => {
  const r = await rig();
  const res = await send(r, "GET", "/left-pad/-/left-pad-1.0.0.tgz", { authorization: "Bearer x", cookie: "a=b", "x-forwarded-for": "1.2.3.4" });
  assert.deepEqual([res.status, res.body], [200, "tarball"]);
  const [seen] = r.seen;
  assert.equal(seen.url, "/left-pad/-/left-pad-1.0.0.tgz");
  assert.equal(seen.headers.host, "registry.npmjs.org");
  for (const h of ["authorization", "cookie", "x-forwarded-for"]) assert.equal(seen.headers[h], undefined);
  assert.deepEqual(r.log().at(-1), { host: "registry.npmjs.org", port: 443, method: "read", status: 200, bytes: 7, secret: null });
});

test("a write is refused before it leaves the proxy", opts, async () => {
  const r = await rig();
  const res = await send(r, "POST", "/-/npm/v1/security/advisories/bulk");
  assert.equal(res.status, 403);
  assert.equal(r.seen.length, 0);
  assert.equal(r.log().at(-1).status, 403);
});
