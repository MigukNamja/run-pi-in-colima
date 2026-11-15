import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runSpawn } from "../spawn-one.mjs";
import { makeAbort, requestAbort } from "../src/spawn-cancel.mjs";
import { readEvents } from "../src/events.mjs";
import { readRunRecord } from "../src/run-record.mjs";
import { deferred, initTempRepo, PI_LINES, sink, testCreateSandboxImpl, waitingHandle, waitFor } from "./cancel-fixture.mjs";

test("SIGTERM mid-run closes the record as cancelled, stops the container, keeps events", async () => {
  const repo = initTempRepo();
  const runsDir = mkdtempSync(join(tmpdir(), "vito-cancel-runs-"));
  const gate = deferred();
  const { factory, handle, calls } = waitingHandle({ gate });
  const runId = "20261109-120000-ca02";
  const out = sink();
  const runPromise = runSpawn({
    task: "long task",
    runsDir,
    repoRoot: repo,
    providerFactory: factory,
    createSandboxImpl: testCreateSandboxImpl(handle),
    runId,
    handleSignals: true,
    out,
  });
  const spawnDone = runPromise.then((r) => r.record);
  await waitFor(() => calls.exec === 1, "exec to start");
  process.emit("SIGTERM");
  gate.resolve();
  const record = await spawnDone;
  assert.equal(record.status, "cancelled");
  assert.equal(record.exitReason, "cancelled");
  assert.equal(record.sessionId, "cancel-session");
  assert.ok(record.closedAt);
  assert.ok(calls.stop >= 1);
  const stored = readRunRecord(runsDir, runId);
  assert.equal(stored.status, "cancelled");
  const events = readEvents(join(runsDir, runId, "events.ndjson"));
  assert.equal(events.length, PI_LINES.length);
  assert.equal(events[0].seq, 1);
});

test("a cancel during an exec that never settles still closes the record cancelled and tears down", async () => {
  const repo = initTempRepo();
  const runsDir = mkdtempSync(join(tmpdir(), "vito-cancel-runs-"));
  const { factory, calls } = waitingHandle();
  const abort = makeAbort();
  const out = sink();
  const runId = "20261109-120000-ca05";
  const stuckSandbox = () => ({
    worktreePath: repo,
    branch: `vito/${runId}`,
    exec: () => new Promise(() => {}),
    close: async () => {},
  });
  const runPromise = runSpawn({
    task: "will hang in exec",
    runsDir,
    repoRoot: repo,
    providerFactory: factory,
    createSandboxImpl: stuckSandbox,
    runId,
    abort,
    handleSignals: false,
    out,
  });
  await waitFor(() => {
    try {
      return readRunRecord(runsDir, runId).status === "running";
    } catch {
      return false;
    }
  }, "running status");
  requestAbort(abort);
  const { record, failure } = await runPromise;
  assert.equal(failure, null);
  assert.equal(record.status, "cancelled");
  assert.equal(record.exitReason, "cancelled");
  assert.ok(record.closedAt);
  assert.equal(calls.stop, 1, "the container is still stopped after an exec that never settles");
  assert.equal(readRunRecord(runsDir, runId).status, "cancelled");
});

test("a cancel that lands while the sandbox is still being built closes the record first", async () => {
  const repo = initTempRepo();
  const runsDir = mkdtempSync(join(tmpdir(), "vito-cancel-runs-"));
  const runId = "20261109-120000-ca07";
  const { factory, calls } = waitingHandle();
  let statusSeenByVendorHandler = null;
  const sandboxUnderSignal = async () => {
    process.on("SIGTERM", () => {
      statusSeenByVendorHandler = readRunRecord(runsDir, runId).status;
    });
    process.emit("SIGTERM");
    return {
      worktreePath: repo,
      branch: `vito/${runId}`,
      exec: async () => ({ stdout: "", stderr: "", exitCode: 0 }),
      close: async () => {},
    };
  };
  const { record } = await runSpawn({
    task: "cancelled mid-build",
    runsDir,
    repoRoot: repo,
    providerFactory: factory,
    createSandboxImpl: sandboxUnderSignal,
    runId,
    handleSignals: true,
    out: sink(),
  });
  assert.equal(statusSeenByVendorHandler, "cancelled");
  assert.equal(record.status, "cancelled");
  assert.equal(record.exitReason, "cancelled");
  assert.ok(record.closedAt);
  assert.ok(calls.stop >= 1);
  assert.equal(readRunRecord(runsDir, runId).status, "cancelled");
});
