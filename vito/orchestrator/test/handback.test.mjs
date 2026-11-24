import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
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

async function branchedClone(branchArg) {
  const repo = initTempRepo();
  const work = mkdtempSync(join(tmpdir(), "vito-handback-branch-"));
  const clone = join(work, "clone");
  const first = git(repo, "rev-parse", "HEAD");
  writeFileSync(join(repo, "later.txt"), "later\n");
  git(repo, "add", "later.txt");
  git(repo, "-c", "user.email=a@example.invalid", "-c", "user.name=a", "commit", "-qm", "later");
  const second = git(repo, "rev-parse", "HEAD");
  const base = branchArg === "sha" ? first : second;
  await createRunClone({ repoRoot: repo, dest: clone, branch: "vito/r9", base });
  return { repo, work, clone, base, first, second };
}

for (const kind of ["sha", "head"]) {
  test(`the clone starts on its run branch at the base commit (${kind})`, async () => {
    const { repo, work, clone, base } = await branchedClone(kind);
    try {
      assert.equal(git(clone, "rev-parse", "--abbrev-ref", "HEAD"), "vito/r9");
      assert.equal(git(clone, "rev-parse", "HEAD"), base);
      assert.equal(git(clone, "status", "--porcelain"), "");
    } finally {
      rmSync(repo, { recursive: true, force: true });
      rmSync(work, { recursive: true, force: true });
    }
  });
}

test("the clone keeps no link to the host: no remote, no alternates", async () => {
  const { repo, work, clone } = await branchedClone("sha");
  try {
    assert.equal(git(clone, "remote"), "");
    assert.equal(existsSync(join(clone, ".git", "objects", "info", "alternates")), false);
    assert.equal(execFileSync("git", ["-C", clone, "config", "--local", "--name-only", "--list"], { encoding: "utf8" }).split("\n").filter((k) => /^(remote|branch)\./.test(k)).length, 0);
  } finally {
    rmSync(repo, { recursive: true, force: true });
    rmSync(work, { recursive: true, force: true });
  }
});

test("#1055 hooks and config planted in the clone never run during the host fetch", async () => {
  const { repo, work, clone } = await agentCommits(false);
  const marker = join(work, "pwned");
  try {
    const hook = join(clone, ".git", "hooks");
    mkdirSync(hook, { recursive: true });
    for (const name of ["pre-upload-pack", "post-update", "reference-transaction", "pre-auto-gc"]) {
      writeFileSync(join(hook, name), `#!/bin/sh\ntouch ${marker}\n`, { mode: 0o755 });
    }
    git(clone, "config", "core.fsmonitor", `touch ${marker}`);
    git(clone, "config", "core.hooksPath", hook);
    git(clone, "config", "uploadpack.packObjectsHook", `touch ${marker}; exec`);
    git(clone, "config", "core.sshCommand", `touch ${marker}`);
    await fetchRunBranch({ clonePath: clone, target: join(work, "bare.git"), branch: "vito/r1" });
    assert.equal(existsSync(marker), false);
  } finally {
    rmSync(repo, { recursive: true, force: true });
    rmSync(work, { recursive: true, force: true });
  }
});
