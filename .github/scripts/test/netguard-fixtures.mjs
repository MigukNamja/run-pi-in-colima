/**
 * Seam: .github/scripts/test/netguard-fixtures.mjs — the shared fixtures for the
 * in-process suite guard's verdicts: runFixture() drives a child node under the
 * guard's require hook, PUBLIC_DIAL_FIXTURE and LOOPBACK_FIXTURE are the
 * guard's dial catalogs. The guard is the test phase's only network closure
 * (#1472): the kernel-level layer that once wrapped subprocesses is gone.
 */

import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { sockDir } from "../../../harness/lib/sockroot.mjs";
import { guardHookPath } from "../../../.github/scripts/suite-guard.mjs";
import { spawnBackstopMs } from "../../../harness/lib/spawnbackstop.mjs";

const runFixture = (name, source, envExtra = {}) => {
  const dir = mkdtempSync(join(tmpdir(), "netguard-"));
  const socks = sockDir("ngsock-");
  try {
    const file = join(dir, name);
    writeFileSync(file, source);
    const env = { ...process.env, GUARD_SOCK_DIR: socks, ...envExtra };
    delete env.NODE_OPTIONS;
    env.NODE_OPTIONS = `--require ${guardHookPath()}`;
    const started = Date.now();
    const r = spawnSync(process.execPath, [file], { encoding: "utf8", timeout: spawnBackstopMs(), env });
    return { status: r.status, signal: r.signal, stdout: r.stdout ?? "", stderr: r.stderr ?? "", elapsedMs: Date.now() - started };
  } finally {
    rmSync(dir, { recursive: true, force: true });
    rmSync(socks, { recursive: true, force: true });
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
    const sockPath = path.join(process.env.GUARD_SOCK_DIR, "guard.sock");
    const u = rawServer(httpHello);
    await new Promise((resolve, reject) => { u.once("error", reject); u.listen(sockPath, resolve); });
    try { await dial({ path: sockPath }); } finally { u.close(); }
  });
  tcpServer.close();
  tcpServer6.close();
  process.stdout.write(results.join("\\n") + "\\n");
};
main().catch((err) => { process.stderr.write(String(err) + "\\n"); process.exit(1); });
`;

const HOST_FORM_FIXTURE = `
"use strict";
const net = require("node:net");
const lines = [];
const attempt = (label, fn) => {
  try {
    const sock = fn();
    if (sock && typeof sock.on === "function") { sock.on("error", () => {}); sock.destroy(); }
    lines.push(label + " ALLOWED");
  } catch (err) { lines.push(label + " " + (err.code ?? "NO-CODE")); }
};
const fetchAttempt = (label, href) => {
  try { fetch(href).catch(() => {}); lines.push(label + " ALLOWED"); }
  catch (err) { lines.push(label + " " + (err.code ?? "NO-CODE")); }
};
attempt("ipv6-public-raw", () => net.connect({ host: "2001:db8::1", port: 9 }));
attempt("ipv6-public-bracketed", () => net.connect({ host: "[2001:db8::1]", port: 9 }));
attempt("name-public-trailing-dots", () => net.connect({ host: "example.com...", port: 9 }));
attempt("ipv6-loopback-raw", () => net.connect({ host: "::1", port: 9 }));
attempt("name-loopback-trailing-dots", () => net.connect({ host: "localhost...", port: 9 }));
attempt("name-loopback-upper", () => net.connect({ host: "LOCALHOST", port: 9 }));
fetchAttempt("fetch-public-bracketed-ipv6", "http://[2001:db8::1]/");
fetchAttempt("fetch-loopback-bracketed-ipv6", "http://[::1]:9/");
process.stdout.write(lines.join("\\n") + "\\n");
`;

export { runFixture, PUBLIC_DIAL_FIXTURE, LOOPBACK_FIXTURE, HOST_FORM_FIXTURE };
