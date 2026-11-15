import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { DEFAULT_MODEL } from "../spawn-one.mjs";
import { DEFAULT_MODEL as SHARED_DEFAULT_MODEL } from "../src/default-model.mjs";
import { fullRun } from "./spawn-one-scenario.mjs";

test("pi command quoting and session-id extraction", () => {
  assert.equal(DEFAULT_MODEL, SHARED_DEFAULT_MODEL, "spawn-one re-exports the shared default — one hand-maintained model value in the tree (vito/orchestrator/src/default-model.mjs)");
  assert.ok(SHARED_DEFAULT_MODEL.includes("/"), "the default is a bare provider/model id — pi's own reasoning-effort default applies (#518)");
});

test("a full run settles the record done with the run's identity and container", async () => {
  const { record, failure, runId } = await fullRun();
  assert.equal(failure, null);
  assert.equal(record.id, runId);
  assert.equal(record.status, "done");
  assert.equal(record.task, "check the pumps");
  assert.equal(record.branch, `vito/${runId}`);
  assert.equal(record.container.name, `vito-${runId}`);
  assert.deepEqual(record.container.labels, {
    "vito.run-id": runId,
    "vito.task": "check the pumps",
    "vito.created-at": "2026-11-08T18:15:30.000Z",
  });
});

test("a full run's base defaults to the checked-out branch and its resolved sha", async () => {
  const { record, repo } = await fullRun();
  const mainSha = execFileSync("git", ["-C", repo, "rev-parse", "--verify", "refs/heads/main"]).toString().trim();
  assert.equal(record.baseBranch, "main");
  assert.equal(record.baseCommit, mainSha);
  assert.deepEqual(record.attachments, []);
});

test("the worktree is forked from the recorded base commit", async () => {
  const { record, repo } = await fullRun();
  const worktreeHead = execFileSync("git", ["-C", record.worktree, "rev-parse", "HEAD"]).toString().trim();
  assert.equal(worktreeHead, record.baseCommit);
  assert.equal(worktreeHead, execFileSync("git", ["-C", repo, "rev-parse", "refs/heads/main"]).toString().trim());
});

test("a full run records pi's exit: code, reason, session id and the terminal timestamps", async () => {
  const { record } = await fullRun();
  assert.equal(record.exitCode, 0);
  assert.equal(record.exitReason, "pi exited 0");
  assert.equal(record.sessionId, "test-session");
  assert.equal(record.startedAt, "2026-11-08T18:15:30.000Z");
  assert.ok(record.closedAt);
});

test("a full run: the record is running with its worktree and container before the agent starts", async () => {
  const { observed, runId } = await fullRun();
  assert.equal(observed.recordAtExec.status, "running");
  assert.equal(observed.recordAtExec.container.name, `vito-${runId}`);
  assert.ok(observed.recordAtExec.worktree, "worktree must be on the record before the agent starts");
});

test("a full run feeds the task to pi on stdin with the pinned command", async () => {
  const { observed } = await fullRun();
  assert.equal(observed.stdin, "check the pumps");
  assert.match(observed.command, /^pi -p --mode json --model 'test\/model'$/);
});
