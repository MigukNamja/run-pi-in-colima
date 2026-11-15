import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { branchForRun } from "../src/run-record.mjs";
import { captureSessionFile, resolveBaseBranch } from "../src/spawn-git.mjs";
import { runSpawn } from "../spawn-one.mjs";
import { FIXED_NOW, fakeProviderFactory, initTempRepo, makeFakeHandle, sink, testCreateSandboxImpl } from "./spawn-one-fixture.mjs";

test("resolveBaseBranch: explicit base, detached HEAD, and the refusal", async () => {
  const repo = initTempRepo();
  const mainSha = execFileSync("git", ["-C", repo, "rev-parse", "refs/heads/main"]).toString().trim();
  assert.deepEqual(await resolveBaseBranch(repo, "main"), { baseBranch: "main", baseCommit: mainSha });
  assert.deepEqual(await resolveBaseBranch(repo, mainSha), { baseBranch: mainSha, baseCommit: mainSha });
  await assert.rejects(() => resolveBaseBranch(repo, "does-not-exist"), /base branch 'does-not-exist' does not exist/);
  assert.deepEqual(await resolveBaseBranch(repo, undefined), { baseBranch: "main", baseCommit: mainSha });
  execFileSync("git", ["-C", repo, "checkout", "--quiet", "--detach", "main"]);
  assert.deepEqual(await resolveBaseBranch(repo, undefined), { baseBranch: null, baseCommit: mainSha });
});

test("a --base that does not exist refuses, naming the branch, with no run folder", async () => {
  const repo = initTempRepo();
  const runsDir = mkdtempSync(join(tmpdir(), "vito-runs-nobase-"));
  try {
    await assert.rejects(
      () =>
        runSpawn({
          task: "t",
          runsDir,
          repoRoot: repo,
          model: "test/model",
          runId: "20261109-193100-cc01",
          base: "does-not-exist",
          providerFactory: fakeProviderFactory(makeFakeHandle(), []),
          createSandboxImpl: testCreateSandboxImpl(makeFakeHandle()),
          now: FIXED_NOW,
          out: sink(),
        }),
      /base branch 'does-not-exist' does not exist/,
    );
    assert.deepEqual(readdirSync(runsDir), [], "no run folder may be created for a refused base");
  } finally {
    rmSync(repo, { recursive: true, force: true });
    rmSync(runsDir, { recursive: true, force: true });
  }
});

test("a run branch that already exists in the repo refuses to claim it", async () => {
  const repo = initTempRepo();
  const runsDir = mkdtempSync(join(tmpdir(), "vito-runs-claimrepo-"));
  const runId = "already-in-repo";
  execFileSync("git", ["-C", repo, "branch", branchForRun(runId)]);
  try {
    await assert.rejects(
      () =>
        runSpawn({
          task: "t",
          runsDir,
          repoRoot: repo,
          model: "test/model",
          runId,
          providerFactory: fakeProviderFactory(makeFakeHandle(), []),
          createSandboxImpl: testCreateSandboxImpl(makeFakeHandle()),
          now: FIXED_NOW,
          out: sink(),
        }),
      /branch 'vito\/already-in-repo' already exists in the repo/,
    );
    assert.deepEqual(readdirSync(runsDir), [], "no run folder may be created for a refused branch");
  } finally {
    rmSync(repo, { recursive: true, force: true });
    rmSync(runsDir, { recursive: true, force: true });
  }
});

test("captureSessionFile picks the newest pi session jsonl or nothing", () => {
  const worktree = mkdtempSync(join(tmpdir(), "vito-wt-"));
  assert.equal(captureSessionFile(worktree, "/dev/null-target-x"), null);
  const dir = join(worktree, ".sandcastle", "pi-sessions");
  mkdirSync(dir, { recursive: true });
  assert.equal(captureSessionFile(worktree, join(worktree, "out.jsonl")), null);
  writeFileSync(join(dir, "older.jsonl"), "old\n");
  writeFileSync(join(dir, "newer.jsonl"), "new\n");
  writeFileSync(join(dir, "ignore.txt"), "x\n");
  const target = join(worktree, "captured.jsonl");
  const captured = captureSessionFile(worktree, target);
  assert.equal(captured, target);
  assert.equal(readFileSync(target, "utf8"), "new\n");
});
