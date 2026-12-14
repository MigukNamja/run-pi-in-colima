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
import { tempDir } from "./proxylifecycle-fixture.mjs";
import { awaitCond } from "../../../harness/lib/awaitcond.mjs";

const FAKE_TOKEN = "ghfake-readonly-token-0000";
const haveTools = spawnSync("haproxy", ["-v"]).status === 0 && spawnSync("openssl", ["version"]).status === 0;
const seen = [];
let dir;
let mock;
let proxy;
let ports;
let ca;

function freePort() {
  return new Promise((resolve) => {
    const s = net.createServer().listen(0, "127.0.0.1", () => {
      const { port } = s.address();
      s.close(() => resolve(port));
    });
  });
}

function call(method, path, { body, headers = {}, full = false } = {}) {
  return new Promise((resolve, reject) => {
    const req = https.request({ host: "localhost", port: ports.tls, method, path, ca, headers }, (res) => {
      const chunks = [];
      res.on("data", (c) => chunks.push(c));
      res.on("end", () => resolve(full ? { status: res.statusCode, body: Buffer.concat(chunks).toString() } : res.statusCode));
    });
    req.on("error", reject);
    req.end(body);
  });
}

async function waitListening(port) {
  await awaitCond("haproxy to accept connections", () => new Promise((r) => net.connect(port, "127.0.0.1").on("connect", function () { this.destroy(); r(true); }).on("error", () => r(false))), {});
}

before(async () => {
  if (!haveTools) return;
  dir = tempDir("pl-ghroute-");
  const { caFile, pemFile } = writeGithubCa(dir);
  ca = readFileSync(caFile);
  const pem = readFileSync(pemFile);
  mock = https.createServer({ key: pem, cert: pem }, (req, res) => {
    req.resume();
    req.on("end", () => {
      seen.push({ method: req.method, url: req.url, host: req.headers.host, auth: req.headers.authorization ?? null });
      res.writeHead(200).end("{}");
    });
  });
  await new Promise((r) => mock.listen(0, "127.0.0.1", r));
  const up = String(mock.address().port);
  ports = { plain: await freePort(), tls: await freePort() };
  const cfg = haproxyConfig({ providers: {} }, { [GITHUB_TOKEN_NAME]: FAKE_TOKEN }, {
    github: { gitHost: "localhost", gitPort: up, apiHost: "localhost", apiPort: up, caFile, plainPort: ports.plain, tlsPort: ports.tls, pemPath: pemFile },
  });
  const cfgPath = join(dir, "haproxy.cfg");
  writeFileSync(cfgPath, cfg);
  const check = await runCaptured("haproxy", ["-c", "-f", cfgPath], { env: { ...process.env, [GITHUB_TOKEN_NAME]: FAKE_TOKEN } });
  assert.equal(check.status, 0, `haproxy -c: ${check.stdout}${check.stderr}`);
  proxy = spawn("haproxy", ["-f", cfgPath, "-db"], { env: { ...process.env, [GITHUB_TOKEN_NAME]: FAKE_TOKEN }, stdio: "ignore" });
  await waitListening(ports.tls);
});

after(() => {
  proxy?.kill();
  mock?.close();
  if (dir) rmSync(dir, { recursive: true, force: true });
});

test("github route e2e: reads pass with the proxy's credential, the client's is stripped", async () => {
  if (!haveTools) return;
  const client = { Authorization: "Bearer client-smuggled" };
  assert.equal(await call("GET", "/org/repo.git/info/refs?service=git-upload-pack", { headers: client }), 200);
  assert.equal(await call("POST", "/org/repo.git/git-upload-pack", { body: "0000", headers: client }), 200);
  assert.equal(await call("GET", "/api/v3/repos/org/repo/issues", { headers: client }), 200);
  assert.equal(await call("POST", "/api/graphql", { body: '{"query":"query { viewer { login } }"}', headers: client }), 200);
  assert.ok(seen.every((s) => s.auth && !s.auth.includes("client-smuggled")));
  const git = seen.find((s) => s.url.includes("upload-pack"));
  assert.equal(git.auth, `Basic ${Buffer.from(`x-access-token:${FAKE_TOKEN}`).toString("base64")}`);
  const api = seen.find((s) => s.url.startsWith("/repos/"));
  assert.equal(api.auth, `Bearer ${FAKE_TOKEN}`);
  assert.equal(api.host, "localhost");
});

test("github route e2e: /api/v3/meta is answered locally with installed_version and never reaches the upstream", async () => {
  if (!haveTools) return;
  const before = seen.length;
  const res = await call("GET", "/api/v3/meta", { full: true });
  assert.equal(res.status, 200);
  assert.match(JSON.parse(res.body).installed_version, /^\d+\.\d+\.\d+$/);
  assert.equal(seen.length, before);
  assert.equal(await call("POST", "/api/v3/meta"), 403);
});

test("github route e2e: every denied shape is a 403 and never reaches the upstream", async () => {
  if (!haveTools) return;
  const before = seen.length;
  const denied = [
    ["GET", "/org/repo.git/info/refs?service=git-receive-pack"],
    ["POST", "/org/repo.git/git-receive-pack"],
    ["POST", "/api/v3/repos/org/repo/issues"],
    ["PUT", "/api/v3/repos/org/repo/issues/1/lock"],
    ["PUT", "/org/repo.git/git-upload-pack"],
    ["PATCH", "/api/v3/repos/org/repo/issues/1"],
    ["DELETE", "/api/v3/repos/org/repo/issues/1"],
    ["POST", "/api/graphql", '{"query":"mutation { createIssue }"}'],
    ["POST", "/api/graphql", '{"query":"\\tmutation IssueCreate { x }"}'],
    ["POST", "//api//graphql", '{"query":"mutation { x }"}'],
    ["GET", "/api/v3/%2e%2e/%2fx"],
  ];
  for (const [method, path, body] of denied) assert.equal(await call(method, path, { body }), 403, `${method} ${path}`);
  assert.equal(seen.length, before);
});
