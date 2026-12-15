/**
 * Seam: the comment gate's content reads — git-diff.mjs's one
 * `cat-file --batch` over every requested path (#489), the per-path
 * worktree fallback for paths the batch cannot resolve (the unmerged-entry
 * trigger the per-path read used), and the commit-tree read `--base` scopes
 * against (part of the comment-gate/src/nocomments.mjs spec family).
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { revContents, stagedContents } from "../src/nocomments/git-diff.mjs";

function conflictRepo() {
  const dir = mkdtempSync(join(tmpdir(), "nocomments-diff-"));
  const g = (args) => {
    const r = spawnSync("git", args, { cwd: dir, encoding: "utf8" });
    assert.equal(r.status, 0, `git ${args.join(" ")} failed: ${r.stderr}`);
    return r.stdout;
  };
  spawnSync("git", ["init", "-q", "-b", "main", dir]);
  g(["config", "user.email", "test@example.com"]);
  g(["config", "user.name", "Test"]);
  writeFileSync(join(dir, "c.txt"), "base\n");
  g(["add", "-A"]);
  g(["commit", "-q", "-m", "base"]);
  g(["checkout", "-q", "-b", "side"]);
  writeFileSync(join(dir, "c.txt"), "side\n");
  g(["commit", "-qam", "side"]);
  g(["checkout", "-q", "main"]);
  writeFileSync(join(dir, "c.txt"), "main\n");
  g(["commit", "-qam", "main"]);
  spawnSync("git", ["merge", "side"], { cwd: dir, encoding: "utf8" });
  assert.match(readFileSync(join(dir, "c.txt"), "utf8"), /^<{7}/, "the fixture must be a live conflict");
  return { dir, g };
}

test("stagedContents falls back to the worktree for a path the batch cannot resolve (unmerged)", () => {
  const { dir, g } = conflictRepo();
  try {
    assert.match(g(["status", "--porcelain"]), /^UU/, "the fixture carries an unmerged entry");
    const contents = stagedContents(dir, ["c.txt"]);
    assert.equal(contents.get("c.txt"), readFileSync(join(dir, "c.txt"), "utf8"), "the conflicted worktree bytes, not null");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("stagedContents throws when an unmerged path is also unreadable in the worktree", () => {
  const { dir } = conflictRepo();
  try {
    rmSync(join(dir, "c.txt"));
    assert.throws(() => stagedContents(dir, ["c.txt"]), /cannot read staged content for c\.txt: absent from the index and unreadable in the worktree/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("stagedContents answers the batch with the indexed bytes of a path it resolves", () => {
  const rel = "comment-gate/src/nocomments/git-diff.mjs";
  const indexed = spawnSync("git", ["show", `:${rel}`], { encoding: "buffer", maxBuffer: 64 * 1024 * 1024 });
  assert.equal(indexed.status, 0, `the path must be in the index for the batch to resolve it: ${indexed.stderr}`);
  const contents = stagedContents(process.cwd(), [rel]);
  assert.deepEqual([...contents.keys()], [rel], "the batch answers with exactly the path asked for");
  assert.equal(contents.get(rel).toString("utf8"), indexed.stdout.toString("utf8"), "the size the batch header carries is the byte count the slice runs on");
});

test("revContents answers a commit tree's bytes and refuses a path that tree does not carry", () => {
  const rel = "comment-gate/src/nocomments/git-diff.mjs";
  const head = spawnSync("git", ["rev-parse", "--verify", "HEAD"], { encoding: "utf8" }).stdout.trim();
  const committed = spawnSync("git", ["show", `${head}:${rel}`], { encoding: "buffer", maxBuffer: 64 * 1024 * 1024 });
  assert.equal(committed.status, 0, `the path must exist at HEAD for the tree read to answer it: ${committed.stderr}`);
  const contents = revContents(head, [rel]);
  assert.deepEqual([...contents.keys()], [rel], "the tree read answers with exactly the path asked for");
  assert.equal(contents.get(rel).toString("utf8"), committed.stdout.toString("utf8"), "the bytes are the commit's own, read at the sha the caller pinned");
  assert.throws(() => revContents(head, ["comment-gate/src/nocomments/absent-file.mjs"]),
    /carries no bytes for \["comment-gate\/src\/nocomments\/absent-file\.mjs"\]/,
    "a path the tree does not carry is a refusal, never a worktree read");
  assert.deepEqual([...revContents(head, []).keys()], [], "a selection that named no paths spawns no batch and answers no content");
});
