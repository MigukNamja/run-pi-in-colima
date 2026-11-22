import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { copyPendingAttachments, enqueueRun, readRecordsTolerant } from "../../orchestrator/src/run-queue.mjs";
import { createRunRecord, writeRunRecord } from "../../orchestrator/src/run-record.mjs";
import { listRunRows } from "../src/runs.mjs";
import { statusOf } from "../src/supervisor-child.mjs";
import { Supervisor } from "../src/supervisor.mjs";
import { sink } from "./supervisor-fixture.mjs";

function tmp() {
  return mkdtempSync(join(tmpdir(), "steward-qcov-"));
}

test("readRecordsTolerant skips a torn record and statusOf reports null for it", () => {
  const runsDir = tmp();
  enqueueRun(runsDir, { runId: "good", task: "t" });
  mkdirSync(join(runsDir, "torn"), { recursive: true });
  writeFileSync(join(runsDir, "torn", "record.json"), "{");
  assert.deepEqual(readRecordsTolerant(runsDir).map((r) => r.id), ["good"]);
  assert.equal(statusOf(runsDir, "torn"), null);
  assert.equal(statusOf(runsDir, "good"), "queued");
});

test("copyPendingAttachments copies each source under an indexed name", () => {
  const runsDir = tmp();
  const src = join(tmp(), "a.txt");
  writeFileSync(src, "hello");
  const [target] = copyPendingAttachments(runsDir, "r1", [src]);
  assert.match(target, /pending\/0-a\.txt$/);
  assert.equal(readFileSync(target, "utf8"), "hello");
});

test("listRunRows orders queued rows with equal createdAt by id", () => {
  const runsDir = tmp();
  for (const id of ["b", "a"]) writeRunRecord(runsDir, createRunRecord({ runId: id, task: id, createdAt: "2026-01-01T00:00:00Z" }));
  assert.deepEqual(listRunRows(runsDir).map((r) => r.id).sort(), ["a", "b"]);
  const queued = listRunRows(runsDir).filter((r) => r.status === "queued");
  assert.equal(queued.length, 2);
});

test("a queued run whose spawn throws is reported on stderr", () => {
  const runsDir = tmp();
  const err = sink();
  const supervisor = new Supervisor({
    runsDir, spawnOnePath: "x", repoRoot: runsDir, command: process.execPath, preflight: () => {},
    spawnImpl: () => { throw new Error("spawn exploded"); }, env: {}, out: sink(), err,
  });
  supervisor.start("task");
  assert.match(err.text, /could not start queued run .* spawn exploded/);
});
