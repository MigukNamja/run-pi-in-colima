import http from "node:http";
import https from "node:https";
import { decide } from "./vitoproxy-policy.mjs";
import { logRecord } from "./vitoproxy-egresslog.mjs";
import { makeAncestry } from "./vitoproxy-compare.mjs";
import { isReceivePack, inspectPush } from "./vitoproxy-recvpack.mjs";

const HOP = ["connection", "keep-alive", "proxy-connection", "proxy-authorization", "te", "trailer", "transfer-encoding", "upgrade"];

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

export function relay(req, res, target, injection, done, body = null) {
  const { host, port, secure, upstream } = target;
  const up = upstream(host, port, secure);
  const send = up.secure ? https.request : http.request;
  const preq = send({
    host: up.host, port: up.port, method: req.method, path: target.path, ca: up.ca, servername: host,
    headers: outbound(req.headers, host, port, secure, injection),
  }, (pres) => {
    let bytes = 0;
    res.writeHead(pres.statusCode, Object.fromEntries(Object.entries(pres.headers).filter(([k]) => !HOP.includes(k))));
    pres.on("data", (c) => { bytes += c.length; });
    pres.on("end", () => done(pres.statusCode, bytes));
    pres.pipe(res);
  });
  preq.on("error", () => {
    if (res.headersSent) return res.destroy();
    res.writeHead(502, { "content-length": 0 });
    res.end();
    done(502, 0);
  });
  if (!body) return req.pipe(preq);
  preq.write(body.held);
  if (body.ended) preq.end();
  else req.pipe(preq);
}

export function forward({ grants, unbound, record }, req, res, target) {
  const { host, port, secure } = target;
  const log = (status, bytes, secret) => record(logRecord({ host, port, method: req.method, status, bytes, secret }));
  const verdict = decide(grants, { host, path: target.path, headers: req.headers }, unbound);
  if (verdict.action === "refuse") return log(403, refuse(res, verdict.reason, host), verdict.secret);
  if (verdict.action === "inject" && !secure) return log(403, refuse(res, "cleartext-injection", host), verdict.secret);
  const injection = verdict.action === "inject" ? verdict : null;
  const finish = (body) => relay(req, res, target, injection, (status, bytes) => log(status, bytes, verdict.secret), body);
  if (!isReceivePack(req.method, target.path)) return finish(null);
  inspectPush(req, target.path, (held) => {
    if (!held.refuse) return finish(held);
    req.resume();
    log(403, refuse(res, held.refuse, host), verdict.secret);
  }, makeAncestry(target, injection));
}
