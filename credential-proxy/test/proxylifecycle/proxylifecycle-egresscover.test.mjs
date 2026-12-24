import { test } from "node:test";
import assert from "node:assert/strict";
import net from "node:net";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { spawn } from "node:child_process";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { createLogWriter, startEgressProxy } from "../../src/proxylifecycle/proxylifecycle-egressproxy.mjs";
import { assertEgressMembership, startEgressSidecar, proveEgressLog } from "../../src/proxylifecycle/proxylifecycle-egresslog.mjs";
import { tempDir } from "./proxylifecycle-fixture.mjs";
import { awaitCond } from "../../../harness/lib/awaitcond.mjs";
import { suiteTestTimeoutMs } from "../../../.github/scripts/suite-guard.mjs";

function withStderrCapture(run) {
  const orig = process.stderr.write;
  const err = [];
  process.stderr.write = (s) => (err.push(s), true);
  return Promise.resolve()
    .then(run)
    .then(() => err.join(""), () => err.join(""))
    .finally(() => {
      process.stderr.write = orig;
    });
}

const SCRIPT = fileURLToPath(new URL("../../src/proxylifecycle/proxylifecycle-egressproxy.mjs", import.meta.url));

function rawExchange(port, payload) {
  return new Promise((resolve) => {
    let got = "";
    const sock = net.connect(port, "127.0.0.1", () => sock.write(payload));
    sock.on("data", (d) => (got += d));
    sock.on("error", () => resolve(got));
    sock.on("close", () => resolve(got));
    sock.setTimeout(5000, () => sock.destroy());
  });
}

async function freePort() {
  const s = net.createServer();
  await new Promise((r) => s.listen(0, "127.0.0.1", r));
  const { port } = s.address();
  await new Promise((r) => s.close(r));
  return port;
}

test("a CONNECT target without host:port is answered 400", async () => {
  const proxy = await startEgressProxy({ port: 0, host: "127.0.0.1", logPath: join(tempDir("eg-"), "e.log") });
  const got = await rawExchange(proxy.address().port, "CONNECT nohostport HTTP/1.1\r\n\r\n");
  assert.match(got, /400 Bad Request/);
  proxy.close();
  proxy.closeAllConnections();
});

test("a plain request with a relative target is answered 400, a dead upstream 502", async () => {
  const proxy = await startEgressProxy({ port: 0, host: "127.0.0.1", logPath: join(tempDir("eg-"), "e.log") });
  const p = proxy.address().port;
  assert.match(await rawExchange(p, "GET /x HTTP/1.1\r\nHost: a\r\nConnection: close\r\n\r\n"), /400/);
  const dead = await freePort();
  assert.match(await rawExchange(p, `GET http://127.0.0.1:${dead}/ HTTP/1.1\r\nHost: a\r\nConnection: close\r\n\r\n`), /502/);
  proxy.close();
  proxy.closeAllConnections();
});

test("a malformed CONNECT or absolute-form target is answered 4xx and the proxy still serves a well-formed tunnel", async () => {
  const proxy = await startEgressProxy({ port: 0, host: "127.0.0.1", logPath: join(tempDir("eg-"), "e.log") });
  const p = proxy.address().port;
  for (const target of ["h:0", "h:99999", "h:99999999999999999999"]) {
    assert.match(await rawExchange(p, `CONNECT ${target} HTTP/1.1\r\n\r\n`), /400 Bad Request/, `CONNECT ${target} is refused as a bad target`);
    assert.equal(proxy.listening, true, `the proxy is still listening after CONNECT ${target}`);
  }
  assert.match(await rawExchange(p, "GET http://h:0/ HTTP/1.1\r\nHost: h\r\nConnection: close\r\n\r\n"), /400/, "an absolute-form target with a refused port is a bad request");
  assert.equal(proxy.listening, true, "the proxy is still listening after the absolute-form refusal");
  const echo = net.createServer((s) => s.end("tunneled\n"));
  await new Promise((r) => echo.listen(0, "127.0.0.1", r));
  const got = await rawExchange(p, `CONNECT 127.0.0.1:${echo.address().port} HTTP/1.1\r\n\r\n`);
  assert.match(got, /200 Connection Established/, "the proxy still tunnels a well-formed CONNECT");
  assert.match(got, /tunneled/, "the tunnel carries the upstream's bytes");
  echo.close();
  proxy.close();
  proxy.closeAllConnections();
});

test("a log write failure is reported on stderr and does not throw", async () => {
  const write = createLogWriter({ path: join(tempDir("eg-"), "missing", "e.log") });
  const err = await withStderrCapture(() => write({ a: 1 }));
  assert.ok(err.length > 0, "the write failure is reported on stderr");
  assert.match(err, /egress log write failed/);
});

test("a rotation the filesystem refuses does not throw out of the request and leaves the live log alone", () => {
  const path = join(tempDir("eg-"), "e.log");
  const write = createLogWriter({ path, maxBytes: 8, keep: 1 });
  write({ a: 1 });
  mkdirSync(`${path}.1`);
  assert.doesNotThrow(() => {
    write({ b: 2 });
    write({ c: 3 });
  }, "a rotation the filesystem refuses is reported and swallowed, not thrown into the request that asked for it");
  assert.equal(readFileSync(path, "utf8"), '{"a":1}\n', "the refused rotation leaves the live log holding what it held");
  rmSync(`${path}.1`, { recursive: true, force: true });
  write({ e: 5 });
  assert.equal(readFileSync(path, "utf8"), '{"e":5}\n', "once the rotation can land, the live log starts over from the refused record's size");
});

test("run as a script, the proxy listens on EGRESS_PORT and logs to EGRESS_LOG", async () => {
  const port = await freePort();
  const child = spawn(process.execPath, [SCRIPT], { env: { ...process.env, EGRESS_HOST: "127.0.0.1", EGRESS_PORT: String(port), EGRESS_LOG: join(tempDir("eg-"), "e.log") }, stdio: "ignore" });
  let got = "";
  await awaitCond("the egress script to answer a CONNECT", async () => {
    got = await rawExchange(port, "CONNECT nohostport HTTP/1.1\r\n\r\n").catch(() => "");
    return got;
  }, { budgetMs: suiteTestTimeoutMs() });
  child.kill();
  assert.ok(got.length > 0, `the egress script answered a request while the test waited for it, so the verdict below is one it returned`);
  assert.match(got, /400/);
});

function sidecarDocker({ networks, rmFails }) {
  const calls = [];
  const fn = (args) => {
    calls.push(args);
    if (args[0] === "inspect" && args.join(" ").includes("Networks")) return networks;
    if (args[0] === "inspect") return "true";
    if (args[0] === "rm" && rmFails) throw new Error("rm boom");
    return "";
  };
  fn.calls = calls;
  return fn;
}

test("membership mismatch throws", () => {
  assert.throws(() => assertEgressMembership(sidecarDocker({ networks: "n" }), "c", ["n", "bridge"]), /one door out/);
});

test("an unnamed network in the expectation is refused before docker is asked", () => {
  const docker = sidecarDocker({ networks: "n bridge" });
  assert.throws(() => assertEgressMembership(docker, "c", [undefined, "bridge"]), /whitespace-free/);
  assert.deepEqual(docker.calls, [], "the refusal lands before the container is inspected");
});

test("an expectation carrying whitespace is refused rather than read as two networks", () => {
  assert.throws(() => assertEgressMembership(sidecarDocker({ networks: "bridge n" }), "c", ["bridge n"]), /whitespace-free/);
});

test("a sidecar on the wrong networks is removed; a failing removal is reported, not thrown over the cause", async () => {
  const docker = sidecarDocker({ networks: "n", rmFails: true });
  const err = await withStderrCapture(() =>
    assert.rejects(startEgressSidecar(docker, { network: "n", runId: "r", started: "1", image: "i", logDir: tempDir("eg-") }), /one door out/),
  );
  assert.match(err, /egress proxy rpi-egress-r could not be removed \(docker rm -f: rm boom; after docker kill: rm boom\)/);
  assert.ok(docker.calls.some((c) => c[0] === "rm") && docker.calls.some((c) => c[0] === "kill"), "the removal was retried through a kill before it was reported");
});

test("a failed egress probe tears down and throws", async () => {
  let torn = false;
  const lines = [];
  const note = (l) => lines.push(`  ${l}`);
  const probe = { log: note };
  const opts = { egressLog: { probe, image: "i" } };
  const logDir = tempDir("eg-");
  const egress = { logDir, logPath: join(logDir, "e.log") };
  await assert.rejects(proveEgressLog(() => "direct reachable", opts, egress, { network: "n", teardown: async () => (torn = true), store: { image: "i" }, started: "1700000000" }), /egress log probe failed/);
  assert.equal(torn, true);
  assert.ok(lines.some((l) => /^AFK egress: direct-dial reachable \(expected blocked\)$/.test(l.replace(/^  /, ""))), `the refused proof still names the direct dial it judged (${JSON.stringify(lines)})`);
});

test("a stale record from a previous run does not pass the proof for this run", async () => {
  let torn = false;
  const logDir = tempDir("eg-");
  const stale = JSON.stringify({ ts: "2020-01-01T00:00:00.000Z", fqdn: "example.com", port: 443, proto: "connect", status: "ok" });
  writeFileSync(join(logDir, "egress.log"), `${stale}\n`);
  const egress = { logDir, logPath: join(logDir, "egress.log") };
  const opts = { egressLog: { probe: { log: () => {} }, image: "i" } };
  await assert.rejects(proveEgressLog(() => "direct blocked\nvia-proxy HTTP/1.1 200 Connection", opts, egress, { network: "n", teardown: async () => (torn = true), store: { image: "i" }, started: "1700000000" }), /egress log probe failed/);
  assert.equal(torn, true, "the refused proof still tears the run down");
});
