import { test } from "node:test";
import assert from "node:assert/strict";

import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { configMounts, missingModelsConfig } from "../src/spawn-cli.mjs";
import { runSpawn } from "../src/spawn-run.mjs";
import { BaseBranchError, resolveBaseBranch } from "../src/spawn-git.mjs";
import { fakeProviderFactory, initTempRepo, makeFakeHandle, sink, testCreateSandboxImpl } from "./spawn-one-fixture.mjs";

test("missingModelsConfig points at the provisioning script and refuses", () => {
  const err = sink();
  assert.equal(missingModelsConfig(join(tmpdir(), "no-such-repo", "models.json"), err), true);
  assert.match(err.text, /ERROR: .*models\.json missing/);
  assert.match(err.text, /bin\/init-repo\.sh/);
});

test("configMounts mounts the advisor config when the repo carries one", () => {
  const repo = mkdtempSync(join(tmpdir(), "vito-advisor-"));
  try {
    mkdirSync(join(repo, ".sandcastle"));
    writeFileSync(join(repo, ".sandcastle", "models.json"), "{}\n");
    writeFileSync(join(repo, ".sandcastle", "advisor.json"), "{}\n");
    const mounts = configMounts(repo);
    assert.equal(mounts.length, 2);
    assert.match(mounts[1].hostPath, /advisor\.json$/);
    assert.equal(mounts[1].sandboxPath, "/home/agent/.sandcastle-config/advisor.json");
    assert.equal(mounts[1].readonly, true);
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
});

test("resolveBaseBranch refuses a checked-out branch whose ref has no commit", async () => {
  const repo = initTempRepo();
  try {
    writeFileSync(join(repo, ".git", "HEAD"), "ref: refs/heads/broken\n");
    writeFileSync(join(repo, ".git", "refs", "heads", "broken"), "1234567890abcdef1234567890abcdef12345678\n");
    await assert.rejects(resolveBaseBranch(repo, undefined), (e) => e instanceof BaseBranchError && /branch 'broken' has no commits/.test(e.message));
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
});

test("a run whose sandbox close fails still writes its record and says so", async () => {
  const repo = initTempRepo();
  const runsDir = mkdtempSync(join(tmpdir(), "vito-close-fail-"));
  const handle = makeFakeHandle();
  handle.close = async () => {
    throw new Error("worktree vanished");
  };
  const out = sink();
  const stops = [];
  try {
    const { record } = await runSpawn({
      task: "close badly",
      runsDir,
      repoRoot: repo,
      close: true,
      runId: "20261109-120000-close1",
      providerFactory: fakeProviderFactory(handle, stops),
      createSandboxImpl: testCreateSandboxImpl(handle),
      now: () => new Date("2026-11-09T12:00:00.000Z"),
      out,
      handleSignals: false,
    });
    assert.equal(record.id, "20261109-120000-close1");
    assert.match(out.text, /close failed: worktree vanished/);
    assert.equal(stops.length, 0, "close: true keeps the container, so stop is not called");
  } finally {
    rmSync(repo, { recursive: true, force: true });
    rmSync(runsDir, { recursive: true, force: true });
  }
});
