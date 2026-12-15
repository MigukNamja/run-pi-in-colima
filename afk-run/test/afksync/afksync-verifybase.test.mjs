import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { suiteEnv } from "../../src/afksync/afksync-bounded.mjs";
import { hostMergeBase } from "../../src/afksync/afksync-wholetree.mjs";

const git = (cwd, argv) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...argv], { cwd, encoding: "utf8" }).trim();

test("#899 the whole-tree suite env pins VERIFY_BASE so range steps never fall back to a stale origin/main", () => {
  assert.equal(suiteEnv({ verifyLog: null, verifyBase: "abc123" }).VERIFY_BASE, "abc123");
  const env = suiteEnv({ verifyLog: null });
  assert.equal(env.VERIFY_BASE, process.env.VERIFY_BASE);
});

test("#899 hostMergeBase is the host branch tip a staging tree forks from, not the remote's", () => {
  const dir = mkdtempSync(join(tmpdir(), "vb-"));
  git(dir, ["init", "-q", "-b", "main"]);
  git(dir, ["commit", "-q", "--allow-empty", "-m", "remote tip"]);
  git(dir, ["commit", "-q", "--allow-empty", "-m", "unpushed landed"]);
  const tip = git(dir, ["rev-parse", "HEAD"]);
  git(dir, ["checkout", "-q", "-b", "afk/staging"]);
  git(dir, ["commit", "-q", "--allow-empty", "-m", "staged"]);
  assert.equal(hostMergeBase({ wt: dir, hostBranch: "main" }), tip);
  assert.equal(hostMergeBase({ wt: dir, hostBranch: "nope" }), null);
});
