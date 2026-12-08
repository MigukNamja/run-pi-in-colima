import http from "node:http";
import { appendFileSync } from "node:fs";
import { join } from "node:path";
import { logRecord } from "./vitoproxy-egresslog.mjs";
import { refuse, relay } from "./vitoproxy-forward.mjs";

export const EMBED_PORT = 8445;
export const EMBED_PATH = "/v1/embeddings";
export const EMBED_MAX_BYTES = 16 * 1024 * 1024;
const TARGET = /^[A-Za-z0-9.-]+:[0-9]{1,5}$/;
const STRIPPED = ["authorization", "cookie", "forwarded", "x-api-key"];

export function parseEmbedTarget(spec) {
  if (typeof spec !== "string" || !TARGET.test(spec)) return null;
  const [host, port] = spec.split(":");
  const n = Number(port);
  return n >= 1 && n <= 65535 ? { host, port: n } : null;
}

function clean(headers) {
  return Object.fromEntries(Object.entries(headers).filter(([k]) => !STRIPPED.includes(k) && !k.startsWith("x-forwarded-")));
}

export function createEmbedRoute({ target, logDir, logFile, upstream = (host, port) => ({ host, port, secure: false }) }) {
  const { host, port } = target;
  const record = (line) => appendFileSync(join(logDir, logFile), `${line}\n`);
  return http.createServer((req, res) => {
    const log = (status, bytes) => record(logRecord({ host, port, method: req.method, status, bytes, secret: null }));
    const deny = (reason) => { req.resume(); return log(403, refuse(res, reason, host)); };
    if (req.method !== "POST" || req.url !== EMBED_PATH) return deny("embed-route-embeddings-only");
    const length = Number(req.headers["content-length"]);
    if (!Number.isInteger(length) || length < 0 || length > EMBED_MAX_BYTES) return deny("embed-route-body-bound");
    req.headers = clean(req.headers);
    relay(req, res, { host, port, secure: false, path: EMBED_PATH, upstream }, null, log);
  });
}
