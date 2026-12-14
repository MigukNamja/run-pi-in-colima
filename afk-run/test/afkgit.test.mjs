import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gitOut, gitStatus, orderedIssueNumbers, revListWithSubjects, stagingAhead } from "../src/afkgit.mjs";

function subjectRepo(subjects) {
  const dir = mkdtempSync(join(tmpdir(), "afkgit-"));
  const git = (argv) => execFileSync("git", argv, { cwd: dir, encoding: "utf8" }).trim();
  git(["init", "--quiet", "--initial-branch=main"]);
  git(["config", "user.email", "afk@example.invalid"]);
  git(["config", "user.name", "afk"]);
  git(["config", "commit.gpgsign", "false"]);
  let seq = 0;
  const commit = (subject) => {
    seq += 1;
    writeFileSync(join(dir, "seed.txt"), `${subject} ${seq}\n`);
    git(["add", "seed.txt"]);
    git(["commit", "--quiet", "-m", subject]);
  };
  commit("seed");
  for (const subject of subjects) commit(subject);
  return { dir, git, commit };
}

test("#1645 revListWithSubjects reads a 40-hex log line into its sha, its seven-character short and its subject", () => {
  const { dir, git } = subjectRepo(["#1645: clear the allocation-in-loop finding", "no ticket here"]);
  try {
    const head = git(["rev-parse", "HEAD"]);
    const commits = revListWithSubjects(dir, "HEAD~2", "HEAD");
    assert.equal(commits.length, 2);
    assert.deepEqual(commits.map((c) => c.subject), ["#1645: clear the allocation-in-loop finding", "no ticket here"]);
    assert.equal(commits[1].sha, head);
    assert.equal(commits[1].short, head.slice(0, 7));
    assert.ok(commits.every((c) => /^[0-9a-f]{40}$/.test(c.sha) && c.short === c.sha.slice(0, 7)));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("#1645 revListWithSubjects answers an empty range and a range git cannot read the same empty list", () => {
  const { dir } = subjectRepo([]);
  try {
    assert.deepEqual(revListWithSubjects(dir, "HEAD", "HEAD"), []);
    assert.deepEqual(revListWithSubjects(dir, "no-such-rev", "HEAD"), []);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("#1645 orderedIssueNumbers keeps first-seen order, drops the unticketed and keeps #0", () => {
  assert.deepEqual(
    orderedIssueNumbers([
      { sha: "a".repeat(40), short: "aaaaaaa", subject: "#12: first" },
      { sha: "b".repeat(40), short: "bbbbbbb", subject: "no ticket" },
      { sha: "c".repeat(40), short: "ccccccc", subject: "#7: second" },
      { sha: "d".repeat(40), short: "ddddddd", subject: "#12: a re-run" },
      { sha: "e".repeat(40), short: "eeeeeee", subject: "#0: the zero ticket" },
    ]),
    [12, 7, 0],
  );
  assert.deepEqual(orderedIssueNumbers([]), []);
});

test("#1645 gitOut and gitStatus answer null and the git exit status when git refuses", () => {
  const { dir } = subjectRepo([]);
  try {
    assert.equal(gitOut(["rev-parse", "--verify", "--quiet", "no-such-ref"], dir), null);
    assert.equal(gitStatus(["merge-base", "--is-ancestor", "HEAD", "HEAD"], dir), 0);
    assert.equal(gitStatus(["merge-base", "--is-ancestor", "HEAD", "no-such-ref"], dir), 128);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("#1645 stagingAhead reports a missing afk/staging as absent, and counts it once it exists", () => {
  const { dir, git, commit } = subjectRepo(["#1: on main"]);
  try {
    assert.deepEqual(stagingAhead(dir), { exists: false, tip: null, count: 0 });
    const mainTip = git(["rev-parse", "HEAD"]);
    git(["checkout", "--quiet", "-b", "afk/staging"]);
    commit("#2: on staging");
    const stagingTip = git(["rev-parse", "HEAD"]);
    git(["checkout", "--quiet", "main"]);
    const ahead = stagingAhead(dir);
    assert.equal(ahead.exists, true);
    assert.equal(ahead.tip, stagingTip);
    assert.equal(ahead.count, 1);
    assert.equal(git(["rev-parse", "HEAD"]), mainTip);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("#1645 the git helpers refuse an argv that is not a list of strings", () => {
  assert.throws(() => gitOut("log --oneline", process.cwd()), /array of strings/);
  assert.throws(() => gitStatus(["log", null], process.cwd()), /array of strings/);
});
