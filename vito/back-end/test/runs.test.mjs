import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createRunRecord, transitionRunRecord, writeRunRecord } from "../../orchestrator/src/run-record.mjs";
import { RunRecordError, eventsStats, listRunRows, projectRow, readRunRecordOr, runDetailRow, sortNewestFirst, titleOf, validRunId } from "../src/runs.mjs";

function seedRun(runsDir, id, task, overrides = {}) {
  let record = createRunRecord({ runId: id, task, createdAt: overrides.createdAt ?? `${id.slice(0, 4)}-${id.slice(4, 6)}-${id.slice(6, 8)}T00:00:00Z` });
  for (const [status, patch] of overrides.steps ?? []) {
    record = transitionRunRecord(record, status, patch);
  }
  if (overrides.raw) {
    writeFileSync(join(runsDir, id, "record.json"), overrides.raw);
    return null;
  }
  writeRunRecord(runsDir, record);
  return record;
}

function makeRunsDir() {
  const runsDir = mkdtempSync(join(tmpdir(), "steward-runs-"));
  return runsDir;
}

test("titleOf caps the first task line", () => {
  assert.equal(titleOf("fix the pump\nsecond line"), "fix the pump");
  assert.equal(titleOf("  trimmed  "), "trimmed");
  assert.equal(titleOf(""), "");
  const long = "x".repeat(100);
  assert.equal(titleOf(long).length, 80);
  assert.ok(titleOf(long).endsWith("…"));
});

test("validRunId accepts container-name safe ids only", () => {
  assert.equal(validRunId("20261109-120000-ab12"), true);
  assert.equal(validRunId("v1_2.3-x"), true);
  assert.equal(validRunId("../escape"), false);
  assert.equal(validRunId("-lead"), false);
  assert.equal(validRunId("has/slash"), false);
  assert.equal(validRunId(42), false);
});

test("readRunRecordOr returns null for missing records and throws with the path for broken ones", () => {
  const runsDir = makeRunsDir();
  assert.equal(readRunRecordOr(runsDir, "nope"), null);
  mkdirSync(join(runsDir, "bad1"), { recursive: true });
  writeFileSync(join(runsDir, "bad1", "record.json"), "{not json");
  assert.throws(() => readRunRecordOr(runsDir, "bad1"), (e) => {
    assert.ok(e instanceof RunRecordError);
    assert.match(e.message, /bad1\/record\.json/);
    assert.match(e.message, /not valid JSON/);
    return true;
  });
  mkdirSync(join(runsDir, "bad2"), { recursive: true });
  writeFileSync(join(runsDir, "bad2", "record.json"), JSON.stringify({ id: "bad2" }));
  assert.throws(() => readRunRecordOr(runsDir, "bad2"), /missing required field\(s\): status, task, createdAt/);
});

test("listRunRows projects every record newest first with controllable flags", () => {
  const runsDir = makeRunsDir();
  mkdirSync(join(runsDir, "a"), { recursive: true });
  mkdirSync(join(runsDir, "b"), { recursive: true });
  mkdirSync(join(runsDir, "ghost"), { recursive: true });
  seedRun(runsDir, "a", "task a\nmore", { createdAt: "2026-11-09T01:00:00Z", steps: [["running", { startedAt: "2026-11-09T01:00:01Z" }]] });
  seedRun(runsDir, "b", "task b", { createdAt: "2026-11-09T02:00:00Z", steps: [["running", {}], ["done", { exitCode: 0, exitReason: "pi exited 0", closedAt: "2026-11-09T02:05:00Z" }]] });
  const rows = listRunRows(runsDir, { controllableId: "a" });
  assert.deepEqual(rows.map((r) => r.id), ["b", "a"]);
  assert.equal(rows[1].controllable, true);
  assert.equal(rows[0].controllable, false);
  assert.equal(rows[0].status, "done");
  assert.equal(rows[0].closedAt, "2026-11-09T02:05:00Z");
  assert.equal(rows[1].title, "task a");
  assert.equal(rows[1].branch, "vito/a");
  assert.ok(!("sessionId" in rows[0]));
  assert.deepEqual(listRunRows(join(runsDir, "missing-dir")), []);
  mkdirSync(join(runsDir, "torn"), { recursive: true });
  writeFileSync(join(runsDir, "torn", "record.json"), "{");
  assert.throws(() => listRunRows(runsDir), /torn\/record\.json/);
});

test("listRunRows skips a run whose record vanishes between the listing and the read", () => {
  const runsDir = makeRunsDir();
  seedRun(runsDir, "keep", "survives the vanish", { createdAt: "2026-11-09T04:00:00Z" });
  seedRun(runsDir, "gone", "record deleted after the listing", { createdAt: "2026-11-09T05:00:00Z" });
  rmSync(join(runsDir, "gone", "record.json"));
  assert.deepEqual(listRunRows(runsDir).map((row) => row.id), ["keep"]);
});

test("projectRow tolerates sparse records", () => {
  const row = projectRow({ id: "x", status: "queued", task: "t", createdAt: "2026-11-09T00:00:00Z" }, false);
  assert.equal(row.startedAt, null);
  assert.equal(row.exitReason, null);
  assert.equal(row.worktree, null);
  assert.equal(row.controllable, false);
});

test("runDetailRow adds event stats and orchestrator extras", () => {
  const runsDir = makeRunsDir();
  mkdirSync(join(runsDir, "d1"), { recursive: true });
  seedRun(runsDir, "d1", "detail task", { createdAt: "2026-11-09T03:00:00Z" });
  const eventsFile = join(runsDir, "d1", "events.ndjson");
  writeFileSync(eventsFile, `{"seq":1,"line":"one"}\n{"seq":2,"line":"two"}\n`);
  const row = runDetailRow(runsDir, "d1", { controllableId: "d1" });
  assert.equal(row.eventCount, 2);
  assert.equal(row.lastSeq, 2);
  assert.equal(row.controllable, true);
  assert.equal(row.container.name, "vito-d1");
  assert.equal(row.sessionId, null);
  assert.equal(runDetailRow(runsDir, "missing"), null);
  writeFileSync(eventsFile, `{"seq":1,"line":"one"}\n{"seq"`);
  assert.equal(runDetailRow(runsDir, "d1").eventCount, 1);
  assert.equal(runDetailRow(runsDir, "d1").lastSeq, 1);
});

test("eventsStats counts complete lines and fails loudly on a corrupt last line", () => {
  const runsDir = makeRunsDir();
  mkdirSync(join(runsDir, "e1"), { recursive: true });
  const file = join(runsDir, "e1", "events.ndjson");
  assert.deepEqual(eventsStats(file), { count: 0, lastSeq: 0 });
  writeFileSync(file, `{"seq":1,"line":"a"}\n{"seq":2,"line":"b"}\n{"seq":3,"line":"c"}`);
  assert.deepEqual(eventsStats(file), { count: 2, lastSeq: 2 });
  writeFileSync(file, `{"seq":1,"line":"a"}\nnope\n`);
  assert.throws(() => eventsStats(file), /e1\/events\.ndjson/);
  writeFileSync(file, `{"seq":1,"line":"a"}\n{"line":"noseq"}\n`);
  assert.throws(() => eventsStats(file), /no usable seq/);
});

test("sortNewestFirst breaks createdAt ties by id descending", () => {
  const rows = [
    { id: "20261109-000001-aa", createdAt: "2026-11-09T00:00:00Z" },
    { id: "20261109-000001-ab", createdAt: "2026-11-09T00:00:00Z" },
    { id: "20261108-235900-aa", createdAt: "2026-11-08T23:59:00Z" },
  ];
  assert.deepEqual(sortNewestFirst(rows).map((r) => r.id), [
    "20261109-000001-ab",
    "20261109-000001-aa",
    "20261108-235900-aa",
  ]);
});


test("listRunRows orders queued rows with equal createdAt by id", () => {
  const runsDir = mkdtempSync(join(tmpdir(), "steward-qcov-"));
  for (const id of ["b", "a"]) writeRunRecord(runsDir, createRunRecord({ runId: id, task: id, createdAt: "2026-01-01T00:00:00Z" }));
  assert.deepEqual(listRunRows(runsDir).map((r) => r.id).sort(), ["a", "b"]);
  const queued = listRunRows(runsDir).filter((r) => r.status === "queued");
  assert.equal(queued.length, 2);
});
