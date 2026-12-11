import { test } from "node:test";
import assert from "node:assert/strict";
import net from "node:net";
import { spawn } from "node:child_process";
import { mkdirSync, existsSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { createLogWriter, startEgressProxy } from "../../src/proxylifecycle/proxylifecycle-egressproxy.mjs";
import { assertEgressMembership, startEgressSidecar, proveEgressLog } from "../../src/proxylifecycle/proxylifecycle-egresslog.mjs";
import { tempDir } from "./proxylifecycle-fixture.mjs";
import { awaitCond } from "../../../harness/lib/awaitcond.mjs";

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

test("a log write failure is reported on stderr and does not throw", () => {
  const write = createLogWriter({ path: join(tempDir("eg-"), "missing", "e.log") });
  const orig = process.stderr.write;
  let err = "";
  process.stderr.write = (s) => ((err += s), true);
  try {
    write({ a: 1 });
  } finally {
    process.stderr.write = orig;
  }
  assert.match(err, /egress log write failed/);
});

test("a refused rotation is reported on stderr and the writer keeps taking records", () => {
  const dir = tempDir("eg-");
  const path = join(dir, "e.log");
  let err = "";
  const orig = process.stderr.write;
  process.stderr.write = (s) => ((err += s), true);
  try {
    mkdirSync(`${path}.2`, { recursive: true });
    writeFileSync(join(`${path}.2`, "held"), "x");
    const write = createLogWriter({ path, maxBytes: 120, keep: 2 });
    for (let i = 0; i < 6; i++) write({ n: i, pad: "x".repeat(30) });
  } finally {
    process.stderr.write = orig;
  }
  assert.match(err, /egress log rotation failed/);
  assert.equal(process.stderr.write, orig, "the capture is off again, so the tests after this one still hear the sidecar");
  assert.ok(statSync(path).size > 0, "the live log still takes records after a refused rotation");
  assert.ok(existsSync(`${path}.2`), "the generation the rotation could not clear is left where it is");
});

test("run as a script, the proxy listens on EGRESS_PORT and logs to EGRESS_LOG", async () => {
  const port = await freePort();
  const child = spawn(process.execPath, [SCRIPT], { env: { ...process.env, EGRESS_HOST: "127.0.0.1", EGRESS_PORT: String(port), EGRESS_LOG: join(tempDir("eg-"), "e.log") }, stdio: "ignore" });
  let got = "";
  await awaitCond("the egress script to answer a CONNECT", async () => {
    got = await rawExchange(port, "CONNECT nohostport HTTP/1.1\r\n\r\n").catch(() => "");
    return got;
  }, { observe: () => got });
  child.kill();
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
  const orig = process.stderr.write;
  let err = "";
  process.stderr.write = (s) => ((err += s), true);
  try {
    await assert.rejects(startEgressSidecar(docker, { network: "n", runId: "r", started: "1", image: "i", logDir: tempDir("eg-") }), /one door out/);
  } finally {
    process.stderr.write = orig;
  }
  assert.match(err, /egress proxy rpi-egress-r could not be removed \(docker rm -f: rm boom; after docker kill: rm boom\)/);
  assert.ok(docker.calls.some((c) => c[0] === "rm") && docker.calls.some((c) => c[0] === "kill"), "the removal was retried through a kill before it was reported");
});

test("a failed egress probe tears down and throws", async () => {
  let torn = false;
  const opts = { egressLog: { probe: { log: () => {} }, image: "i" } };
  const egress = { logPath: join(tempDir("eg-"), "e.log") };
  await assert.rejects(proveEgressLog(() => "direct reachable", opts, egress, "n", async () => (torn = true), { image: "i" }), /egress log probe failed/);
  assert.equal(torn, true);
});
