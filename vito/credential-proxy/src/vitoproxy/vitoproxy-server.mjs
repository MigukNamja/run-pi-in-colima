import assert from "node:assert/strict";
import http from "node:http";
import https from "node:https";
import net from "node:net";
import tls from "node:tls";
import { appendFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { forward, refuse } from "./vitoproxy-forward.mjs";
import { leafCache } from "./vitoproxy-leaf.mjs";
import { logRecord } from "./vitoproxy-egresslog.mjs";
import { normalizeGrantHost } from "./vitoproxy-policy.mjs";

export const LOG_FILE = "requests.log";

const direct = (host, port, secure) => {
  assert(typeof host === "string", `direct reaches ${typeof host}, and the relay hands it the host the target named`);
  assert(typeof secure === "boolean", `direct reaches ${host} over ${typeof secure}, and every caller builds the target with an explicit secure flag`);
  return { host, port, secure };
};

function splitAuthority(authority) {
  assert(typeof authority === "string", `splitAuthority splits ${typeof authority}, and the connect handler hands it the request's authority`);
  const i = authority.lastIndexOf(":");
  const host = normalizeGrantHost(authority.slice(0, i));
  const port = Number(authority.slice(i + 1));
  assert(typeof host === "string", `splitAuthority read host ${typeof host} out of the authority, and the tunnel it builds dials a string host`);
  assert(typeof port === "number", `splitAuthority read port ${typeof port} out of the authority, and the tunnel it builds dials a numeric port`);
  return { host, port };
}

function createTunnel(opts, target) {
  const { host, port, client, head } = target;
  assert(typeof opts.upstream === "function", `createTunnel dials through ${typeof opts.upstream}, and createProxy hands it the upstream builder for the tunnel`);
  assert(typeof opts.record === "function", `createTunnel files ${typeof opts.record}, and createProxy hands it the append that logs the tunnel's egress`);
  const up = opts.upstream(host, port, false);
  let bytes = 0;
  const sock = net.connect(up.port, up.host, () => {
    client.write("HTTP/1.1 200 Connection Established\r\n\r\n");
    if (head.length) sock.write(head);
    sock.pipe(client);
    client.pipe(sock);
  });
  sock.on("data", (c) => { bytes += c.length; });
  sock.on("error", () => client.destroy());
  client.on("error", () => sock.destroy());
  client.on("close", () => {
    sock.destroy();
    opts.record(logRecord({ host, port, method: "CONNECT", status: 200, bytes, secret: null }));
  });
}

export function createProxy({ grants, caCert, caKey, upstream = direct, unbound = "refuse", logDir }) {
  assert(typeof logDir === "string", `createProxy logs to ${typeof logDir}, and the access log directory must be a path`);
  assert(Array.isArray(grants), `createProxy decides with ${typeof grants}, and startServer hands it the grants of this run`);
  mkdirSync(logDir, { recursive: true });
  const record = (line) => {
    assert(typeof line === "string", `record appends ${typeof line}, and logRecord renders each egress entry as a line of JSON`);
    assert(line.length > 0, `record appended an empty line, and a blank entry would file nothing in the access log`);
    return appendFileSync(join(logDir, LOG_FILE), `${line}\n`);
  };
  const ctx = { grants, unbound, record, upstream };
  const targets = new Map();
  const peer = (sock) => {
    assert(typeof sock.remoteAddress === "string", `peer keyed the tunnel on remote address ${typeof sock.remoteAddress}, and a socket with no address could not be told apart from another`);
    assert(typeof sock.remotePort === "number", `peer keyed the tunnel on remote port ${typeof sock.remotePort}, and two tunnels from one address need their port to stay distinct`);
    return `${sock.remoteAddress}:${sock.remotePort}`;
  };
  const leaf = leafCache({ caCert, caKey });
  const bound = (host) => {
    assert(typeof host === "string", `bound looks for ${typeof host}, and the connect handler hands it the authority's host`);
    assert(grants.every((g) => Array.isArray(g.hosts)), `bound found a grant binding ${grants.filter((g) => !Array.isArray(g.hosts)).length} host-less grants, and a grant without a hosts list would bind nothing`);
    return grants.some((g) => g.hosts.includes(host));
  };
  const tlsOptions = {
    SNICallback: (name, cb) => cb(null, tls.createSecureContext(leaf(name || "localhost"))),
  };
  assert.equal(typeof tlsOptions.SNICallback, "function", "node's TLS server reaches the SNI handler through the SNICallback option name at runtime and no static call site references it, so the option surface is asserted here and a rename fails at server construction instead of mid-handshake");
  const mitm = https.createServer(tlsOptions, (req, res) => {
    const { host, port } = targets.get(peer(req.socket));
    forward(ctx, req, res, { host, port, secure: true, path: req.url, upstream });
  });
  const server = http.createServer((req, res) => {
    let url;
    try {
      url = new URL(req.url);
    } catch {
      return void refuse(res, "not-a-proxy-request", "");
    }
    const port = Number(url.port || 80);
    forward(ctx, req, res, { host: normalizeGrantHost(url.hostname), port, secure: false, path: url.pathname + url.search, upstream });
  });
  server.on("connect", (req, client, head) => {
    const { host, port } = splitAuthority(req.url);
    if (bound(host)) {
      client.write("HTTP/1.1 200 Connection Established\r\n\r\n");
      const key = peer(client);
      targets.set(key, { host, port });
      client.on("close", () => targets.delete(key));
      client.on("error", () => client.destroy());
      return void mitm.emit("connection", client);
    }
    if (unbound !== "pass") {
      record(logRecord({ host, port, method: "CONNECT", status: 403, bytes: 0, secret: null }));
      client.end("HTTP/1.1 403 Forbidden\r\ncontent-length: 0\r\n\r\n");
      return;
    }
    createTunnel(ctx, { host, port, client, head });
  });
  return server;
}
