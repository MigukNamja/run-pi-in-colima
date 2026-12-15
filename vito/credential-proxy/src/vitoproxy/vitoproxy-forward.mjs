import assert from "node:assert/strict";
import http from "node:http";
import https from "node:https";
import { decide } from "./vitoproxy-policy.mjs";
import { logRecord } from "./vitoproxy-egresslog.mjs";
import { makeAncestry } from "./vitoproxy-compare.mjs";
import { isReceivePack, inspectPush } from "./vitoproxy-recvpack.mjs";

const HOP = ["connection", "keep-alive", "proxy-connection", "proxy-authorization", "te", "trailer", "transfer-encoding", "upgrade"];
export const RELAY_IDLE_MS = 120_000;

export function stripClientHeaders(headers, stripped) {
  assert(typeof headers === "object", `stripClientHeaders strips ${typeof headers}, and each route hands it the request's own headers`);
  assert(Array.isArray(stripped) && stripped.every((n) => typeof n === "string" && n.length > 0), `stripClientHeaders is handed ${JSON.stringify(stripped)} as the names this route shields, and an empty name would shield every header`);
  const out = Object.fromEntries(Object.entries(headers).filter(([k]) => !stripped.includes(k) && !k.startsWith("x-forwarded-")));
  const kept = Object.keys(out);
  assert(!kept.some((k) => stripped.includes(k)), `stripClientHeaders kept ${kept.filter((k) => stripped.includes(k))} past its filter, and a surviving credential header would reach the upstream the route exists to shield`);
  assert(!kept.some((k) => k.startsWith("x-forwarded-")), `stripClientHeaders kept a forwarding header past its filter, and a surviving x-forwarded- header would let the upstream trust the client's claim about the chain`);
  return out;
}

export function refuse(res, reason, host) {
  assert(typeof reason === "string", `refuse tells the client ${typeof reason}, and every caller names why the proxy refused`);
  assert(typeof host === "string", `refuse names the refused host as ${typeof host}, and a refusal without its host would leave the egress audit nothing to match`);
  const body = JSON.stringify({ error: "refused by vito proxy", reason, host });
  res.writeHead(403, { "content-type": "application/json", "content-length": Buffer.byteLength(body) });
  res.end(body);
  return Buffer.byteLength(body);
}

function outbound(headers, target, injection) {
  const { host, port, secure } = target;
  const out = Object.fromEntries(Object.entries(headers).filter(([k]) => !HOP.includes(k)));
  const defaultPort = secure ? 443 : 80;
  out.host = port === defaultPort ? host : `${host}:${port}`;
  if (injection) out[injection.header] = injection.value;
  assert(!Object.keys(out).some((k) => HOP.includes(k)), `outbound forwarded ${Object.keys(out).filter((k) => HOP.includes(k))} past its hop-by-hop filter, and a surviving connection header would desynchronise the relay`);
  assert(typeof out.host === "string", `outbound set the upstream host to ${typeof out.host}, and a request without a host header would never reach the upstream`);
  return out;
}

function claimOnce(done) {
  assert(typeof done === "function", `claimOnce reports through ${typeof done}, and relay hands it the log that records what the relay settled`);
  let settled = false;
  return (status, bytes = 0) => {
    if (settled) return false;
    assert(typeof status === "number", `claimOnce claims status ${typeof status}, and every claim it receives is an HTTP status the relay saw`);
    settled = true;
    done(status, bytes);
    return true;
  };
}

function fail(res, status) {
  assert(Number.isInteger(status), `fail ends the response with status ${status}, and relay fails it with the 502 or 504 it decided on`);
  assert(typeof res.writeHead === "function", `fail writes through ${typeof res.writeHead}, and relay hands it the client response it has not ended`);
  if (res.headersSent || res.writableEnded) return res.destroy();
  res.writeHead(status, { "content-length": 0 });
  res.end();
}

function cutOffWhenLeaves(req, res, preq) {
  assert(typeof req.on === "function", `cutOffWhenLeaves listens on ${typeof req.on}, and relay hands it the client request whose close ends the relay`);
  assert(typeof preq.destroy === "function", `cutOffWhenLeaves cuts ${typeof preq.destroy}, and the close handlers destroy the upstream request they watch`);
  req.on("close", () => {
    if (!req.complete) preq.destroy();
  });
  res.on("close", () => {
    if (!res.writableFinished) preq.destroy();
  });
}

function pipeBack(pres, res, claim) {
  assert(typeof claim === "function", `pipeBack settles through ${typeof claim}, and relay hands it the once-claim that logs what came back`);
  assert(typeof pres.statusCode === "number", `pipeBack echoes status ${typeof pres.statusCode}, and a response without a status would leave the client guessing what it got`);
  let bytes = 0;
  res.writeHead(pres.statusCode, Object.fromEntries(Object.entries(pres.headers).filter(([k]) => !HOP.includes(k))));
  pres.on("data", (c) => { bytes += c.length; });
  pres.on("end", () => { claim(pres.statusCode, bytes); });
  pres.pipe(res);
}

function stream(req, preq, body) {
  assert(body === null || typeof body === "object", `stream forwards ${typeof body}, and relay streams either no held body or the push chunks recvpack held`);
  assert(typeof preq.end === "function", `stream ends the upstream request via ${typeof preq.end}, and every path out of stream finishes it`);
  if (!body) return req.pipe(preq);
  preq.write(body.held);
  if (body.ended) preq.end();
  else req.pipe(preq);
}

export function relay(req, res, target, { injection = null, done, body = null, idleMs = 0 } = {}) {
  const { host, port, secure, upstream } = target;
  assert(typeof upstream === "function", `relay reaches the upstream through ${typeof upstream}, and every caller hands it the target's upstream builder`);
  assert(typeof done === "function", `relay settles through ${typeof done}, and each caller hands it the callback that logs what the relay carried`);
  const up = upstream(host, port, secure);
  const send = up.secure ? https.request : http.request;
  const claim = claimOnce(done);
  const preq = send({
    host: up.host, port: up.port, method: req.method, path: target.path, ca: up.ca, servername: host,
    headers: outbound(req.headers, target, injection),
  }, (pres) => { pipeBack(pres, res, claim); });
  preq.on("error", () => {
    if (claim(502)) fail(res, 502);
  });
  if (idleMs > 0) {
    preq.setTimeout(idleMs, () => {
      if (claim(504)) {
        fail(res, 504);
        preq.destroy();
      }
    });
  }
  cutOffWhenLeaves(req, res, preq);
  return stream(req, preq, body);
}

export function forward({ grants, unbound, record }, req, res, target) {
  assert(typeof record === "function", `forward logs through ${typeof record}, and createProxy hands it the append that files each egress entry`);
  assert(Array.isArray(grants), `forward decides with ${typeof grants}, and createProxy hands it the grants of this run`);
  const { host, port, secure } = target;
  const log = (status, bytes, secret) => {
    assert(Number.isInteger(status), `forward's log files status ${status}, and every entry it files carries the 403 or the upstream's own status`);
    assert(Number.isInteger(bytes), `forward's log files ${bytes} bytes, and a count that is not a whole number would misstate what crossed the proxy`);
    return record(logRecord({ host, port, method: req.method, status, bytes, secret }));
  };
  const verdict = decide(grants, { host, path: target.path, headers: req.headers }, unbound);
  if (verdict.action === "refuse") return log(403, refuse(res, verdict.reason, host), verdict.secret);
  if (verdict.action === "inject" && !secure) return log(403, refuse(res, "cleartext-injection", host), verdict.secret);
  const injection = verdict.action === "inject" ? verdict : null;
  const finish = (body) => {
    assert(body === null || typeof body === "object", `finish relays ${typeof body}, and every path through forward ends with no held body or the push chunks recvpack held`);
    assert(injection === null || typeof injection === "object", `finish relays with an injection of ${typeof injection}, and forward injects only the verdict decide returned or nothing`);
    return relay(req, res, target, { injection, done: (status, bytes) => log(status, bytes, verdict.secret), body });
  };
  if (!isReceivePack(req.method, target.path)) return finish(null);
  inspectPush(req, target.path, (held) => {
    if (!held.refuse) return finish(held);
    req.resume();
    log(403, refuse(res, held.refuse, host), verdict.secret);
  }, { isAncestor: makeAncestry(target, injection) });
}
