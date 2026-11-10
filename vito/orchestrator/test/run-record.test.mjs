import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  BranchClaimError,
  claimBranch,
  containerNameForRun,
  createRunRecord,
  IllegalTransitionError,
  makeRunId,
  branchForRun,
  readRunRecord,
  runRecordPath,
  transitionRunRecord,
  writeRunRecord,
} from "../src/run-record.mjs";

function tempRunsDir() {
  return mkdtempSync(join(tmpdir(), "vito-run-record-"));
}

test("makeRunId is docker-name-safe and time-sortable", () => {
  const id = makeRunId(new Date("2026-11-08T18:15:30Z"), () => 0.5);
  assert.match(id, /^20261108-181530-[0-9a-f]{4}$/);
  assert.equal(containerNameForRun(id), `vito-${id}`);
  assert.equal(branchForRun(id), `vito/${id}`);
});

test("a fresh record is queued and carries creator-owned container identity", () => {
  const record = createRunRecord({ runId: "20261108-181530-ab12", task: "do the thing", createdAt: "2026-11-08T18:15:30.000Z" });
  assert.equal(record.status, "queued");
  assert.equal(record.branch, "vito/20261108-181530-ab12");
  assert.equal(record.container.name, "vito-20261108-181530-ab12");
  assert.equal(record.container.labels["vito.run-id"], "20261108-181530-ab12");
  assert.equal(record.container.labels["vito.task"], "do the thing");
  assert.equal(record.container.labels["vito.created-at"], "2026-11-08T18:15:30.000Z");
  assert.equal(record.worktree, null);
  assert.equal(record.session, null);
  assert.equal(record.exitReason, null);
  assert.equal(record.baseBranch, null);
  assert.equal(record.baseCommit, null);
  assert.equal(record.model, null);
  assert.deepEqual(record.attachments, []);
  const based = createRunRecord({
    runId: "r2",
    task: "t",
    baseBranch: "main",
    baseCommit: "abc123",
    attachments: [{ name: "a.png", bytes: 3, mediaType: "image/png" }],
    model: "greenpt/glm-5.3-flash",
  });
  assert.equal(based.baseBranch, "main");
  assert.equal(based.baseCommit, "abc123");
  assert.equal(based.model, "greenpt/glm-5.3-flash");
  assert.deepEqual(based.attachments, [{ name: "a.png", bytes: 3, mediaType: "image/png" }]);
});

test("transitions are legal-only", () => {
  const record = createRunRecord({ runId: "r1", task: "t" });
  const running = transitionRunRecord(record, "running");
  assert.equal(running.status, "running");
  assert.ok(running.startedAt);
  const done = transitionRunRecord(running, "done", { exitReason: "pi exited 0" });
  assert.equal(done.status, "done");
  assert.ok(done.closedAt);
  assert.throws(() => transitionRunRecord(record, "done"), IllegalTransitionError);
  assert.throws(() => transitionRunRecord(record, "nonsense"), IllegalTransitionError);
  assert.throws(() => transitionRunRecord(done, "running"), IllegalTransitionError);
  assert.throws(() => transitionRunRecord(record, "review"), IllegalTransitionError);
});

test("write is atomic: no tmp residue, round-trips, stale tmp never read", () => {
  const runsDir = tempRunsDir();
  const record = createRunRecord({ runId: "atomic-1", task: "t" });
  const file = writeRunRecord(runsDir, record);
  assert.equal(file, runRecordPath(runsDir, "atomic-1"));
  assert.ok(existsSync(file));
  assert.equal(existsSync(`${file}.tmp`), false);
  assert.equal(readRunRecord(runsDir, "atomic-1").task, "t");
  writeFileSync(`${file}.tmp`, "{ half-written");
  const running = transitionRunRecord(record, "running");
  writeRunRecord(runsDir, running);
  assert.equal(existsSync(`${file}.tmp`), false);
  assert.equal(readRunRecord(runsDir, "atomic-1").status, "running");
});

test("a second spawn on the same branch refuses instead of clobbering", () => {
  const runsDir = tempRunsDir();
  const existing = transitionRunRecord(createRunRecord({ runId: "first", task: "t" }), "running");
  writeRunRecord(runsDir, existing);
  assert.throws(() => claimBranch(runsDir, branchForRun("first")), (e) => {
    assert.ok(e instanceof BranchClaimError);
    assert.match(e.message, /already claimed by run 'first'/);
    assert.match(e.message, /status running/);
    return true;
  });
  assert.equal(claimBranch(runsDir, branchForRun("second")), null);
  assert.equal(readRunRecord(runsDir, "first").status, "running");
});

test("a branch name that already exists in the repo refuses to claim; two runs may share a base", () => {
  const runsDir = tempRunsDir();
  assert.throws(() => claimBranch(runsDir, "vito/taken", { existsInRepo: true }), (e) => {
    assert.ok(e instanceof BranchClaimError);
    assert.match(e.message, /branch 'vito\/taken' already exists in the repo/);
    return true;
  });
  assert.equal(claimBranch(runsDir, "vito/free", { existsInRepo: false }), null);
  const first = transitionRunRecord(createRunRecord({ runId: "one", task: "t" }), "running");
  writeRunRecord(runsDir, first);
  assert.equal(claimBranch(runsDir, branchForRun("two")), null, "a shared base is only read, never claimed");
});

test("findRunByBranch scans an empty or missing runs dir as unclaimed", () => {
  const runsDir = tempRunsDir();
  assert.equal(claimBranch(runsDir, "vito/nothing"), null);
});
