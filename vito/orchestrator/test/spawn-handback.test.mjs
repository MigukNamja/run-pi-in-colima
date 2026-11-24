import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FIXED_NOW, fakeProviderFactory, initTempRepo, makeFakeHandle, sink, testCreateSandboxImpl } from "./spawn-one-fixture.mjs";
import { runSpawn } from "../spawn-one.mjs";

const git = (cwd, ...args) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();

test("after the agent is killed mid-run the host still holds its commit in a bare copy", async () => {
  const repo = initTempRepo();
  const runsDir = mkdtempSync(join(tmpdir(), "vito-runs-"));
  const runId = "20261109-100000-ab12";
  const handle = makeFakeHandle({
    exitCode: 137,
    onExec: (_command, opts) => {
      git(opts.cwd, "config", "user.email", "agent@example.invalid");
      git(opts.cwd, "config", "user.name", "agent");
      git(opts.cwd, "commit", "-q", "--allow-empty", "-m", "agent work");
    },
  });
  const out = sink();
  await runSpawn({
    task: "t",
    runsDir,
    repoRoot: repo,
    model: "test/model",
    runId,
    providerFactory: fakeProviderFactory(handle, []),
    createSandboxImpl: testCreateSandboxImpl(handle),
    now: FIXED_NOW,
    out,
    handleSignals: false,
  });
  const target = join(runsDir, runId, "handback.git");
  assert.equal(git(target, "rev-parse", "--is-bare-repository"), "true");
  assert.equal(git(target, "log", "-1", "--format=%s", `refs/heads/vito/${runId}`), "agent work");
  assert.match(out.text, /handback: vito\//);
});

test("a failed host fetch is reported but does not fail the run", async () => {
  const repo = initTempRepo();
  const runsDir = mkdtempSync(join(tmpdir(), "vito-runs-"));
  const handle = makeFakeHandle();
  const out = sink();
  const { failure } = await runSpawn({
    task: "t",
    runsDir,
    repoRoot: repo,
    model: "test/model",
    runId: "20261109-100001-cd34",
    providerFactory: fakeProviderFactory(handle, []),
    createSandboxImpl: testCreateSandboxImpl(handle),
    handbackFetchImpl: async () => {
      throw new Error("boom");
    },
    now: FIXED_NOW,
    out,
    handleSignals: false,
  });
  assert.equal(failure, null);
  assert.match(out.text, /handback failed: boom/);
});
