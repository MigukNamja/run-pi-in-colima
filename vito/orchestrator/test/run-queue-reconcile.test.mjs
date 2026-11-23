import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { enqueueRun, queueOrder, readRecordsTolerant, reconcileRuns } from "../src/run-queue.mjs";
import { readRunRecord, transitionRunRecord, writeRunRecord } from "../src/run-record.mjs";

function seed(status) {
  const runsDir = mkdtempSync(join(tmpdir(), "vito-reconcile-"));
  const record = enqueueRun(runsDir, { runId: `20261122-000000-${status.slice(0, 4).padEnd(4, "0")}`, task: status });
  if (status === "queued") return { runsDir, id: record.id };
  const running = transitionRunRecord(record, "running");
  writeRunRecord(runsDir, status === "running" ? running : transitionRunRecord(running, status));
  return { runsDir, id: record.id };
}

for (const status of ["running", "waiting", "review"]) {
  test(`an unowned ${status} run is failed as interrupted`, () => {
    const { runsDir, id } = seed(status);
    assert.deepEqual(reconcileRuns(runsDir), [id]);
    const record = readRunRecord(runsDir, id);
    assert.equal(record.status, "failed");
    assert.match(record.exitReason, /^interrupted: /);
  });

  test(`an owned ${status} run is left alone`, () => {
    const { runsDir, id } = seed(status);
    assert.deepEqual(reconcileRuns(runsDir, { isOwned: (x) => x === id }), []);
    assert.equal(readRunRecord(runsDir, id).status, status);
  });
}

test("a queued run survives reconcile and stays in the queue", () => {
  const { runsDir, id } = seed("queued");
  assert.deepEqual(reconcileRuns(runsDir), []);
  assert.deepEqual(queueOrder(readRecordsTolerant(runsDir)).map((r) => r.id), [id]);
});
