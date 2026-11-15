import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readEvents } from "../src/events.mjs";
import { createRunRecord, readRunRecord, transitionRunRecord, writeRunRecord } from "../src/run-record.mjs";
import { FIXED_NOW, fakeProviderFactory, initTempRepo, makeFakeHandle, sink, testCreateSandboxImpl } from "./spawn-one-fixture.mjs";
import { runSpawn } from "../spawn-one.mjs";

test("a nonzero pi exit lands the record in failed with the exit code kept", async () => {
  const repo = initTempRepo();
  const runsDir = mkdtempSync(join(tmpdir(), "vito-runs-"));
  const runId = "20261109-090000-cd34";
  const handle = makeFakeHandle({ exitCode: 1, writeSession: false });
  const stops = [];
  const { record, failure } = await runSpawn({
    task: "break on purpose",
    runsDir,
    repoRoot: repo,
    model: "test/model",
    runId,
    providerFactory: fakeProviderFactory(handle, stops),
    createSandboxImpl: testCreateSandboxImpl(handle),
    now: FIXED_NOW,
    out: sink(),
  });
  assert.equal(failure, null);
  assert.equal(record.status, "failed");
  assert.equal(record.exitCode, 1);
  assert.equal(record.exitReason, "pi exited 1");
  assert.ok(record.closedAt);
  const onDisk = readRunRecord(runsDir, runId);
  assert.equal(onDisk.status, "failed");
  assert.equal(onDisk.exitCode, 1);
  assert.deepEqual(stops, [runId]);
  const events = readEvents(join(runsDir, runId, "events.ndjson"));
  assert.equal(events.length, 2, "lines emitted before the failure are kept");
});

test("an orchestration failure still closes the record as failed with the reason", async () => {
  const repo = initTempRepo();
  const runsDir = mkdtempSync(join(tmpdir(), "vito-runs-"));
  const runId = "20261109-090001-ef56";
  const handle = makeFakeHandle();
  const stops = [];
  const { record, failure } = await runSpawn({
    task: "t",
    runsDir,
    repoRoot: repo,
    model: "test/model",
    runId,
    providerFactory: fakeProviderFactory(handle, stops),
    createSandboxImpl: async () => {
      throw new Error("worktree add exploded");
    },
    now: FIXED_NOW,
    out: sink(),
  });
  assert.match(String(failure), /worktree add exploded/);
  assert.equal(record.status, "failed");
  assert.match(record.exitReason, /worktree add exploded/);
  assert.equal(record.container.name, `vito-${runId}`);
  assert.deepEqual(stops, [], "no provider.create ran, so no container to stop");
  assert.equal(record.worktree, null);
  assert.equal(readRunRecord(runsDir, runId).status, "failed");
});

test("a second spawn on the same branch refuses and leaves the first record untouched", async () => {
  const repo = initTempRepo();
  const runsDir = mkdtempSync(join(tmpdir(), "vito-runs-"));
  const runId = "collide";
  const existing = transitionRunRecord(createRunRecord({ runId, task: "original task", createdAt: "2026-11-08T00:00:00.000Z" }), "running");
  writeRunRecord(runsDir, existing);
  const handle = makeFakeHandle();
  const stops = [];
  await assert.rejects(
    () =>
      runSpawn({
        task: "clobber attempt",
        runsDir,
        repoRoot: repo,
        model: "test/model",
        runId,
        providerFactory: fakeProviderFactory(handle, stops),
        createSandboxImpl: testCreateSandboxImpl(handle),
        now: FIXED_NOW,
        out: sink(),
      }),
    /branch 'vito\/collide' is already claimed by run 'collide'/,
  );
  assert.equal(handle.calls.length, 0);
  assert.deepEqual(stops, []);
  const untouched = readRunRecord(runsDir, runId);
  assert.equal(untouched.task, "original task");
  assert.equal(untouched.status, "running");
  assert.equal(existsSync(join(runsDir, runId, "events.ndjson")), false);
});
