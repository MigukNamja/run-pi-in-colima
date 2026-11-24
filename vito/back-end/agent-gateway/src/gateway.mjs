import http from "node:http";
import { createTokenRegistry } from "./tokens.mjs";
import { createRouter } from "./routes.mjs";

export const DEFAULT_MAX_BODY_BYTES = 64 * 1024;
export const DEFAULT_MAX_CONNECTIONS = 16;
export const BEARER = /^Bearer ([0-9a-f]{64})$/;

function send(res, status, body) {
  const text = JSON.stringify(body);
  res.writeHead(status, { "content-type": "application/json", "content-length": Buffer.byteLength(text) });
  res.end(text);
}

function readBody(req, max) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on("data", (c) => {
      size += c.length;
      if (size > max) {
        reject(Object.assign(new Error("too large"), { status: 413 }));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on("end", () => {
      if (size === 0) return resolve(undefined);
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString("utf8")));
      } catch {
        reject(Object.assign(new Error("bad json"), { status: 400 }));
      }
    });
    req.on("error", reject);
  });
}

export function startGateway({ handlers, audit = () => {}, labels, maxBodyBytes = DEFAULT_MAX_BODY_BYTES, maxConnections = DEFAULT_MAX_CONNECTIONS }) {
  const registry = createTokenRegistry();
  const route = createRouter({ handlers, labels });
  const server = http.createServer(async (req, res) => {
    const path = new URL(req.url, "http://gateway").pathname;
    const match = BEARER.exec(req.headers.authorization ?? "");
    const scope = match ? registry.resolve(match[1]) : undefined;
    if (!scope) {
      audit({ result: "unauthorized", method: req.method, path });
      return send(res, 401, { error: "unauthorized" });
    }
    try {
      const body = req.method === "GET" ? undefined : await readBody(req, maxBodyBytes);
      const out = await route(scope, req.method, path, body);
      audit({ result: out.status < 300 ? "ok" : "refused", status: out.status, runId: scope.runId, method: req.method, path });
      send(res, out.status, out.body);
    } catch (e) {
      const status = e.status ?? 502;
      audit({ result: "error", status, runId: scope.runId, method: req.method, path });
      if (!res.headersSent) send(res, status, { error: status === 502 ? "upstream_failed" : e.message });
    }
  });
  server.maxConnections = maxConnections;
  server.unref();
  return new Promise((resolve) => {
    server.on("error", () => resolve(undefined));
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address();
      resolve({
        port,
        issue: (scope) => registry.issue(scope),
        revoke: (runId) => registry.revoke(runId),
        stop: () => new Promise((done) => {
          server.close(() => done());
          server.closeAllConnections();
        }),
      });
    });
  });
}
