import assert from "node:assert/strict";
import net from "node:net";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { sockDir } from "../../../harness/lib/sockroot.mjs";
import { sleep, upstreamSocket } from "../herdr-fixture.mjs";

export { sleep, hello, report, waitFor, upstreamSocket } from "../herdr-fixture.mjs";

export function settleOnce(settle) {
  assert(typeof settle === "function", `settleOnce was handed ${typeof settle} in place of the code that settles the socket promise, so the first finish() throws inside a socket handler and the caller waits out its timeout with no reason named`);
  let settled = false;
  return (closedByServer = false) => {
    if (settled) return;
    settled = true;
    settle(closedByServer);
  };
}

export const PANE = "pane-test";
export const SOURCE = "custom:pi-colima";
export const AGENT = "pi";

export function openClient(port) {
  const s = net.createConnection({ host: "127.0.0.1", port });
  s.lines = [];
  let buf = "";
  s.on("data", (d) => {
    buf += d.toString();
    let nl;
    while ((nl = buf.indexOf("\n")) >= 0) {
      s.lines.push(buf.slice(0, nl));
      buf = buf.slice(nl + 1);
    }
  });
  s.on("error", () => {});
  return s;
}

export function talk(port, frames, { timeoutMs = 1500, expect = 0 } = {}) {
  return new Promise((res) => {
    const sock = net.createConnection({ host: "127.0.0.1", port });
    const lines = [];
    let buf = "";
    const finish = settleOnce((closedByServer) => {
      clearTimeout(timer);
      sock.destroy();
      res({ lines, closedByServer });
    });
    const timer = setTimeout(() => finish(false), timeoutMs);
    timer.unref?.();
    sock.on("error", () => {});
    sock.on("connect", () => {
      for (const f of frames) sock.write(`${JSON.stringify(f)}\n`);
    });
    sock.on("data", (d) => {
      buf += d.toString();
      let nl;
      while ((nl = buf.indexOf("\n")) >= 0) {
        lines.push(buf.slice(0, nl));
        buf = buf.slice(nl + 1);
      }
      if (expect > 0 && lines.length >= expect) finish(true);
    });
    sock.on("close", () => finish(true));
  });
}

export async function startHerdrbrokerFixture(mod, overrides = {}) {
  const dir = sockDir("herdrbroker-");
  const sockPath = join(dir, "herdr.sock");
  const upstream = await upstreamSocket(sockPath);
  const logLines = [];
  const broker = await mod.startHerdrBroker({
    socketPath: sockPath,
    paneId: PANE,
    dialHost: "192.168.5.2",
    log: (line) => logLines.push(line),
    ...overrides,
  });
  assert.ok(broker, "broker must start with a socket path and a pane id");
  return { broker, upstream, logLines, dir, sockPath, cleanup: () => upstream.server.close() };
}

export const CLIENT_SEQ = 1_700_000_000_000_000;
export const awaitUpstream = async (upstream, n) => {
  const deadline = Date.now() + 2000;
  while (upstream.seen.length < n && Date.now() < deadline) await sleep(25);
};

export const WD_A = "abcdef123456";
export const WD_B = "1234567890ab";
export const WD_C = "fedcba987654";
export const WD_EXISTS = { code: 0, stderr: "" };
export const WD_DAEMON_DOWN = {
  code: 1,
  stderr: "Cannot connect to the Docker daemon at unix:///var/run/docker.sock. Is the docker daemon running?",
};
export const wdRemoved = (id) => ({ code: 1, stderr: `Error: No such object: ${id}` });

export function fakeInspect(respond) {
  const calls = [];
  const fn = async (id) => {
    calls.push(id);
    if (typeof respond === "function") return respond(calls.length, id);
    return respond.shift() ?? { code: null, stderr: "probe script exhausted" };
  };
  return { calls, fn };
}

export function removalFixture(dir, id) {
  const idPath = join(dir, "sandbox-id");
  if (id !== undefined) writeFileSync(idPath, `${id}\n`);
  return idPath;
}
