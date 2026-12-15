import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import https from "node:https";
import net from "node:net";
import { spawn, spawnSync } from "node:child_process";
import { runCaptured } from "../../../harness/lib/runcaptured.mjs";
import { haproxyConfig } from "../../src/proxylifecycle/proxylifecycle.mjs";
import { GITHUB_TOKEN_NAME, writeGithubCa } from "../../src/proxylifecycle/proxylifecycle-github.mjs";
import { lifecycleNpmClientEnv } from "../../src/proxylifecycle/proxylifecycle-npm.mjs";
import { tempDir } from "./proxylifecycle-fixture.mjs";
import { awaitCond } from "../../../harness/lib/awaitcond.mjs";

const FAKE_TOKEN = "ghfake-readonly-token-0000";
const haveTools = spawnSync("haproxy", ["-v"]).status === 0 && spawnSync("openssl", ["version"]).status === 0;
const seen = [];
let dir;
let mock;
let proxy;
let tlsPort;
let ca;

const freePort = () => new Promise((resolve) => {
  const s = net.createServer().listen(0, "127.0.0.1", () => {
    const { port } = s.address();
    s.close(() => resolve(port));
  });
});

const call = (method, path, headers = {}) => new Promise((resolve, reject) => {
  const req = https.request({ host: "localhost", port: tlsPort, method, path, ca, headers }, (res) => {
    res.resume();
    res.on("end", () => resolve(res.statusCode));
  });
  req.on("error", reject);
  req.end();
});

async function waitListening(port) {
  await awaitCond("haproxy to accept connections", () => new Promise((r) => net.connect(port, "127.0.0.1").on("connect", function () { this.destroy(); r(true); }).on("error", () => r(false))), {});
}

before(async () => {
  if (!haveTools) return;
  dir = tempDir("pl-npmroute-");
  const { caFile, pemFile } = writeGithubCa(dir);
  ca = readFileSync(caFile);
  const pem = readFileSync(pemFile);
  mock = https.createServer({ key: pem, cert: pem }, (req, res) => {
    req.resume();
    req.on("end", () => {
      seen.push({ method: req.method, url: req.url, host: req.headers.host, auth: req.headers.authorization ?? null, cookie: req.headers.cookie ?? null });
      res.writeHead(200).end("{}");
    });
  });
  await new Promise((r) => mock.listen(0, "127.0.0.1", r));
  tlsPort = await freePort();
  const cfg = haproxyConfig({ providers: {} }, {}, {
    npm: { host: "localhost", port: String(mock.address().port), caFile, plainPort: await freePort(), tlsPort, pemPath: pemFile },
  });
  const cfgPath = join(dir, "haproxy.cfg");
  writeFileSync(cfgPath, cfg);
  const check = await runCaptured("haproxy", ["-c", "-f", cfgPath]);
  assert.equal(check.status, 0, `haproxy -c: ${check.stdout}${check.stderr}`);
  proxy = spawn("haproxy", ["-f", cfgPath, "-db"], { stdio: "ignore" });
  await waitListening(tlsPort);
});

after(() => {
  proxy?.kill();
  mock?.close();
  if (dir) rmSync(dir, { recursive: true, force: true });
});

test("npm route: rendered shape — GET only, logged, no credential set", () => {
  const cfg = haproxyConfig({ providers: {} }, {}, { npm: {} });
  assert.match(cfg, /frontend npm/);
  assert.match(cfg, /deny deny_status 403 if !METH_GET/);
  assert.match(cfg, /option httplog/);
  assert.match(cfg, /server upstream registry\.npmjs\.org:443 ssl verify required/);
  const section = cfg.slice(cfg.indexOf("frontend npm"));
  assert.ok(!/set-header Authorization/i.test(section));
  assert.ok(!haproxyConfig({ providers: {} }, {}, {}).includes("frontend npm"));
});

test("npm route: the sidecar's GitHub token never reaches the npm sections", () => {
  const cfg = haproxyConfig({ providers: {} }, { [GITHUB_TOKEN_NAME]: FAKE_TOKEN }, { github: {}, npm: {} });
  const section = cfg.slice(cfg.indexOf("frontend npm"));
  assert.ok(!section.includes(GITHUB_TOKEN_NAME) && !section.includes(FAKE_TOKEN));
});

test("npm client env: registry at the proxy's TLS port, CA pinned", () => {
  const env = lifecycleNpmClientEnv("/x/ca.crt");
  assert.equal(env.npm_config_registry, "https://llmproxy:8444/");
  assert.equal(env.NODE_EXTRA_CA_CERTS, "/x/ca.crt");
});

test("npm route e2e: GET passes with client credentials stripped, nothing injected", async () => {
  if (!haveTools) return;
  assert.equal(await call("GET", "/@scope%2fpkg", { Authorization: "Bearer smuggled", Cookie: "s=1" }), 200);
  assert.equal(await call("GET", "/left-pad/-/left-pad-1.3.0.tgz"), 200);
  assert.ok(seen.length >= 2 && seen.every((s) => s.auth === null && s.cookie === null));
  assert.equal(seen[0].url, "/@scope%2fpkg");
});

test("npm route e2e: every non-GET method is a 403 and never reaches the upstream", async () => {
  if (!haveTools) return;
  const before = seen.length;
  for (const m of ["POST", "PUT", "PATCH", "DELETE", "HEAD"]) assert.equal(await call(m, "/left-pad"), 403, m);
  assert.equal(seen.length, before);
});
