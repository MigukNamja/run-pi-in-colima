import { homedir } from "node:os";
import { test } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import net from "node:net";
import { existsSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createLogWriter, startEgressProxy } from "../../src/proxylifecycle/proxylifecycle-egressproxy.mjs";
import { egressClientEnv, egressProbeScript, runEgressLogProbe } from "../../src/proxylifecycle/proxylifecycle-egresslog.mjs";
import { tempDir } from "./proxylifecycle-fixture.mjs";
import { awaitCond } from "../../../harness/lib/awaitcond.mjs";

const lines = (p) => readFileSync(p, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l));
const until = (fn) => awaitCond("the egress log condition", fn, {});

async function echoServer() {
  const s = net.createServer((c) => c.on("data", (d) => c.end(`echo:${d}`)));
  await new Promise((r) => s.listen(0, "127.0.0.1", r));
  return s;
}

test("CONNECT through the proxy is logged with fqdn, ip, port, proto and bytes", async () => {
  const dir = tempDir("egress-");
  const logPath = join(dir, "egress.log");
  const echo = await echoServer();
  const proxy = await startEgressProxy({ port: 0, host: "127.0.0.1", logPath });
  const target = `localhost:${echo.address().port}`;
  const sock = net.connect(proxy.address().port, "127.0.0.1");
  let got = "";
  let err = null;
  sock.on("data", (d) => (got += d));
  sock.on("error", (e) => { err = e; });
  sock.write(`CONNECT ${target} HTTP/1.1\r\nHost: ${target}\r\n\r\n`);
  await until(() => got.includes("200"));
  sock.write("hello");
  await until(() => got.includes("echo:hello"));
  sock.destroy();
  await until(() => existsSync(logPath) && lines(logPath).length === 1);
  const [rec] = lines(logPath);
  assert.equal(rec.fqdn, "localhost");
  assert.match(rec.ip, /^(127\.0\.0\.1|::1)$/);
  assert.equal(rec.port, echo.address().port);
  assert.equal(rec.proto, "connect");
  assert.equal(rec.bytesUp, 5);
  assert.equal(rec.bytesDown, "echo:hello".length);
  assert.ok(!Number.isNaN(Date.parse(rec.ts)));
  assert.equal(statSync(logPath).mode & 0o777, 0o600);
  assert(err === null || err.code === "ECONNRESET", `the tunnel the test tore down closed over ${String(err?.code)}, and a reset over unread bytes is the only race this tolerates`);
  proxy.close();
  proxy.closeAllConnections();
  echo.close();
});

test("plain HTTP through the proxy is logged without method, path or body", async () => {
  const dir = tempDir("egress-");
  const logPath = join(dir, "egress.log");
  const origin = http.createServer((req, res) => res.end("pong"));
  await new Promise((r) => origin.listen(0, "127.0.0.1", r));
  const proxy = await startEgressProxy({ port: 0, host: "127.0.0.1", logPath });
  const body = await new Promise((resolve) => {
    http.get({ host: "127.0.0.1", port: proxy.address().port, path: `http://127.0.0.1:${origin.address().port}/secret/path?q=1` }, (res) => {
      let b = "";
      res.on("data", (d) => (b += d));
      res.on("end", () => resolve(b));
    });
  });
  assert.equal(body, "pong");
  await until(() => existsSync(logPath));
  const [rec] = lines(logPath);
  assert.equal(rec.proto, "http");
  assert.equal(rec.bytesDown, 4);
  assert.ok(!JSON.stringify(rec).includes("secret"));
  proxy.close();
  proxy.closeAllConnections();
  origin.close();
});

test("a refused upstream is logged and answered 502", async () => {
  const dir = tempDir("egress-");
  const logPath = join(dir, "egress.log");
  const dead = net.createServer();
  await new Promise((r) => dead.listen(0, "127.0.0.1", r));
  const port = dead.address().port;
  await new Promise((r) => dead.close(r));
  const proxy = await startEgressProxy({ port: 0, host: "127.0.0.1", logPath });
  const sock = net.connect(proxy.address().port, "127.0.0.1");
  let got = "";
  let err = null;
  sock.on("data", (d) => (got += d));
  sock.on("error", (e) => { err = e; });
  sock.write(`CONNECT 127.0.0.1:${port} HTTP/1.1\r\n\r\n`);
  await until(() => got.includes("502"));
  await until(() => existsSync(logPath));
  assert.notEqual(lines(logPath)[0].status, "ok");
  assert(err === null || err.code === "ECONNRESET", `the proxy closed the refused tunnel over ${String(err?.code)}, and a reset over unread bytes is the only race this tolerates`);
  sock.destroy();
  proxy.close();
  proxy.closeAllConnections();
});

test("the log is size-capped and rotated, never grown past the cap", () => {
  const dir = tempDir("egress-");
  const path = join(dir, "egress.log");
  const write = createLogWriter({ path, maxBytes: 200, keep: 2 });
  for (let i = 0; i < 40; i++) write({ n: i, pad: "x".repeat(30) });
  assert.ok(statSync(path).size <= 200);
  assert.ok(existsSync(`${path}.1`) && existsSync(`${path}.2`) && !existsSync(`${path}.3`));
  assert.equal(statSync(`${path}.1`).mode & 0o777, 0o600);
});

test("client env: explicit proxy, node fetch opted in, sidecars exempt", () => {
  const env = egressClientEnv();
  assert.equal(env.HTTPS_PROXY, "http://egressproxy:3128");
  assert.equal(env.https_proxy, env.HTTPS_PROXY);
  assert.equal(env.NODE_USE_ENV_PROXY, "1");
  assert.deepEqual(env.NO_PROXY.split(","), ["llmproxy", "ghrwproxy", "obsidianproxy", "localhost", "127.0.0.1"]);
});

test("probe: a reachable direct dial or an unlogged tunnel fails it", () => {
  const dir = tempDir("egress-");
  const out = [];
  const run = (stdout) => runEgressLogProbe({ runDocker: () => stdout, network: "n", image: "i", logDir: dir, log: (l) => out.push(l), started: "1700000000" });
  assert.ok(egressProbeScript().includes("/dev/tcp/1.1.1.1/443") && egressProbeScript().includes("CONNECT example.com:443"));
  assert.equal(run("direct reachable\nvia-proxy HTTP/1.1 200 Connection").ok, false);
  assert.equal(run("direct blocked\nvia-proxy ").ok, false, "a probe that never established its own tunnel cannot pass — ok requires the tunnel itself");
  assert.match(out.join("\n"), /direct-dial blocked/);
  assert.equal(run("direct blocked\nvia-proxy HTTP/1.1 200 Connection").ok, false);
});

test("probe: empty or unrecognisable output is a failed proof", () => {
  const dir = tempDir("egress-");
  const run = (stdout) => runEgressLogProbe({ runDocker: () => stdout, network: "n", image: "i", logDir: dir, log: () => {}, started: "1700000000" });
  for (const stdout of ["", "via-proxy \n", "some error occurred\n", "direct blocked\n"]) {
    const v = run(stdout);
    assert.equal(v.ok, false, JSON.stringify(stdout));
    assert.equal(v.readable, false);
  }
});

test("probe: the proof passes on this run's own record and refuses a stale one", () => {
  const dir = tempDir("egress-");
  const record = (ts) => JSON.stringify({ ts, fqdn: "example.com", port: 443, proto: "connect", status: "ok" });
  const run = (stdout) => runEgressLogProbe({ runDocker: () => stdout, network: "n", image: "i", logDir: dir, log: () => {}, started: "1700000000" });
  const connected = "direct blocked\nvia-proxy HTTP/1.1 200 Connection";
  writeFileSync(join(dir, "egress.log"), `${record("2020-01-01T00:00:00.000Z")}\n`);
  assert.equal(run(connected).ok, false, "a record from before the run's start cannot prove this run's tunnel was logged");
  writeFileSync(join(dir, "egress.log"), `${record("2020-01-01T00:00:00.000Z")}\n${record("2023-11-14T22:13:30.000Z")}\n`);
  assert.equal(run(connected).ok, true, "the run's own record, dated after its start, passes the proof");
});

import { haproxyConfig, loadKeys, deriveStoreFromModels, startProxyLifecycle } from "../../src/proxylifecycle/proxylifecycle.mjs";
import { FIXTURE_MODELS, fakeDockerFor, writeStoreDir } from "./proxylifecycle-fixture.mjs";

function lifecycleDocker(storeDir) {
  const main = fakeDockerFor(haproxyConfig(deriveStoreFromModels({ providers: { greenpt: FIXTURE_MODELS.providers.greenpt } }), loadKeys(storeDir)));
  let net = "";
  const calls = [];
  const fn = (args) => {
    calls.push(args);
    if (args[0] === "network" && args[1] === "create") net = args[args.length - 1];
    if (args[0] === "inspect" && args.join(" ").includes("Networks")) return `${net} bridge`;
    return main(args);
  };
  fn.calls = calls;
  return fn;
}

function egressStore() {
  const storeDir = join(tempDir("pl-eg-"), "store");
  writeStoreDir(storeDir, deriveStoreFromModels({ providers: { greenpt: FIXTURE_MODELS.providers.greenpt } }), "GREENPT_API_KEY=sk-greenpt-real\n");
  return storeDir;
}

test("startProxyLifecycle with egressLog: an internal network, one logging sidecar with the log bind-mounted from the host", async () => {
  const storeDir = egressStore();
  const logDir = join(homedir(), ".cache", "run-pi-in-colima", "logs", "egress");
  const docker = lifecycleDocker(storeDir);
  const life = await startProxyLifecycle({ storeDir, docker, internalNetwork: true, egressLog: { image: "tui-image" }, noSignalHandlers: true });
  const create = docker.calls.find((c) => c[0] === "create" && c.includes("runpi.egresslog=1"));
  assert.equal(create[create.indexOf("--network-alias") + 1], "egressproxy");
  assert.ok(create.includes(`${logDir}:/var/log/egress`));
  assert.ok(docker.calls.some((c) => c.join(" ") === `network connect bridge ${create[create.indexOf("--name") + 1]}`));
  assert.equal(life.egressLog.env.HTTPS_PROXY, "http://egressproxy:3128");
  assert.equal(statSync(logDir).mode & 0o777, 0o700);
  await life.teardown();
  assert.ok(docker.calls.some((c) => c[0] === "rm" && c[2].startsWith("rpi-egress-")));
});

test("startProxyLifecycle with egressLog on a non-internal network refuses and tears down", async () => {
  const storeDir = egressStore();
  const docker = lifecycleDocker(storeDir);
  await assert.rejects(startProxyLifecycle({ storeDir, docker, egressLog: { image: "i" }, noSignalHandlers: true }), /needs internalNetwork/);
  assert.ok(docker.calls.some((c) => c[0] === "network" && c[1] === "rm"));
});
