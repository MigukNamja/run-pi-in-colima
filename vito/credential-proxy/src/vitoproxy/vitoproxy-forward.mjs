import http from "node:http";
import https from "node:https";
import { decide } from "./vitoproxy-policy.mjs";
import { logRecord } from "./vitoproxy-egresslog.mjs";
import { makeAncestry } from "./vitoproxy-compare.mjs";
import { isReceivePack, inspectPush } from "./vitoproxy-recvpack.mjs";

const HOP = ["connection", "keep-alive", "proxy-connection", "proxy-authorization", "te", "trailer", "transfer-encoding", "upgrade"];
export const RELAY_IDLE_MS = 120_000;

export function refuse(res, reason, host) {
  const body = JSON.stringify({ error: "refused by vito proxy", reason, host });
  res.writeHead(403, { "content-type": "application/json", "content-length": Buffer.byteLength(body) });
  res.end(body);
  return Buffer.byteLength(body);
}

function outbound(headers, host, port, secure, injection) {
  const out = Object.fromEntries(Object.entries(headers).filter(([k]) => !HOP.includes(k)));
  const defaultPort = secure ? 443 : 80;
  out.host = port === defaultPort ? host : `${host}:${port}`;
  if (injection) out[injection.header] = injection.value;
  return out;
}

function claimOnce(done) {
  let settled = false;
  return (status, bytes = 0) => {
    if (settled) return false;
    settled = true;
    done(status, bytes);
    return true;
  };
}

function fail(res, status) {
  if (res.headersSent || res.writableEnded) return res.destroy();
  res.writeHead(status, { "content-length": 0 });
  res.end();
}

function cutOffWhenLeaves(req, res, preq) {
  req.on("close", () => {
    if (!req.complete) preq.destroy();
  });
  res.on("close", () => {
    if (!res.writableFinished) preq.destroy();
  });
}

function pipeBack(pres, res, claim) {
  let bytes = 0;
  res.writeHead(pres.statusCode, Object.fromEntries(Object.entries(pres.headers).filter(([k]) => !HOP.includes(k))));
  pres.on("data", (c) => { bytes += c.length; });
  pres.on("end", () => { claim(pres.statusCode, bytes); });
  pres.pipe(res);
}

function stream(req, preq, body) {
  if (!body) return req.pipe(preq);
  preq.write(body.held);
  if (body.ended) preq.end();
  else req.pipe(preq);
}

export function relay(req, res, target, { injection = null, done, body = null, idleMs = 0 } = {}) {
  const { host, port, secure, upstream } = target;
  const up = upstream(host, port, secure);
  const send = up.secure ? https.request : http.request;
  const claim = claimOnce(done);
  const preq = send({
    host: up.host, port: up.port, method: req.method, path: target.path, ca: up.ca, servername: host,
    headers: outbound(req.headers, host, port, secure, injection),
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
  const { host, port, secure } = target;
  const log = (status, bytes, secret) => record(logRecord({ host, port, method: req.method, status, bytes, secret }));
  const verdict = decide(grants, { host, path: target.path, headers: req.headers }, unbound);
  if (verdict.action === "refuse") return log(403, refuse(res, verdict.reason, host), verdict.secret);
  if (verdict.action === "inject" && !secure) return log(403, refuse(res, "cleartext-injection", host), verdict.secret);
  const injection = verdict.action === "inject" ? verdict : null;
  const finish = (body) => relay(req, res, target, { injection, done: (status, bytes) => log(status, bytes, verdict.secret), body });
  if (!isReceivePack(req.method, target.path)) return finish(null);
  inspectPush(req, target.path, (held) => {
    if (!held.refuse) return finish(held);
    req.resume();
    log(403, refuse(res, held.refuse, host), verdict.secret);
  }, { isAncestor: makeAncestry(target, injection) });
}
