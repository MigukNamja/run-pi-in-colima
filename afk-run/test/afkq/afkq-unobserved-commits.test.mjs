import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { newReviewLedger, reviewVerdict } from "../../src/afkq/afkq-review.mjs";
import { UNOBSERVED, stagingCommitsAfterSession } from "../../src/afkq/afkq-sweep.mjs";
import { guardCommits } from "../../src/afkq/afkq-guards.mjs";

test("an unobserved owed-commit count is never not-needed", () => {
  const ledger = newReviewLedger();
  ledger.rawSeen = 1;
  const v = reviewVerdict({ ledger, mode: "ticket", owedCommits: null, ownCommits: null });
  assert.notEqual(v.verdict, "not-needed");
  assert.doesNotMatch(v.reason, /null/);
});

test("a failed rev-list is unobserved, not committed nothing", async () => {
  const root = mkdtempSync(join(tmpdir(), "unobs-"));
  const g = (argv) => execFileSync("git", ["-C", root, ...argv], { stdio: "pipe" });
  g(["init", "-q", "-b", "main"]);
  g(["-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "--allow-empty", "-m", "x"]);
  const missing = "1".repeat(40);
  mkdirSync(join(root, ".git/refs/heads/afk"), { recursive: true });
  writeFileSync(join(root, ".git/refs/heads/afk/staging"), `${missing}\n`);
  assert.equal(stagingCommitsAfterSession(root), UNOBSERVED);
  const errOut = { write() {} };
  const out = await guardCommits({ runResult: {}, mode: "ticket", ticket: 1, review: null, agent: null, root, state: {}, summary: {}, errOut, blocked: null });
  assert.equal(out.next, "failed");
  assert.equal(out.stopReason, "unobserved commits");
});
