import assert from "node:assert/strict";
import net from "node:net";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { PANE, sleep, talk, hello, report } from "./herdrbroker-fixture.mjs";

export const BROKER_SRC = resolve(import.meta.dirname, "..", "..", "src", "herdr-broker", "herdr-broker.mjs");

export function holdAckUpstream(sockPath) {
  const seen = [];
  let releaseAck = () => {};
  const sessionAck = new Promise((r) => {
    releaseAck = r;
  });
  const server = net.createServer((client) => {
    let buf = "";
    client.on("data", (d) => {
      buf += d.toString();
      let nl;
      while ((nl = buf.indexOf("\n")) >= 0) {
        const frame = JSON.parse(buf.slice(0, nl));
        buf = buf.slice(nl + 1);
        seen.push(frame);
        const ack = () => client.write(`${JSON.stringify({ id: frame.id, result: { ok: true } })}\n`);
        if (frame.method === "pane.report_agent_session") void sessionAck.then(ack);
        else ack();
      }
    });
    client.on("error", () => {});
  });
  return { seen, releaseAck, server, listen: () => new Promise((r) => server.listen(sockPath, r)) };
}

export function restoreLegFixture(dir) {
  const sessionsDir = join(dir, "repo", ".sandcastle", "pi-sessions");
  mkdirSync(sessionsDir, { recursive: true });
  writeFileSync(join(dir, "sandbox-id"), "abcdef123456\n");
  writeFileSync(join(sessionsDir, "only.jsonl"), "{}\n");
  return { sessionsDir, containerIdPath: join(dir, "sandbox-id") };
}

export async function holdAckScenario() {
  const dir = mkdtempSync(join(tmpdir(), "herdrbroker-"));
  const upstream = holdAckUpstream(join(dir, "herdr.sock"));
  try {
    await upstream.listen();
    const mod = await import(BROKER_SRC);
    const { sessionsDir, containerIdPath } = restoreLegFixture(dir);
    const logLines = [];
    const broker = await mod.startHerdrBroker({
      socketPath: join(dir, "herdr.sock"),
      paneId: PANE,
      sessionsDir,
      containerIdPath,
      sessionPollMs: 20,
      containerRemovalPollMs: 0,
      log: (line) => logLines.push(line),
    });
    assert.ok(broker, "broker must start with a socket path and a pane id");
    const metaFrames = () => upstream.seen.filter((f) => f.method === "pane.report_agent_session");
    const observeSession = async () => {
      const deadline = Date.now() + 2000;
      while (!logLines.some((l) => l.includes("RESUME session observed")) && Date.now() < deadline) await sleep(10);
      assert.ok(logLines.some((l) => l.includes("RESUME session observed")), "the poll observed the session file");
    };
    const stateReport = (id, state) =>
      talk(broker.port, [hello(broker.token), report({ id, state, seq: Date.now() * 1000 })], { timeoutMs: 400, expect: 2 });
    return {
      dir,
      broker,
      seen: upstream.seen,
      logLines,
      metaFrames,
      observeSession,
      stateReport,
      releaseAck: upstream.releaseAck,
      cleanup: () => {
        broker.stop();
        upstream.server.close();
        rmSync(dir, { recursive: true, force: true });
      },
    };
  } catch (e) {
    upstream.server.close();
    rmSync(dir, { recursive: true, force: true });
    throw e;
  }
}
