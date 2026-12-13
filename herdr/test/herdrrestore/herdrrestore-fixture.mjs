import assert from "node:assert/strict";
import net from "node:net";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { sockDir } from "../../../harness/lib/sockroot.mjs";

export const PANE = "pane-test";
export const SOURCE = "custom:pi-colima";
export const AGENT = "pi";
export const CONTAINER = "0123456789abcdef0123456789abcdef01234567";

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export function fakeUpstream(sockPath) {
  const seen = [];
  const server = net.createServer((client) => {
    let buf = "";
    client.on("data", (d) => {
      buf += d.toString();
      const nl = buf.indexOf("\n");
      if (nl < 0) return;
      const line = buf.slice(0, nl);
      seen.push(JSON.parse(line));
      client.write(`${JSON.stringify({ id: JSON.parse(line).id, result: { ok: true } })}\n`);
    });
    client.on("error", () => {});
  });
  return new Promise((resolveUp) => {
    server.listen(sockPath, () => resolveUp({ server, seen }));
  });
}

export async function awaitFrames(seen, pred, { timeoutMs = 30000 } = {}) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const hits = seen.filter(pred);
    if (hits.length > 0) return hits;
    await sleep(20);
  }
  return [];
}

export async function startBroker(mod, { hostDir, overrides = {} } = {}) {
  const dir = sockDir("herdrrestore-");
  const sockPath = join(dir, "herdr.sock");
  const upstream = await fakeUpstream(sockPath);
  const logLines = [];
  const sessionsDir = join(dir, "repo", ".sandcastle", "pi-sessions");
  mkdirSync(sessionsDir, { recursive: true });
  const containerIdPath = join(dir, "sandbox-id");
  if (hostDir !== undefined) writeFileSync(containerIdPath, `${hostDir}\n`);
  const broker = await mod.startHerdrBroker({
    socketPath: sockPath,
    paneId: PANE,
    dialHost: "192.168.5.2",
    sessionsDir,
    containerIdPath,
    term: "xterm-256color",
    colorterm: "truecolor",
    sessionPollMs: 30,
    log: (line) => logLines.push(line),
    ...overrides,
  });
  assert.ok(broker, "broker must start with a socket path and a pane id");
  return { broker, upstream, logLines, dir, sockPath, sessionsDir, containerIdPath, cleanup: () => upstream.server.close() };
}

export const CLIENT_SEQ = 1_700_000_000_000_000;
export const hello = (token) => ({ id: "h1", method: "broker.hello", params: { token } });
export const report = (over = {}) => {
  const { id, ...params } = over;
  return {
    id: id ?? "r1",
    method: "pane.report_agent",
    params: { pane_id: "FORGED", source: "rogue", agent: "evil", state: "working", seq: 1, ...params },
  };
};
export const isSessionFrame = (f) => f.method === "pane.report_agent_session";

export async function connectAndReport(ctx) {
  const sock = net.createConnection({ host: "127.0.0.1", port: ctx.broker.port });
  await new Promise((res, rej) => {
    sock.on("connect", () => {
      sock.write(`${JSON.stringify(hello(ctx.broker.token))}\n`);
      sock.write(`${JSON.stringify(report({ state: "working", seq: Date.now() * 1000 }))}\n`);
      res();
    });
    sock.on("error", rej);
  });
  return sock;
}
