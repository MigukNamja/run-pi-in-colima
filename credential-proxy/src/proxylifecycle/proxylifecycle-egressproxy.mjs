import { appendFileSync, chmodSync, existsSync, renameSync, rmSync, statSync } from "node:fs";
import http from "node:http";
import net from "node:net";
import { fileURLToPath } from "node:url";

export const DEFAULT_MAX_BYTES = 5 * 1024 * 1024;
export const DEFAULT_KEEP = 3;

export function createLogWriter({ path, maxBytes = DEFAULT_MAX_BYTES, keep = DEFAULT_KEEP }) {
  let size = existsSync(path) ? statSync(path).size : 0;
  const rotate = () => {
    rmSync(`${path}.${keep}`, { force: true });
    for (let i = keep - 1; i >= 1; i--) if (existsSync(`${path}.${i}`)) renameSync(`${path}.${i}`, `${path}.${i + 1}`);
    renameSync(path, `${path}.1`);
    size = 0;
  };
  return (record) => {
    const line = `${JSON.stringify(record)}\n`;
    if (size > 0 && size + Buffer.byteLength(line) > maxBytes) rotate();
    try {
      appendFileSync(path, line, { mode: 0o600 });
      chmodSync(path, 0o600);
    } catch (e) {
      process.stderr.write(`egress log write failed: ${e.message}\n`);
      return;
    }
    size += Buffer.byteLength(line);
  };
}

function splitTarget(target) {
  const m = /^\[?([^\]]+?)\]?:(\d+)$/.exec(target);
  return m ? { host: m[1], port: Number(m[2]) } : null;
}

function record(base, fields) {
  return { ts: new Date().toISOString(), ...base, ...fields };
}

function handleConnect(log, req, client, head) {
  const target = splitTarget(req.url);
  if (!target) {
    client.end("HTTP/1.1 400 Bad Request\r\n\r\n");
    return;
  }
  const stats = { bytesUp: head.length, bytesDown: 0, status: "ok" };
  const upstream = net.connect(target.port, target.host);
  let done = false;
  let ip = null;
  const finish = (status) => {
    if (done) return;
    done = true;
    if (status) stats.status = status;
    log(record({ fqdn: target.host, ip, port: target.port, proto: "connect" }, stats));
    client.destroy();
    upstream.destroy();
  };
  upstream.once("connect", () => {
    ip = upstream.remoteAddress;
    client.write("HTTP/1.1 200 Connection Established\r\n\r\n");
    if (head.length) upstream.write(head);
    client.on("data", (d) => (stats.bytesUp += d.length));
    upstream.on("data", (d) => (stats.bytesDown += d.length));
    client.pipe(upstream);
    upstream.pipe(client);
  });
  upstream.on("error", (e) => {
    if (!ip) client.write("HTTP/1.1 502 Bad Gateway\r\n\r\n");
    finish(e.code ?? "error");
  });
  upstream.on("close", () => finish());
  client.on("error", () => finish("client-error"));
  client.on("close", () => finish());
}

function handlePlain(log, req, res) {
  let url;
  try {
    url = new URL(req.url);
  } catch {
    res.writeHead(400).end("absolute-form request target required\n");
    return;
  }
  const stats = { bytesUp: 0, bytesDown: 0, status: "ok" };
  let ip = null;
  const out = http.request({ host: url.hostname, port: url.port || 80, path: `${url.pathname}${url.search}`, method: req.method, headers: req.headers });
  out.on("socket", (s) => s.once("connect", () => (ip = s.remoteAddress)));
  out.on("response", (r) => {
    res.writeHead(r.statusCode, r.headers);
    r.on("data", (d) => (stats.bytesDown += d.length));
    r.pipe(res);
  });
  out.on("error", (e) => {
    stats.status = e.code ?? "error";
    if (!res.headersSent) res.writeHead(502);
    res.end();
  });
  req.on("data", (d) => (stats.bytesUp += d.length));
  res.on("close", () => log(record({ fqdn: url.hostname, ip, port: Number(url.port || 80), proto: "http" }, stats)));
  req.pipe(out);
}

export function startEgressProxy({ port = 3128, host = "0.0.0.0", logPath, maxBytes, keep }) {
  const log = createLogWriter({ path: logPath, maxBytes, keep });
  const server = http.createServer((req, res) => handlePlain(log, req, res));
  server.on("connect", (req, client, head) => handleConnect(log, req, client, head));
  return new Promise((resolve) => server.listen(port, host, () => resolve(server)));
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const e = process.env;
  await startEgressProxy({ port: Number(e.EGRESS_PORT ?? 3128), host: e.EGRESS_HOST ?? "0.0.0.0", logPath: e.EGRESS_LOG, maxBytes: Number(e.EGRESS_LOG_MAX_BYTES ?? DEFAULT_MAX_BYTES), keep: Number(e.EGRESS_LOG_KEEP ?? DEFAULT_KEEP) });
}
