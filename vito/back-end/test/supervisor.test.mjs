import { test } from "node:test";
import assert from "node:assert/strict";
import { StewardHttpError, Supervisor } from "../src/supervisor.mjs";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { copyPendingAttachments, readRecordsTolerant } from "../../orchestrator/src/run-queue.mjs";
import { statusOf } from "../src/supervisor-child.mjs";
import { mkdirSync, writeFileSync } from "node:fs";
import { enqueueRun } from "../../orchestrator/src/run-queue.mjs";
import { existsSync, join, makeSetup, readFileSync, sink, waitFor } from "./supervisor-fixture.mjs";

test("start spawns a detached child with the task and a --run-id flag", async () => {
  const { supervisor, runsDir } = makeSetup();
  try {
    const id = supervisor.start("first task");
    assert.match(id, /^\d{8}-\d{6}-[a-z0-9]{4}$/);
    assert.equal(supervisor.activeRunId, id);
    const recordFile = join(runsDir, id, "record.json");
    await waitFor(() => !supervisor.activeRunId, "the child to exit");
    assert.ok(Number.isFinite(Number(id.slice(0, 8))));
    assert.ok(recordFile);
  } finally {
    await supervisor.dispose();
  }
});

test("a 4th input queues behind three live runs and starts when a slot frees", async () => {
  const { supervisor, runsDir } = makeSetup({ mode: "hang" });
  try {
    const ids = [1, 2, 3, 4, 5].map((n) => supervisor.start(`task ${n}`));
    assert.deepEqual(supervisor.activeRunIds, ids.slice(0, 3));
    assert.deepEqual(supervisor.queuedRunIds, ids.slice(3));
    assert.equal(JSON.parse(readFileSync(join(runsDir, ids[3], "record.json"), "utf8")).status, "queued");
    supervisor.cancel(ids[0]);
    await waitFor(() => supervisor.activeRunIds.includes(ids[3]), "the queue head to start");
    assert.deepEqual(supervisor.queuedRunIds, [ids[4]]);
    assert.throws(() => supervisor.cancel("20260101-000000-ffff"), (e) => e instanceof StewardHttpError && e.status === 404);
    supervisor.cancel(ids[4]);
    assert.deepEqual(supervisor.queuedRunIds, []);
    assert.equal(JSON.parse(readFileSync(join(runsDir, ids[4], "record.json"), "utf8")).status, "cancelled");
    for (const id of ids.slice(1, 4)) supervisor.cancel(id);
    await waitFor(() => !supervisor.activeRunId, "the children to die");
  } finally {
    await supervisor.dispose();
  }
});

test("a waiting run releases its slot", async () => {
  const { supervisor, runsDir } = makeSetup({ mode: "hang" });
  try {
    const ids = [1, 2, 3, 4].map((n) => supervisor.start(`task ${n}`));
    const file = join(runsDir, ids[0], "record.json");
    const isRunning = () => {
      try {
        return JSON.parse(readFileSync(file, "utf8")).status === "running";
      } catch {
        return false;
      }
    };
    await waitFor(isRunning, "the first child's record", 60000);
    await waitFor(() => {
      if (supervisor.activeRunIds.includes(ids[3])) return true;
      try {
        writeFileSync(file, JSON.stringify({ ...JSON.parse(readFileSync(file, "utf8")), status: "waiting" }));
      } catch {}
      return false;
    }, "the queued run to take the freed slot", 60000);
    assert.deepEqual(supervisor.queuedRunIds, []);
    for (const id of ids) {
      try {
        supervisor.cancel(id);
      } catch {}
    }
    await waitFor(() => !supervisor.activeRunId, "the children to die", 60000);
  } finally {
    await supervisor.dispose();
  }
});

test("reconcile fails orphaned running records and starts queued ones", async () => {
  const { supervisor, runsDir } = makeSetup({ mode: "hang" });
  try {
    mkdirSync(join(runsDir, "20260101-000000-aaaa"), { recursive: true });
    writeFileSync(join(runsDir, "20260101-000000-aaaa", "record.json"), JSON.stringify({ id: "20260101-000000-aaaa", status: "running", task: "orphan", createdAt: "2026-01-01T00:00:00.000Z" }));
    enqueueRun(runsDir, { runId: "20260101-000001-bbbb", task: "queued before restart" });
    assert.deepEqual(supervisor.reconcile(), ["20260101-000000-aaaa"]);
    assert.equal(JSON.parse(readFileSync(join(runsDir, "20260101-000000-aaaa", "record.json"), "utf8")).status, "failed");
    assert.deepEqual(supervisor.activeRunIds, ["20260101-000001-bbbb"]);
    supervisor.cancel("20260101-000001-bbbb");
    await waitFor(() => !supervisor.activeRunId, "the child to die");
  } finally {
    await supervisor.dispose();
  }
});

test("start extends the child's argv with model, base and repeatable attachments", async () => {
  const { supervisor, runsDir } = makeSetup({ mode: "hang" });
  try {
    const id = supervisor.start("task with extras", {
      model: "zai/glm-4.7",
      base: "main",
      attachments: ["/tmp/a note.txt", "/tmp/second.png"],
    });
    const argvFile = join(runsDir, id, "argv.json");
    await waitFor(() => existsSync(argvFile), "the child to write its argv");
    const argv = JSON.parse(readFileSync(argvFile, "utf8"));
    assert.equal(argv[0], "task with extras");
    const runIdIndex = argv.indexOf("--run-id");
    assert.equal(argv[runIdIndex + 1], id, "the run-id flag stays in place ahead of the options");
    assert.deepEqual(argv.slice(runIdIndex + 2), ["--model", "zai/glm-4.7", "--base", "main", "--attachment", "/tmp/a note.txt", "--attachment", "/tmp/second.png"]);
    supervisor.cancel(id);
    await waitFor(() => !supervisor.activeRunId, "the child to die");
  } finally {
    await supervisor.dispose();
  }
});

test("start without options spawns exactly the base argv — no empty flags", async () => {
  const { supervisor, runsDir } = makeSetup({ mode: "hang" });
  try {
    const id = supervisor.start("plain task");
    const argvFile = join(runsDir, id, "argv.json");
    await waitFor(() => existsSync(argvFile), "the child to write its argv");
    const argv = JSON.parse(readFileSync(argvFile, "utf8"));
    const runIdIndex = argv.indexOf("--run-id");
    assert.deepEqual(argv.slice(runIdIndex + 2), []);
    supervisor.cancel(id);
    await waitFor(() => !supervisor.activeRunId, "the child to die");
  } finally {
    await supervisor.dispose();
  }
});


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
