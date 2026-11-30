/**
 * Seam: .github/scripts/test/noegress-fixtures.mjs — the shared fixtures for the noegress family:
 * runFixture() drives a child node under the suite guard's require hook,
 * PUBLIC_DIAL_FIXTURE and LOOPBACK_FIXTURE are the guard's dial catalogs, and
 * fakeDeps() plus the probe stubs fake the plan ladder's spawnSync surface for the
 * docker/unshare rungs.
 */

import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { sockDir } from "../../../harness/lib/sockroot.mjs";
import { guardHookPath } from "../../../.github/scripts/suite-guard.mjs";

const runFixture = (name, source, envExtra = {}) => {
  const dir = mkdtempSync(join(tmpdir(), "noegress-"));
  const socks = sockDir("egsock-");
  try {
    const file = join(dir, name);
    writeFileSync(file, source);
    const env = { ...process.env, EGRESS_SOCK_DIR: socks, ...envExtra };
    delete env.NODE_OPTIONS;
    env.NODE_OPTIONS = `--require ${guardHookPath()}`;
    const started = Date.now();
    const r = spawnSync(process.execPath, [file], { encoding: "utf8", timeout: 20000, env });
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
    const sockPath = path.join(process.env.EGRESS_SOCK_DIR, "guard.sock");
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

function fakeDeps(handlers) {
  return {
    spawnSync: (cmd, args, opts = {}) => {
      for (const h of handlers) {
        const r = h(cmd, args, opts);
        if (r) return r;
      }
      return { status: 0, stdout: "", stderr: "" };
    },
  };
}

const unshareOk = (cmd, args) => (cmd === "unshare" && args[0] === "-n" ? { status: 0, stdout: "", stderr: "" } : null);
const unshareEperm = (cmd, args) =>
  cmd === "unshare" && args[0] === "-n" ? { status: 1, stdout: "", stderr: "unshare: unshare failed: Operation not permitted" } : null;
const dockerOk = (cmd, args) => (cmd === "docker" && args[0] === "version" ? { status: 0, stdout: "27.3.1", stderr: "" } : null);
const dockerEnoent = (cmd) => (cmd === "docker" ? { error: { code: "ENOENT", message: "spawnSync docker ENOENT" }, status: null } : null);
const imageOk = (cmd, args) => (cmd === "docker" && args[0] === "image" ? { status: 0, stdout: "[]", stderr: "" } : null);
const imageMissing = (cmd, args) => (cmd === "docker" && args[0] === "image" ? { status: 1, stdout: "", stderr: "no such image" } : null);
const gitTop = (cmd) => (cmd === "git" ? { status: 0, stdout: "/tmp/repo\n", stderr: "" } : null);

const gitTopAt = (root) => (cmd) => (cmd === "git" ? { status: 0, stdout: `${root}\n`, stderr: "" } : null);
const mountVisible = (cmd, args) => (cmd === "docker" && args[0] === "run" ? { status: 0, stdout: "", stderr: "" } : null);
const mountEmpty = (cmd, args) => (cmd === "docker" && args[0] === "run" ? { status: 1, stdout: "", stderr: "" } : null);

export {
  runFixture, PUBLIC_DIAL_FIXTURE, LOOPBACK_FIXTURE,
  fakeDeps, unshareOk, unshareEperm, dockerOk, dockerEnoent, imageOk, imageMissing,
  gitTop, gitTopAt, mountVisible, mountEmpty,
};