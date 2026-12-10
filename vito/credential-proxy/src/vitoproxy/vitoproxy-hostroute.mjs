import http from "node:http";
import { appendFileSync } from "node:fs";
import { join } from "node:path";
import { logRecord } from "./vitoproxy-egresslog.mjs";
import { refuse, relay, RELAY_IDLE_MS } from "./vitoproxy-forward.mjs";

const TARGET = /^[A-Za-z0-9.-]+:[0-9]{1,5}$/;
const STRIPPED = ["authorization", "cookie", "forwarded", "x-api-key"];

export function parseHostTarget(spec) {
  if (typeof spec !== "string" || !TARGET.test(spec)) return null;
  const [host, port] = spec.split(":");
  const n = Number(port);
  return n >= 1 && n <= 65535 ? { host, port: n } : null;
}

function clean(headers) {
  return Object.fromEntries(Object.entries(headers).filter(([k]) => !STRIPPED.includes(k) && !k.startsWith("x-forwarded-")));
}

export function createHostRoute({ name, path, onlyReason, maxBytes, target, logDir, logFile, idleMs = RELAY_IDLE_MS, upstream = (host, port) => ({ host, port, secure: false }) }) {
  const { host, port } = target;
  const record = (line) => appendFileSync(join(logDir, logFile), `${line}\n`);
  return http.createServer((req, res) => {
    const log = (status, bytes) => record(logRecord({ host, port, method: req.method, status, bytes, secret: null }));
    const deny = (reason) => { req.resume(); return log(403, refuse(res, reason, host)); };
    if (req.method !== "POST" || req.url !== path) return deny(onlyReason);
    const length = Number(req.headers["content-length"]);
    if (!Number.isInteger(length) || length < 0 || length > maxBytes) return deny(`${name}-route-body-bound`);
    req.headers = clean(req.headers);
    relay(req, res, { host, port, secure: false, path, upstream }, { done: log, idleMs });
  });
}