import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { guardHookPath } from "../.github/scripts/suite-guard.mjs";

const runFixture = (name, source, envExtra = {}) => {
  const dir = mkdtempSync(join(tmpdir(), "noegress-"));
  try {
    const file = join(dir, name);
    writeFileSync(file, source);
    const env = { ...process.env, ...envExtra };
    delete env.NODE_OPTIONS;
    env.NODE_OPTIONS = `--require ${guardHookPath()}`;
    const started = Date.now();
    const r = spawnSync(process.execPath, [file], { encoding: "utf8", timeout: 20000, env });
    return { status: r.status, signal: r.signal, stdout: r.stdout ?? "", stderr: r.stderr ?? "", elapsedMs: Date.now() - started };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
};

const PUBLIC_DIAL_FIXTURE = `
"use strict";
const net = require("node:net");
const tls = require("node:tls");
const dns = require("node:dns");
const http = require("node:http");
const https = require("node:https");
const dgram = require("node:dgram");
const lines = [];
const attempt = (label, fn) => {
  try { fn(); lines.push(label + " ALLOWED"); }
  catch (err) { lines.push(label + " " + (err.code ?? "NO-CODE") + " :: " + err.message); }
};
attempt("net-connect-ip", () => net.connect(80, "192.0.2.1"));
attempt("net-connect-object", () => net.createConnection({ host: "192.0.2.1", port: 80 }));
attempt("tls-connect", () => tls.connect({ host: "192.0.2.1", port: 443 }));
attempt("http-get-url", () => http.get("http://192.0.2.1/"));
attempt("http-get-host-port", () => http.get({ host: "192.0.2.1:80", path: "/" }));
attempt("https-get-url", () => https.get("https://192.0.2.1/"));
attempt("dns-lookup", () => dns.lookup("example.com"));
attempt("dns-resolve4", () => dns.resolve4("example.com"));
attempt("dns-promises-resolve", () => dns.promises.resolve4("example.com"));
attempt("fetch-url", () => fetch("http://example.com/"));
attempt("fetch-request-object", () => fetch(new Request("http://example.com/")));
const udp = dgram.createSocket("udp4");
attempt("dgram-send", () => udp.send(Buffer.from("x"), 53, "192.0.2.1"));
udp.close();
process.stdout.write(lines.join("\\n") + "\\n");
`;

const LOOPBACK_FIXTURE = `
"use strict";
const net = require("node:net");
const dns = require("node:dns");
const http = require("node:http");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const listenPort = (server, options) => new Promise((resolve, reject) => {
  server.once("error", reject);
  server.listen(options, () => resolve(server.address().port));
});
const rawServer = (handler) => net.createServer((c) => { c.on("error", () => {}); handler(c); });
const httpHello = (c) => c.end("HTTP/1.1 200 OK\\r\\nContent-Length: 2\\r\\n\\r\\nhi");
const dial = (options) => new Promise((resolve, reject) => {
  const s = net.connect(options);
  s.once("connect", () => { s.destroy(); resolve(); });
  s.once("error", reject);
});
const main = async () => {
  const results = [];
  const step = async (label, fn) => {
    try { await fn(); results.push(label + " ok"); }
    catch (err) { results.push(label + " FAILED " + (err.code ?? err.message)); }
  };
  const tcpServer = rawServer(httpHello);
  const port = await listenPort(tcpServer, { port: 0, host: "127.0.0.1" });
  const tcpServer6 = rawServer(httpHello);
  await listenPort(tcpServer6, { port, host: "::1" });
  await step("tcp-127", () => dial({ port, host: "127.0.0.1" }));
  await step("tcp-127-8-range", async () => {
    const s7 = rawServer(httpHello);
    const p7 = await listenPort(s7, { port: 0, host: "127.0.0.7" });
    try { await dial({ port: p7, host: "127.0.0.7" }); } finally { s7.close(); }
  });
  await step("tcp-ipv6", async () => {
    const s6 = rawServer(httpHello);
    const p6 = await listenPort(s6, { port: 0, host: "::1" });
    try { await dial({ port: p6, host: "::1" }); } finally { s6.close(); }
  });
  await step("tcp-localhost-name", () => dial({ port, host: "localhost" }));
  await step("http-loopback", () => new Promise((resolve, reject) => {
    http.get("http://127.0.0.1:" + port + "/", (res) => { res.resume(); res.once("end", resolve); }).once("error", reject);
  }));
  await step("fetch-loopback", async () => {
    const res = await fetch("http://localhost:" + port + "/");
    await res.arrayBuffer();
  });
  await step("dns-lookup-localhost", () => new Promise((resolve, reject) => {
    dns.lookup("localhost", (err, address) => (err ? reject(err) : resolve(address)));
  }));
  await step("unix-socket", async () => {
    const sockPath = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "egsock-")), "guard.sock");
    const u = rawServer(httpHello);
    await new Promise((resolve, reject) => { u.once("error", reject); u.listen(sockPath, resolve); });
    try { await dial({ path: sockPath }); } finally { u.close(); fs.rmSync(path.dirname(sockPath), { recursive: true, force: true }); }
  });
  tcpServer.close();
  tcpServer6.close();
  process.stdout.write(results.join("\\n") + "\\n");
};
main().catch((err) => { process.stderr.write(String(err) + "\\n"); process.exit(1); });
`;
test("the egress guard names the host and the remedy when a dial leaves loopback", () => {
  const r = runFixture("public.cjs", PUBLIC_DIAL_FIXTURE);
  assert.equal(r.status, 0, `fixture exited ${r.status}: ${r.stderr}`);
  for (const label of ["net-connect-ip", "net-connect-object", "tls-connect", "http-get-url", "http-get-host-port", "https-get-url", "dns-lookup", "dns-resolve4", "dns-promises-resolve", "fetch-url", "fetch-request-object", "dgram-send"]) {
    const line = r.stdout.split("\n").find((l) => l.startsWith(`${label} `));
    assert.ok(line, `${label} produced no result line`);
    assert.match(line, /ERR_TEST_EGRESS_DENIED/, `${label} must be refused by code: ${line}`);
  }
  assert.match(r.stdout, /net-connect-ip ERR_TEST_EGRESS_DENIED :: .*192\.0\.2\.1/, "the refusal must name the host");
  assert.match(r.stdout, /RPI_TEST_EGRESS=1/, "the refusal must name the opt-in remedy");
  assert.match(r.stdout, /127\.0\.0\.0\/8/, "the refusal must name the loopback remedy");
  assert.ok(r.elapsedMs < 15000, `refusals must be immediate, took ${r.elapsedMs}ms`);
});

test("loopback dials, unix sockets and localhost resolution pass the guard", () => {
  const r = runFixture("loopback.cjs", LOOPBACK_FIXTURE);
  assert.equal(r.status, 0, `fixture exited ${r.status}: ${r.stderr}`);
  for (const label of ["tcp-127", "tcp-127-8-range", "tcp-ipv6", "http-loopback", "fetch-loopback", "dns-lookup-localhost", "unix-socket"]) {
    const line = r.stdout.split("\n").find((l) => l.startsWith(`${label} `));
    assert.ok(line, `${label} produced no result line`);
    assert.match(line, / ok$/, `${label} must pass: ${line}`);
  }
  assert.doesNotMatch(r.stdout, /ERR_TEST_EGRESS_DENIED/);
});

test("a name that is not loopback is refused before resolution, whatever it resolves to", () => {
  const r = runFixture("stubdns.cjs", `
"use strict";
const net = require("node:net");
const dns = require("node:dns");
const lines = [];
const attempt = (label, fn) => {
  try { fn(); lines.push(label + " ALLOWED"); }
  catch (err) { lines.push(label + " " + (err.code ?? "NO-CODE") + " :: " + err.message); }
};
attempt("connect-by-name", () => net.connect({ host: "example.invalid", port: 80 }));
attempt("lookup-by-name", () => dns.lookup("example.invalid"));
process.stdout.write(lines.join("\\n") + "\\n");
`);
  assert.equal(r.status, 0, `fixture exited ${r.status}: ${r.stderr}`);
  for (const label of ["connect-by-name", "lookup-by-name"]) {
    const line = r.stdout.split("\n").find((l) => l.startsWith(`${label} `));
    assert.ok(line, `${label} produced no result line`);
    assert.match(line, /ERR_TEST_EGRESS_DENIED/, `${label} must be refused: ${line}`);
    assert.match(line, /example\.invalid/, `${label} must name the host: ${line}`);
  }
});

test("RPI_TEST_EGRESS=1 disarms the guard so a marked integration dial runs", () => {
  const r = runFixture(
    "optin.cjs",
    `
"use strict";
const net = require("node:net");
let outcome;
try {
  const s = net.connect(80, "192.0.2.1");
  outcome = new Promise((resolve) => {
    s.once("connect", () => resolve("CONNECTED"));
    s.once("error", (e) => resolve(e.code ?? "ERR"));
    s.setTimeout(2500, () => resolve("STILL-WAITING"));
  });
} catch (err) {
  outcome = Promise.resolve("SYNC " + (err.code ?? err.message));
}
outcome.then((code) => { process.stdout.write("OUTCOME " + code + "\\n"); process.exit(0); });
`,
    { RPI_TEST_EGRESS: "1" },
  );
  assert.equal(r.status, 0, `fixture exited ${r.status}: ${r.stderr}`);
  const line = r.stdout.split("\n").find((l) => l.startsWith("OUTCOME "));
  assert.ok(line, "the opt-in fixture produced no outcome");
  assert.doesNotMatch(line, /ERR_TEST_EGRESS_DENIED/, `the opt-in must not be refused by the guard: ${line}`);
});
