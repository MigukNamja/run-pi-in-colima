import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createRunClone, fetchRunBranch } from "../src/handback.mjs";
import { initTempRepo } from "./spawn-one-fixture.mjs";

const git = (cwd, ...args) => execFileSync("git", ["-C", cwd, ...args], { encoding: "utf8" }).trim();

async function agentCommits(withBundle) {
  const repo = initTempRepo();
  const work = mkdtempSync(join(tmpdir(), "vito-handback-"));
  const clone = join(work, "clone");
  await createRunClone({ repoRoot: repo, dest: clone });
  git(clone, "config", "user.email", "a@example.invalid");
  git(clone, "config", "user.name", "agent");
  git(clone, "checkout", "-q", "-b", "vito/r1");
  writeFileSync(join(clone, "f.txt"), "x\n");
  git(clone, "add", "f.txt");
  git(clone, "commit", "-qm", "agent work");
  if (withBundle) git(clone, "bundle", "create", join(work, "out.bundle"), "vito/r1");
  return { repo, work, clone, sha: git(clone, "rev-parse", "HEAD") };
}

for (const [name, withBundle] of [["docker stop (bundle written)", true], ["docker kill (no bundle)", false]]) {
  test(`after ${name} the host holds the agent's commits in its own bare copy`, async () => {
    const { repo, work, clone, sha } = await agentCommits(withBundle);
    try {
      const target = join(work, "host.git");
      assert.equal(await fetchRunBranch({ clonePath: clone, target, branch: "vito/r1" }), sha);
      assert.equal(git(target, "rev-parse", "refs/heads/vito/r1"), sha);
      assert.equal(git(target, "rev-parse", "--is-bare-repository"), "true");
      assert.equal(git(target, "tag", "-l"), "");
    } finally {
      rmSync(repo, { recursive: true, force: true });
      rmSync(work, { recursive: true, force: true });
    }
  });
}

test("the per-run clone has no hooks, no hardlinks and no linked worktree", async () => {
  const repo = initTempRepo();
  const work = mkdtempSync(join(tmpdir(), "vito-handback-clone-"));
  const clone = join(work, "clone");
  try {
    await createRunClone({ repoRoot: repo, dest: clone });
    assert.equal(existsSync(join(clone, ".git", "hooks")), false);
    assert.equal(existsSync(join(clone, ".git", "worktrees")), false);
    assert.equal(git(clone, "worktree", "list", "--porcelain").split("\n").filter((l) => l.startsWith("worktree ")).length, 1);
    assert.equal(readdirSync(join(clone, ".git")).includes("hooks"), false);
  } finally {
    rmSync(repo, { recursive: true, force: true });
    rmSync(work, { recursive: true, force: true });
  }
});

test("a hook planted in the clone never runs during the host fetch", async () => {
  const { repo, work, clone } = await agentCommits(false);
  try {
    const marker = join(work, "ran");
    execFileSync("bash", ["-c", `mkdir -p '${clone}/.git/hooks' && printf '#!/bin/sh\\ntouch ${marker}\\n' > '${clone}/.git/hooks/pre-upload-pack' && chmod +x '${clone}/.git/hooks/pre-upload-pack'`]);
    await fetchRunBranch({ clonePath: clone, target: join(work, "host.git"), branch: "vito/r1" });
    assert.equal(existsSync(marker), false);
  } finally {
    rmSync(repo, { recursive: true, force: true });
    rmSync(work, { recursive: true, force: true });
  }
});
