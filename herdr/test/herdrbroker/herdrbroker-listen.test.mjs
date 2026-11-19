import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import net from "node:net";
import { PANE } from "./herdrbroker-fixture.mjs";
const BROKER_SRC = resolve(import.meta.dirname, "..", "..", "src", "herdr-broker", "herdr-broker.mjs");

function stubSlots(ctx) {
  for (const slot of ["rejectWith", "rejectAndClose", "handleHello", "handleRequest", "forwardAllowed", "refuseHeld", "reportSessionMeta", "pause", "resume", "onConnection", "watchdogTick"]) {
    ctx[slot] = () => {};
  }
  return ctx;
}

test("#530: listener onError — a bind failure before the first listening fails closed (no broker handle)", async () => {
  const dir = mkdtempSync(join(tmpdir(), "herdrbroker-"));
  try {
    const siblings = dirname(BROKER_SRC);
    const { createContext } = await import(pathToFileURL(join(siblings, "herdr-broker-context.mjs")).href);
    const { startListener } = await import(pathToFileURL(join(siblings, "herdr-broker-listen.mjs")).href);
    const earlyLog = [];
    let resolveEarly;
    const early = new Promise((r) => (resolveEarly = r));
    const earlyCtx = stubSlots(
      createContext({
        socketPath: join(dir, "early.sock"),
        paneId: PANE,
        log: (line) => earlyLog.push(line),
        containerRemovalPollMs: 0,
      }),
    );
    startListener(earlyCtx, resolveEarly);
    earlyCtx.server.emit("error", Object.assign(new Error("bind refused"), { code: "EMFILE" }));
    assert.equal(await early, undefined, "a bind failure before the first listening resolves no broker handle — fail closed");
    assert.equal(earlyCtx.resolved, false, "no listening event may have landed before the failure");
    assert.ok(
      earlyLog.some((l) => l.includes("FAIL CLOSED: bind 127.0.0.1 failed: EMFILE — broker not started; scrape tier runs from t0 (spec §3.2)")),
      `the pre-resolution failure logs the FAIL CLOSED line with the error code (got: ${JSON.stringify(earlyLog)})`,
    );
    earlyCtx.stop();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("#530: listener onError — after resolution it marks the listener down and a ladder rebind onto a squatted port re-runs it with its close refusal swallowed", async () => {
  const dir = mkdtempSync(join(tmpdir(), "herdrbroker-"));
  try {
    const siblings = dirname(BROKER_SRC);
    const { createContext } = await import(pathToFileURL(join(siblings, "herdr-broker-context.mjs")).href);
    const { startListener } = await import(pathToFileURL(join(siblings, "herdr-broker-listen.mjs")).href);
    const lateLog = [];
    let resolveLate;
    const late = new Promise((r) => (resolveLate = r));
    const lateCtx = stubSlots(
      createContext({
        socketPath: join(dir, "late.sock"),
        paneId: PANE,
        log: (line) => lateLog.push(line),
        containerRemovalPollMs: 0,
      }),
    );
    startListener(lateCtx, resolveLate);
    const handle = await late;
    assert.ok(handle, "a healthy bind resolves the broker handle");
    lateCtx.server.emit("error", Object.assign(new Error("port stolen"), { code: "EADDRINUSE" }));
    assert.equal(lateCtx.listening, false, "the handler marks the listener down");
    assert.equal(handle.isListening(), false, "isListening() reflects the marked-down state for the ladder tick");
    assert.ok(
      lateLog.some((l) => l.includes("broker listener ERROR (EADDRINUSE) — marked down; the ladder rebinds the same addr:port (spec §5.4)")),
      `the resolved failure logs the marked-down line (got: ${JSON.stringify(lateLog)})`,
    );

    const squatter = net.createServer();
    await new Promise((r) => squatter.listen(handle.port, "127.0.0.1", r));
    try {
      assert.equal(await lateCtx.rebind(), false, "the ladder's rebind fails while another process holds the addr:port");
      const errors = lateLog.filter((l) => l.includes("broker listener ERROR (EADDRINUSE)"));
      assert.equal(
        errors.length,
        2,
        `the rebind's EADDRINUSE re-runs the handler, whose server.close() now refuses and is swallowed (got: ${JSON.stringify(lateLog)})`,
      );
    } finally {
      squatter.close();
      lateCtx.stop();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
