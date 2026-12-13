import assert from "node:assert/strict";
import http from "node:http";
import https from "node:https";

export const COMPARE_TIMEOUT_MS = 10000;
const API_HOST = "api.github.com";
const SAFE = new Set(["ahead", "identical"]);

function getJson(target, path, injection, timeoutMs) {
  assert(typeof target.upstream === "function", `getJson asks ${typeof target.upstream} for the upstream, and makeAncestry hands it the proxy target whose upstream answers for github.com`);
  assert(typeof timeoutMs === "number", `getJson waits ${timeoutMs}ms, and makeAncestry hands it the timeout in milliseconds or the ${COMPARE_TIMEOUT_MS}ms default`);
  const up = target.upstream(API_HOST, 443, true);
  const send = up.secure ? https.request : http.request;
  const headers = { host: API_HOST, accept: "application/vnd.github+json", "user-agent": "vito-proxy" };
  if (injection) headers[injection.header] = injection.value;
  return new Promise((resolve, reject) => {
    const req = send({ host: up.host, port: up.port, method: "GET", path, ca: up.ca, servername: API_HOST, headers, timeout: timeoutMs }, (res) => {
      const parts = [];
      res.on("data", (c) => parts.push(c));
      res.on("error", reject);
      res.on("end", () => resolve({ status: res.statusCode, text: Buffer.concat(parts).toString("utf8") }));
    });
    req.on("timeout", () => req.destroy(new Error("compare timed out")));
    req.on("error", reject);
    req.end();
  });
}

export function makeAncestry(target, injection, timeoutMs = COMPARE_TIMEOUT_MS) {
  assert(typeof target === "object", `makeAncestry compares through ${typeof target}, and inspectPush hands it the proxy target recvpack resolves the push's credential against`);
  return async (repo, oldId, newId) => {
    const res = await getJson(target, `/repos/${repo}/compare/${oldId}...${newId}`, injection, timeoutMs);
    assert(typeof res.status === "number", `the compare answered with a status of ${typeof res.status}, and a comparison recvpack cannot read a status from is not a comparison it can trust`);
    if (res.status !== 200) throw new Error(`compare status ${res.status}`);
    return SAFE.has(JSON.parse(res.text).status);
  };
}
