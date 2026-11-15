import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runSpawn } from "../spawn-one.mjs";
import { makeAbort, requestAbort } from "../src/spawn-cancel.mjs";
import { readRunRecord } from "../src/run-record.mjs";
import { deferred, initTempRepo, sink, testCreateSandboxImpl, waitingHandle, waitFor } from "./cancel-fixture.mjs";

test("a pre-cancelled spawn closes the record as cancelled without creating a container", async () => {
  const repo = initTempRepo();
  const runsDir = mkdtempSync(join(tmpdir(), "vito-cancel-runs-"));
  const { factory, calls } = waitingHandle();
  const abort = makeAbort();
  requestAbort(abort);
  const out = sink();
  const { record } = await runSpawn({
    task: "will not start",
    runsDir,
    repoRoot: repo,
    providerFactory: factory,
    createSandboxImpl: testCreateSandboxImpl({ exec: async () => ({ stdout: "", stderr: "", exitCode: 0 }), close: async () => {} }),
    runId: "20261109-120000-ca01",
    abort,
    handleSignals: false,
    out,
  });
  assert.equal(record.status, "cancelled");
  assert.equal(record.exitReason, "cancelled");
  assert.ok(record.closedAt);
  assert.equal(calls.exec, 0);
  const stored = readRunRecord(runsDir, record.id);
  assert.equal(stored.status, "cancelled");
  assert.equal(readRunRecord(runsDir, record.id).branch, "vito/20261109-120000-ca01");
});

test("a cancel racing a finished run loses cleanly and never rewrites done", async () => {
  const repo = initTempRepo();
  const runsDir = mkdtempSync(join(tmpdir(), "vito-cancel-runs-"));
  const { factory, handle } = waitingHandle();
  const runId = "20261109-120000-ca03";
  const abort = makeAbort();
  const out = sink();
  const runPromise = runSpawn({
    task: "quick task",
    runsDir,
    repoRoot: repo,
    providerFactory: factory,
    createSandboxImpl: testCreateSandboxImpl(handle),
    runId,
    abort,
    handleSignals: false,
    out,
  });
  await waitFor(() => {
    try {
      return readRunRecord(runsDir, "20261109-120000-ca03").status === "done";
    } catch {
      return false;
    }
  }, "the run to finish");
  requestAbort(abort);
  abort.stopSandbox?.();
  const { record } = await runPromise;
  assert.equal(record.status, "done");
  assert.equal(readRunRecord(runsDir, "20261109-120000-ca03").status, "done");
});

test("an orchestration failure after a cancel lands as cancelled, never failed", async () => {
  const repo = initTempRepo();
  const runsDir = mkdtempSync(join(tmpdir(), "vito-cancel-runs-"));
  const gate = deferred();
  const { factory, calls } = waitingHandle({ gate });
  const abort = makeAbort();
  const failingSandbox = async () => {
    await gate.promise;
    throw new Error("worktree exploded");
  };
  const out = sink();
  const runPromise = runSpawn({
    task: "task",
    runsDir,
    repoRoot: repo,
    providerFactory: factory,
    createSandboxImpl: failingSandbox,
    runId: "20261109-120000-ca04",
    abort,
    handleSignals: false,
    out,
  });
  await waitFor(() => {
    try {
      return readRunRecord(runsDir, "20261109-120000-ca04").status === "running";
    } catch {
      return false;
    }
  }, "running status");
  requestAbort(abort);
  gate.resolve();
  const { record, failure } = await runPromise;
  assert.ok(failure);
  assert.equal(record.status, "cancelled");
  assert.equal(readRunRecord(runsDir, "20261109-120000-ca04").status, "cancelled");
});
