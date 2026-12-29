import assert from "node:assert/strict";
import http from "node:http";
import { egressRecord, logRecord } from "./vitoproxy-egresslog.mjs";
import { refuse, relay, stripClientHeaders, RELAY_IDLE_MS } from "./vitoproxy-forward.mjs";

const TARGET = /^[A-Za-z0-9.-]+:[0-9]{1,5}$/;
const STRIPPED = ["authorization", "cookie", "forwarded", "x-api-key"];

export function parseHostTarget(spec) {
  assert(spec === null || typeof spec === "string", `parseHostTarget reads ${typeof spec}, and callers hand it the route's host:port or nothing when no route is configured`);
  if (typeof spec !== "string" || !TARGET.test(spec)) return null;
  const [host, port] = spec.split(":");
  assert(host.length > 0, `parseHostTarget split ${JSON.stringify(spec)} into an empty host, and a target with no host would send the route's relay nowhere`);
  const n = Number(port);
  return n >= 1 && n <= 65535 ? { host, port: n } : null;
}

export function denyRequest(req, res, host, log) {
  assert(typeof req.resume === "function", `denyRequest drains ${typeof req}, and a request this route refuses still has its body consumed before the socket closes`);
  assert(typeof log === "function", `denyRequest logs through ${typeof log}, and every refusal it files is an egress entry the audit records`);
  return (reason) => {
    assert(typeof reason === "string", `deny refuses ${typeof reason}, and every path that denies names why the route said no`);
    req.resume();
    const bytes = refuse(res, reason, host);
    assert(Number.isInteger(bytes), `deny logged ${bytes} bytes of refusal, and a refusal the response could not measure would misfile the egress entry`);
    return log(403, bytes);
  };
}

export function createHostRoute({ name, path, onlyReason, maxBytes, target, logDir, logFile, idleMs = RELAY_IDLE_MS, upstream = (host, port) => ({ host, port, secure: false }), injection = null, secret = null }) {
  const { host, port } = target;
  assert(typeof host === "string", `createHostRoute relays to ${typeof host}, and the route's target comes from a parsed host:port`);
  assert(Number.isInteger(maxBytes), `createHostRoute bounds bodies at ${maxBytes} bytes, and a bound that is not a whole number would let a body past the check that compares against it`);
  const record = egressRecord({ logDir, file: logFile });
  return http.createServer((req, res) => {
    const log = (status, bytes) => {
      assert(Number.isInteger(status), `log files status ${status}, and every entry this route logs carries a 403 or the relay's own status`);
      assert(Number.isInteger(bytes), `log files ${bytes} bytes, and a count that is not whole would misstate what crossed the route`);
      return record(logRecord({ host, port, method: req.method, status, bytes, secret }));
    };
    const deny = denyRequest(req, res, host, log);
    if (req.method !== "POST" || req.url !== path) return deny(onlyReason);
    const length = Number(req.headers["content-length"]);
    if (!Number.isInteger(length) || length < 0 || length > maxBytes) return deny(`${name}-route-body-bound`);
    req.headers = stripClientHeaders(req.headers, STRIPPED);
    relay(req, res, { host, port, secure: false, path, upstream }, { done: log, idleMs, injection });
  });
}