import http from "node:http";
import https from "node:https";
import net from "node:net";
import tls from "node:tls";
import { appendFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { forward, refuse } from "./vitoproxy-forward.mjs";
import { leafCache } from "./vitoproxy-leaf.mjs";
import { logRecord } from "./vitoproxy-egresslog.mjs";
import { normalizeHost } from "./vitoproxy-policy.mjs";

export const LOG_FILE = "requests.log";

const direct = (host, port, secure) => ({ host, port, secure });

function splitAuthority(authority) {
  const i = authority.lastIndexOf(":");
  return { host: normalizeHost(authority.slice(0, i)), port: Number(authority.slice(i + 1)) };
}

function createTunnel(opts, host, port, client, head, record) {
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
    record(logRecord({ host, port, method: "CONNECT", status: 200, bytes, secret: null }));
  });
}

export function createProxy({ grants, caCert, caKey, upstream = direct, unbound = "refuse", logDir }) {
  mkdirSync(logDir, { recursive: true });
  const record = (line) => appendFileSync(join(logDir, LOG_FILE), `${line}\n`);
  const ctx = { grants, unbound, record, upstream };
  const targets = new Map();
  const peer = (sock) => `${sock.remoteAddress}:${sock.remotePort}`;
  const leaf = leafCache({ caCert, caKey });
  const bound = (host) => grants.some((g) => g.hosts.includes(host));
  const mitm = https.createServer({
    SNICallback: (name, cb) => cb(null, tls.createSecureContext(leaf(name || "localhost"))),
  }, (req, res) => {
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
    forward(ctx, req, res, { host: normalizeHost(url.hostname), port, secure: false, path: url.pathname + url.search, upstream });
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
    createTunnel(ctx, host, port, client, head, record);
  });
  return server;
}
