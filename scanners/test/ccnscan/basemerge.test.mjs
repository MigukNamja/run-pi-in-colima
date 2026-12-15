/**
 * Which base a merge is judged against. A merge that brings the base branch in
 * already carries that branch's history, so the change the ceiling reads is what
 * the branch adds on top of MERGE_HEAD — not what both sides added since they
 * parted, which would charge a branch with the base's own edits. A merge of
 * anything else keeps the fork point, and a branch that grew a file itself is
 * judged on it either way.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { censusLine, codeLines, gitTree, runFiles } from "./helpers.mjs";

const git = (root, args) => {
  const done = spawnSync("git", args, { cwd: root, encoding: "utf8" });
  assert.equal(done.status, 0, `git ${args.join(" ")} failed in the fixture: ${done.stderr}`);
  return done.stdout.trim();
};

const commitAll = (root, message) => {
  git(root, ["add", "-A"]);
  git(root, ["-c", "user.email=g@t", "-c", "user.name=g", "commit", "-qm", message]);
};

const onto = (root, branch) => git(root, ["checkout", "-q", branch]);

const carried = (keep, add) => `${codeLines(keep)}${Array.from({ length: add }, (_, i) => `export const w${i} = ${i};`).join("\n")}\n`;

const forked = () => {
  const root = gitTree({ "grow.mjs": codeLines(250), "second.mjs": codeLines(250), "plain.mjs": codeLines(10) });
  git(root, ["branch", "-M", "main"]);
  const fork = git(root, ["rev-parse", "HEAD"]);
  git(root, ["checkout", "-q", "-b", "feature"]);
  writeFileSync(join(root, "note.mjs"), codeLines(11));
  commitAll(root, "the branch starts its own work");
  return { root, fork };
};

const settled = (root, ...incoming) => {
  git(root, ["-c", "user.email=g@t", "-c", "user.name=g", "merge", "--no-commit", "-q", ...incoming]);
  return runFiles([root, "--files", "--fail", "--base", "main"]);
};

test("a merge of the base branch into a branch is judged against the history it brings in, not the fork point", () => {
  const { root, fork } = forked();
  try {
    onto(root, "main");
    writeFileSync(join(root, "grow.mjs"), carried(179, 120));
    commitAll(root, "the base branch carries a file past the ceiling from the fork point");
    onto(root, "feature");
    const merged = settled(root, "main");
    assert.equal(merged.status, 0, `stdout: ${merged.stdout}\nstderr: ${merged.stderr}`);
    assert.equal(censusLine(merged.stdout), "files=4 over=0 crossed=0", "the file the base branch grew is the base branch's: the merge already carries it, so the branch is not the change that grew it");
    const atFork = runFiles([root, "--files", "--fail", "--base", fork]);
    assert.equal(atFork.status, 1, `stdout: ${atFork.stdout}\nstderr: ${atFork.stderr}`);
    assert.match(atFork.stdout, /grow\.mjs lines=299 ceiling=300 reach=370 soft=200/, "the same tree read from the fork point does charge the branch — the fix moves the base, it does not drop the rule");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a branch that grew the file itself is still judged through the merge", () => {
  const { root } = forked();
  try {
    onto(root, "main");
    writeFileSync(join(root, "plain.mjs"), codeLines(12));
    commitAll(root, "the base branch's own work");
    onto(root, "feature");
    writeFileSync(join(root, "grow.mjs"), carried(179, 120));
    commitAll(root, "the branch carries a file past the ceiling");
    const merged = settled(root, "main");
    assert.equal(merged.status, 1, `stdout: ${merged.stdout}\nstderr: ${merged.stderr}`);
    assert.match(merged.stdout, /grow\.mjs lines=299 ceiling=300 reach=370 soft=200/, "the branch's own reach is measured against what the merge brought in, which is the tree it had to work on");
    assert.equal(censusLine(merged.stdout), "files=4 over=0 crossed=1", "a merge-aware base narrows the change; it does not excuse the branch's own crossing");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a merge of an older commit of the base branch reads that commit rather than the fork point", () => {
  const { root, fork } = forked();
  try {
    onto(root, "main");
    writeFileSync(join(root, "grow.mjs"), carried(179, 120));
    commitAll(root, "the base branch carries the file");
    const older = git(root, ["rev-parse", "HEAD"]);
    writeFileSync(join(root, "plain.mjs"), codeLines(12));
    commitAll(root, "the base branch moves on");
    onto(root, "feature");
    const merged = settled(root, older);
    assert.equal(merged.status, 0, `stdout: ${merged.stdout}\nstderr: ${merged.stderr}`);
    assert.equal(censusLine(merged.stdout), "files=4 over=0 crossed=0", "the merge brings in the older commit and nothing after it, so that commit is the tree the branch worked on");
    assert.equal(runFiles([root, "--files", "--fail", "--base", fork]).status, 1, "read from the fork point the same tree is refused");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("merging a branch that is not on the base branch's line leaves the fork point as the base", () => {
  const { root } = forked();
  try {
    git(root, ["checkout", "-q", "-b", "other"]);
    writeFileSync(join(root, "grow.mjs"), carried(179, 120));
    commitAll(root, "an unrelated branch carries the file");
    onto(root, "feature");
    const merged = settled(root, "other");
    assert.equal(merged.status, 1, `stdout: ${merged.stdout}\nstderr: ${merged.stderr}`);
    assert.equal(censusLine(merged.stdout), "files=4 over=0 crossed=1", "the unrelated branch's history is not the base branch's, so the fork point stays the base and its growth is the change being read");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("an octopus merge names no single incoming history and leaves the fork point as the base", () => {
  const { root } = forked();
  try {
    git(root, ["checkout", "-q", "-b", "one"]);
    writeFileSync(join(root, "grow.mjs"), carried(179, 120));
    commitAll(root, "one carries a file past the ceiling");
    git(root, ["checkout", "-q", "-b", "two", "feature"]);
    writeFileSync(join(root, "second.mjs"), carried(179, 120));
    commitAll(root, "two carries a file past the ceiling");
    onto(root, "feature");
    const merged = settled(root, "one", "two");
    assert.equal(merged.status, 1, `stdout: ${merged.stdout}\nstderr: ${merged.stderr}`);
    assert.equal(censusLine(merged.stdout), "files=4 over=0 crossed=2", "picking either parent would clear the other's crossing, so a merge with two incoming heads reads the fork point and both are judged");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});