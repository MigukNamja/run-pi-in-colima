import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, statSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import net from "node:net";
import { randomBytes } from "node:crypto";
import { createSteward } from "../src/server.mjs";
import { startGateway } from "../agent-gateway/src/gateway.mjs";
import { HOST_TOKEN_HEADER, hostTokenFile, provisionHostToken } from "../src/host-gate.mjs";

let steward;
let base;
let gw;
let agentToken;
const HOST = "h".repeat(64);

before(async () => {
  const dir = mkdtempSync(join(tmpdir(), "host-gate-"));
  mkdirSync(join(dir, "runs"));
  steward = createSteward({ runsDir: join(dir, "runs"), repoRoot: dir, hostToken: HOST, port: 0, fixturesDir: resolve(import.meta.dirname, "..", "..", "front-end", "server", "fixtures") });
  const bound = await steward.listen();
  base = `http://127.0.0.1:${bound.port}`;
  const noop = async () => undefined;
  gw = await startGateway({ handlers: { report: noop, dispatch: noop, readIssue: noop, labels: noop }, audit: () => {} });
  agentToken = gw.issue({ runId: "r1", issue: 7 });
});

after(async () => {
  await gw.stop();
  await steward.close();
});

const ROUTES = [
  ["GET", "/api/vito/health"],
  ["GET", "/api/vito/token"],
  ["GET", "/api/vito/runs"],
  ["POST", "/api/vito/runs"],
  ["GET", "/api/vito/runs/r1/events"],
  ["POST", "/api/vito/runs/r1/cancel"],
  ["GET", "/api/vito/project/settings"],
  ["POST", "/api/vito/managers/m1/decision"],
  ["GET", "/api/v1/health"],
  ["GET", "/api/v1/workspace/events"],
];

test("an agent token is refused 401 on every main-API route, SSE and token endpoint included", async () => {
  for (const [method, path] of ROUTES) {
    for (const headers of [{}, { authorization: `Bearer ${agentToken}`, "x-vito-token": agentToken }, { [HOST_TOKEN_HEADER]: agentToken }]) {
      const res = await fetch(base + path, { method, headers, body: method === "POST" ? "{}" : undefined });
      assert.equal(res.status, 401, `${method} ${path}`);
    }
  }
});

test("the host token opens the routes", async () => {
  const res = await fetch(`${base}/api/vito/health`, { headers: { [HOST_TOKEN_HEADER]: HOST } });
  assert.equal(res.status, 200);
  const tok = await fetch(`${base}/api/vito/token`, { headers: { [HOST_TOKEN_HEADER]: HOST } });
  assert.equal(tok.status, 200);
});

test("a websocket upgrade without the host token is refused", async () => {
  const port = new URL(base).port;
  const reply = await new Promise((resolve) => {
    const s = net.connect(Number(port), "127.0.0.1", () => {
      s.write(`GET /api/v1/ws HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: ${randomBytes(16).toString("base64")}\r\nSec-WebSocket-Version: 13\r\n\r\n`);
    });
    s.on("data", (d) => { resolve(String(d)); s.destroy(); });
  });
  assert.match(reply, /^HTTP\/1\.1 401/);
});

test("provisioning writes a 0600 file under tmp/ and honours the token-file override", () => {
  const dir = mkdtempSync(join(tmpdir(), "host-gate-prov-"));
  const token = provisionHostToken(dir, {});
  assert.equal(token.length, 64);
  assert.equal(readFileSync(hostTokenFile(dir), "utf8").trim(), token);
  assert.equal(statSync(hostTokenFile(dir)).mode & 0o777, 0o600);
  const elsewhere = join(dir, "other-token");
  const moved = provisionHostToken(dir, { VITO_STEWARD_HOST_TOKEN_FILE: elsewhere });
  assert.equal(readFileSync(elsewhere, "utf8").trim(), moved);
  assert.notEqual(moved, token);
});
