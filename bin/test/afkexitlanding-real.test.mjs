import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { exitLanding, humanOnlyConflict } from "../../afk-run/src/afkq/afkq-exitlanding.mjs";
import { STAGING_BRANCH } from "../../afk-run/src/afksync.mjs";
import { nonRepoDir } from "../../harness/lib/nonrepodir.mjs";

const sink = () => ({ text: "", write(s) { this.text += s; } });

function repoWithConflict({ declared }) {
  const dir = mkdtempSync(join(tmpdir(), "exitlanding-"));
  const git = (argv) => execFileSync("git", argv, { cwd: dir, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
  git(["init", "-q", "-b", "main"]);
  git(["config", "user.email", "t@example.com"]);
  git(["config", "user.name", "t"]);
  git(["config", "commit.gpgsign", "false"]);
  mkdirSync(join(dir, ".github/scripts"), { recursive: true });
  if (declared !== null) writeFileSync(join(dir, ".github/scripts/human-only-paths.json"), declared);
  writeFileSync(join(dir, "f.txt"), "base\n");
  git(["add", "-A"]);
  git(["commit", "-q", "-m", "base"]);
  git(["checkout", "-q", "-b", STAGING_BRANCH]);
  writeFileSync(join(dir, "f.txt"), "staging\n");
  git(["commit", "-q", "-am", "staging"]);
  git(["checkout", "-q", "main"]);
  writeFileSync(join(dir, "f.txt"), "main\n");
  git(["commit", "-q", "-am", "main"]);
  return { dir, git };
}

test("a conflict on a declared human-only path is named", () => {
  const { dir } = repoWithConflict({ declared: JSON.stringify({ paths: [{ path: "f.txt" }] }) });
  assert.match(humanOnlyConflict(dir), /human-only paths \(f\.txt\)/);
});

test("a conflict outside the declared set is not human-only", () => {
  const { dir } = repoWithConflict({ declared: JSON.stringify({ paths: [{ path: "other/" }] }) });
  assert.equal(humanOnlyConflict(dir), null);
});

test("an unreadable declared set fails closed", () => {
  const { dir } = repoWithConflict({ declared: null });
  assert.match(humanOnlyConflict(dir), /unreadable \(fail closed\)/);
});

test("conflicted paths that cannot be computed fail closed", () => {
  const { dir, git } = repoWithConflict({ declared: JSON.stringify({ paths: [] }) });
  git(["branch", "-D", STAGING_BRANCH]);
  assert.match(humanOnlyConflict(dir), /cannot be computed \(fail closed\)/);
});

test("the default tip reader names the host HEAD", async () => {
  const { dir, git } = repoWithConflict({ declared: "{}" });
  const tip = git(["rev-parse", "HEAD"]).trim();
  const state = {};
  await exitLanding({ syncArgs: { repoRoot: dir }, state, errOut: sink(), land: async () => ({ outcome: "refused", kind: "untraceable", detail: "x" }) });
  assert.match(state.lastRefusal.detail, new RegExp(tip));
  const bare = nonRepoDir("exitlanding-bare-");
  await exitLanding({ syncArgs: { repoRoot: bare }, state, errOut: sink(), land: async () => ({ outcome: "refused", kind: "untraceable" }) });
  assert.match(state.lastRefusal.detail, /unknown/);
});
