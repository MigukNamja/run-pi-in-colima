import assert from "node:assert/strict";
import { appendFileSync, chmodSync, existsSync, renameSync, rmSync, statSync } from "node:fs";
import http from "node:http";
import net from "node:net";
import { fileURLToPath } from "node:url";

export const DEFAULT_MAX_BYTES = 5 * 1024 * 1024;
export const DEFAULT_KEEP = 3;

export function createLogWriter({ path, maxBytes = DEFAULT_MAX_BYTES, keep = DEFAULT_KEEP }) {
  assert(path.length > 0, `the log writer appends to a named file (got ${JSON.stringify(path)})`);
  assert(maxBytes > 0, `the log writer rotates at a positive byte cap (got ${JSON.stringify(maxBytes)} for ${JSON.stringify(path)})`);
  assert(keep >= 1, `the log writer retains at least one generation (got ${JSON.stringify(keep)} generations for ${JSON.stringify(path)})`);
  let size = existsSync(path) ? statSync(path).size : 0;
  const rotate = () => {
    assert(size > 0, `a rotation only ever moves a log that already holds bytes (the writer tracked ${JSON.stringify(size)} bytes at ${JSON.stringify(path)})`);
    rmSync(`${path}.${keep}`, { force: true });
    for (let i = keep - 1; i >= 1; i--) if (existsSync(`${path}.${i}`)) renameSync(`${path}.${i}`, `${path}.${i + 1}`);
    renameSync(path, `${path}.1`);
    size = 0;
    assert(existsSync(`${path}.1`), `after a rotation the first generation holds what the live log held (${JSON.stringify(path)}.1 is missing)`);
    assert(size === 0, "after a rotation the writer tracks the live log as empty again");
  };
  return (record) => {
    const line = `${JSON.stringify(record)}\n`;
    try {
      if (size > 0 && size + Buffer.byteLength(line) > maxBytes) rotate();
      appendFileSync(path, line, { mode: 0o600 });
      chmodSync(path, 0o600);
    } catch (e) {
      process.stderr.write(`egress log write failed for ${path}: ${e.message} — the record is dropped and the sidecar keeps proxying\n`);
      return;
    }
    size += Buffer.byteLength(line);
    assert(size > 0, `a successful log write leaves the writer tracking the bytes it wrote (${JSON.stringify(Buffer.byteLength(line))} bytes went to ${JSON.stringify(path)} and the writer tracks ${JSON.stringify(size)})`);
  };
}

function validPort(port) {
  assert(Number.isInteger(port), `validPort bounds the port ${JSON.stringify(port)}, and callers reach it through Number() of a request's port field, so a non-integer port would answer false to every check and read as a refusal instead of a caller bug`);
  assert(port >= 0, `validPort admits the port ${JSON.stringify(port)} only as a TCP port number, and a negative port read past the bounds below would answer the wrong half of the range check`);
  return Number.isInteger(port) && port > 0 && port < 65536;
}

function splitTarget(target) {
  assert(typeof target === "string", `splitTarget splits the CONNECT target of ${typeof target}, and the server hands it req.url, so a non-string would throw out of exec instead of answering the 400 below`);
  const m = /^\[?([^\]]+?)\]?:(\d+)$/.exec(target);
  if (!m) return null;
  assert(m[1].length > 0, `splitTarget kept "${m[1]}" as the dialled host and it came out empty, and an empty host would dial the empty address and log a tunnel that never existed`);
  const port = Number(m[2]);
  if (!validPort(port)) return null;
  return { host: m[1], port };
}

function record(base, fields) {
  const rec = { ts: new Date().toISOString(), ...base, ...fields };
  assert(!Number.isNaN(Date.parse(rec.ts)), `a log record is timestamped with a parseable instant (got ${JSON.stringify(rec.ts)})`);
  assert(rec.fqdn !== undefined, "a log record names the host it dialled");
  assert(rec.proto !== undefined, "a log record names how it dialled it");
  return rec;
}

function handleConnect(log, req, client, head) {
  assert(typeof req.url === "string", `handleConnect tunnels to the CONNECT authority of ${typeof req.url}, and the server passes req.url, so a non-string would throw out of splitTarget before the 400 could answer`);
  const target = splitTarget(req.url);
  if (!target) {
    client.end("HTTP/1.1 400 Bad Request\r\n\r\n");
    return;
  }
  const stats = { bytesUp: head.length, bytesDown: 0, status: "ok" };
  assert(typeof head.length === "number", `handleConnect tunnels ${typeof head.length} of buffered CONNECT head, and the server hands the pre-pipe bytes as a buffer whose length seeds the upstream counter`);
  const upstream = net.connect(target.port, target.host);
  let done = false;
  let ip = null;
  const finish = (status) => {
    if (done) return;
    assert(stats.bytesUp >= 0, `a tunnel's upstream byte counter never runs negative (counted ${JSON.stringify(stats.bytesUp)} up)`);
    assert(stats.bytesDown >= 0, `a tunnel's downstream byte counter never runs negative (counted ${JSON.stringify(stats.bytesDown)} down)`);
    done = true;
    if (status) stats.status = status;
    log(record({ fqdn: target.host, ip, port: target.port, proto: "connect" }, stats));
    assert(stats.status.length > 0, `a finished tunnel records the outcome it ended with (status came out ${JSON.stringify(stats.status)})`);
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
    assert(typeof ip === "string" && ip.length > 0, `a connected tunnel records the upstream address it dialled (dialled ${JSON.stringify(target.host)}:${target.port} and got ${JSON.stringify(ip)})`);
  });
  upstream.on("error", (e) => {
    if (!ip) client.write("HTTP/1.1 502 Bad Gateway\r\n\r\n");
    finish(e.code ?? "error");
  });
  upstream.on("close", () => finish());
  client.on("error", () => finish("client-error"));
  client.on("close", () => finish());
}

function splitAbsolute(req) {
  assert(typeof req.url === "string", `splitAbsolute parses the absolute request target of ${typeof req.url}, and the server hands it req.url, so a non-string would throw out of URL instead of answering the 400 below`);
  let url;
  try {
    url = new URL(req.url);
  } catch {
    return null;
  }
  assert(url.port === "" || !Number.isNaN(Number(url.port)), `splitAbsolute read the port field ${JSON.stringify(url.port)} out of the parsed URL, and a non-numeric port would make the Number() below NaN and pass no validPort check`);
  const port = Number(url.port || 80);
  if (url.hostname.length === 0 || !validPort(port)) return null;
  return { url, port };
}

function handlePlain(log, req, res) {
  const target = splitAbsolute(req);
  if (!target) {
    res.writeHead(400).end("absolute-form request target required\n");
    return;
  }
  const { url } = target;
  const upstreamPort = target.port;
  assert(typeof req.method === "string", "a plain proxy request carries the method it forwards");
  assert(req.method.length > 0, `the method it forwards is a non-empty string (got ${JSON.stringify(req.method)})`);
  const stats = { bytesUp: 0, bytesDown: 0, status: "ok" };
  let ip = null;
  const out = http.request({ host: url.hostname, port: upstreamPort, path: `${url.pathname}${url.search}`, method: req.method, headers: req.headers });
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
  res.on("close", () => log(record({ fqdn: url.hostname, ip, port: upstreamPort, proto: "http" }, stats)));
  req.pipe(out);
}

export function startEgressProxy({ port = 3128, host = "0.0.0.0", logPath, maxBytes, keep }) {
  assert(Number.isInteger(port) && port >= 0 && port < 65536, `the proxy listens on a real TCP port (got ${JSON.stringify(port)})`);
  assert(logPath.length > 0, `the proxy logs every tunnel to a named file (got ${JSON.stringify(logPath)})`);
  const log = createLogWriter({ path: logPath, maxBytes, keep });
  const server = http.createServer((req, res) => handlePlain(log, req, res));
  server.on("connect", (req, client, head) => handleConnect(log, req, client, head));
  return new Promise((resolve) => server.listen(port, host, () => resolve(server)));
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const e = process.env;
  await startEgressProxy({ port: Number(e.EGRESS_PORT ?? 3128), host: e.EGRESS_HOST ?? "0.0.0.0", logPath: e.EGRESS_LOG, maxBytes: Number(e.EGRESS_LOG_MAX_BYTES ?? DEFAULT_MAX_BYTES), keep: Number(e.EGRESS_LOG_KEEP ?? DEFAULT_KEEP) });
}
