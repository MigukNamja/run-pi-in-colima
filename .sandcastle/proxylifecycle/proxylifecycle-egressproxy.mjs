import assert from "node:assert";
import { appendFileSync, chmodSync, existsSync, renameSync, rmSync, statSync } from "node:fs";
import http from "node:http";
import net from "node:net";
import { fileURLToPath } from "node:url";

export const DEFAULT_MAX_BYTES = 5 * 1024 * 1024;
export const DEFAULT_KEEP = 3;

export function createLogWriter({ path, maxBytes = DEFAULT_MAX_BYTES, keep = DEFAULT_KEEP }) {
  assert(path.length > 0, "the log writer appends to a named file");
  assert(maxBytes > 0, "the log writer rotates at a positive byte cap");
  assert(keep >= 1, "the log writer retains at least one generation");
  let size = existsSync(path) ? statSync(path).size : 0;
  const rotate = () => {
    assert(size > 0, "a rotation only ever moves a log that already holds bytes");
    rmSync(`${path}.${keep}`, { force: true });
    for (let i = keep - 1; i >= 1; i--) if (existsSync(`${path}.${i}`)) renameSync(`${path}.${i}`, `${path}.${i + 1}`);
    renameSync(path, `${path}.1`);
    size = 0;
    assert(existsSync(`${path}.1`), "after a rotation the first generation holds what the live log held");
    assert(size === 0, "after a rotation the writer tracks the live log as empty again");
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
    assert(size > 0, "a successful log write leaves the writer tracking the bytes it wrote");
  };
}

function splitTarget(target) {
  assert(target.length > 0, "a CONNECT target arrives as a non-empty host:port string");
  const m = /^\[?([^\]]+?)\]?:(\d+)$/.exec(target);
  const parsed = m ? { host: m[1], port: Number(m[2]) } : null;
  assert(parsed === null || parsed.host.length > 0, "a parsed CONNECT target names a host");
  assert(parsed === null || (Number.isInteger(parsed.port) && parsed.port > 0 && parsed.port < 65536), "a parsed CONNECT target names a real TCP port");
  return parsed;
}

function record(base, fields) {
  const rec = { ts: new Date().toISOString(), ...base, ...fields };
  assert(!Number.isNaN(Date.parse(rec.ts)), "a log record is timestamped with a parseable instant");
  assert(rec.fqdn !== undefined, "a log record names the host it dialled");
  assert(rec.proto !== undefined, "a log record names how it dialled it");
  return rec;
}

function handleConnect(log, req, client, head) {
  assert(typeof req.url === "string", "a CONNECT request carries the target it wants tunneled");
  assert(req.url.length > 0, "the CONNECT target is a non-empty string");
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
    assert(stats.bytesUp >= 0, "a tunnel's upstream byte counter never runs negative");
    assert(stats.bytesDown >= 0, "a tunnel's downstream byte counter never runs negative");
    done = true;
    if (status) stats.status = status;
    log(record({ fqdn: target.host, ip, port: target.port, proto: "connect" }, stats));
    assert(stats.status.length > 0, "a finished tunnel records the outcome it ended with");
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
    assert(typeof ip === "string" && ip.length > 0, "a connected tunnel records the upstream address it dialled");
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
  const upstreamPort = Number(url.port || 80);
  assert(url.hostname.length > 0, "a plain proxy request names the host it proxies to");
  assert(upstreamPort > 0, "a plain proxy request names an upstream port the socket layer accepts");
  assert(typeof req.method === "string", "a plain proxy request carries the method it forwards");
  assert(req.method.length > 0, "the method it forwards is a non-empty string");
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
  assert(Number.isInteger(port) && port >= 0 && port < 65536, "the proxy listens on a real TCP port");
  assert(logPath.length > 0, "the proxy logs every tunnel to a named file");
  const log = createLogWriter({ path: logPath, maxBytes, keep });
  const server = http.createServer((req, res) => handlePlain(log, req, res));
  server.on("connect", (req, client, head) => handleConnect(log, req, client, head));
  return new Promise((resolve) => server.listen(port, host, () => resolve(server)));
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const e = process.env;
  await startEgressProxy({ port: Number(e.EGRESS_PORT ?? 3128), host: e.EGRESS_HOST ?? "0.0.0.0", logPath: e.EGRESS_LOG, maxBytes: Number(e.EGRESS_LOG_MAX_BYTES ?? DEFAULT_MAX_BYTES), keep: Number(e.EGRESS_LOG_KEEP ?? DEFAULT_KEEP) });
}
