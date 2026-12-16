import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { repo, seeder, shim, runShip, git, realGit, remoteSha, klass, forked, baseTip, midRebase, pushes } from "./afkshipfixture.mjs";

const commit = (cwd, file, text, subject) => {
  writeFileSync(join(cwd, file), text);
  git(cwd, ["add", file]);
  git(cwd, ["commit", "-m", subject]);
};

const moveBase = ({ root, origin }, file, text, subject) => {
  const other = seeder(root, origin, "seeder");
  git(other, ["checkout", "-b", "cez/other"]);
  commit(other, file, text, subject);
  git(other, ["push", "origin", "HEAD:vito"]);
  return other;
};

const forkSha = (work) => readFileSync(join(work, "tmp", "fork.sha"), "utf8").trim();

test("a base branch that moved is rebased onto before the push, and the fork point follows it", () => {
  const { work, origin, root } = repo();
  writeFileSync(join(work, "tmp", "fork.sha"), forked(work));
  moveBase({ root, origin }, "z", "z", "base moves");
  const r = runShip(work);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /rebased onto the tip of origin\/vito/);
  assert.equal(remoteSha(origin), git(work, ["rev-parse", "HEAD"]));
  assert.equal(forkSha(work), baseTip(work));
  assert.ok(existsSync(join(work, "tmp", "pr.created")));
});

test("a base branch that moved onto conflicting work exits 7 naming the file, pushing nothing and leaving no rebase in the tree", () => {
  const { work, root, origin } = repo();
  moveBase({ root, origin }, "b", "theirs", "#8: same file");
  const r = runShip(work);
  assert.equal(r.status, 7, r.stdout + r.stderr);
  assert.match(readFileSync(join(work, "tmp", "rebase.conflict"), "utf8"), /^b$/m);
  assert.equal(midRebase(work), false);
  assert.equal(existsSync(join(work, "tmp", "pr.created")), false);
  assert.equal(existsSync(join(work, "tmp", "pushes")), false);
});

test("a rebase an earlier session left in the tree is aborted by publish, reported as a conflict and left on the branch", () => {
  const { work, root, origin } = repo();
  moveBase({ root, origin }, "b", "theirs", "#8: same file");
  assert.equal(runShip(work, "sync-base", { SHIP_SYNC_KEEP: "1" }).status, 7);
  assert.equal(midRebase(work), true);
  const r = runShip(work);
  assert.equal(r.status, 7, r.stdout + r.stderr);
  assert.equal(midRebase(work), false);
  assert.equal(git(work, ["rev-parse", "--abbrev-ref", "HEAD"]), "cez/run");
});

test("a repair session that resolves the named files finishes the rebase and moves the fork point", () => {
  const { work, root, origin } = repo();
  moveBase({ root, origin }, "b", "theirs", "#8: same file");
  assert.equal(runShip(work, "sync-base", { SHIP_SYNC_KEEP: "1" }).status, 7);
  commit(work, "b", "resolved", "#7: change");
  const r = runShip(work, "sync-base");
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /rebased onto the tip of origin\/vito/);
  assert.equal(midRebase(work), false);
  assert.equal(git(work, ["rev-parse", "--abbrev-ref", "HEAD"]), "cez/run");
  assert.equal(forkSha(work), baseTip(work));
});

test("a base branch that already carries the change publishes nothing and says the ticket is done", () => {
  const { work, root, origin } = repo();
  moveBase({ root, origin }, "b", "2", "#7: change");
  const r = runShip(work);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /already carries this change after the rebase/);
  assert.match(r.stdout, /#7 is already done: merged into origin\/vito/);
  assert.equal(existsSync(join(work, "tmp", "pr.created")), false);
});

test("a PR GitHub reads as conflicting is rebased, pushed again and re-read before the run ends", () => {
  const { work, origin, root } = repo();
  const other = moveBase({ root, origin }, "z", "z", "base moves");
  shim(work, "true");
  writeFileSync(join(work, "bin", "gh"), `#!/bin/sh
case "$1 $2" in
"pr list") [ -f "${work}/tmp/pr.created" ] && echo 7 ;;
"pr create") ${realGit} -C ${other} push origin HEAD:vito >/dev/null 2>&1; echo CONFLICTING > "${work}/tmp/pr.mergeable"; echo created > "${work}/tmp/pr.created" ;;
"pr view") n=$(cat "${work}/tmp/mergeable.tries" 2>/dev/null || echo 0); echo $((n + 1)) > "${work}/tmp/mergeable.tries"; if [ "$n" -ge 1 ]; then echo MERGEABLE; else cat "${work}/tmp/pr.mergeable"; fi ;;
esac
exit 0
`, { mode: 0o755 });
  const r = runShip(work);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /PR #7 conflicts with vito; rebasing/);
  assert.equal(pushes(work), 2);
  assert.equal(remoteSha(origin), git(work, ["rev-parse", "HEAD"]));
  assert.equal(forkSha(work), baseTip(work));
});

test("a PR still conflicting after the rebase exits 7 instead of leaving a PR that cannot merge", () => {
  const { work } = repo();
  writeFileSync(join(work, "bin", "gh"), `#!/bin/sh
case "$1 $2" in
"pr list") [ -f "${work}/tmp/pr.created" ] && echo 7 ;;
"pr create") echo created > "${work}/tmp/pr.created" ;;
"pr view") echo CONFLICTING ;;
esac
exit 0
`, { mode: 0o755 });
  const r = runShip(work);
  assert.equal(r.status, 7, r.stdout + r.stderr);
  assert.match(r.stdout, /still conflicts with vito after a rebase/);
  assert.equal(existsSync(join(work, "tmp", "rebase.conflict")), false);
});

test("the fork point is re-read after a rebase, so the commit gate still counts one commit", () => {
  const { work, root, origin } = repo();
  writeFileSync(join(work, "tmp", "fork.sha"), forked(work));
  moveBase({ root, origin }, "z", "z", "base moves");
  assert.equal(runShip(work, "sync-base").status, 0);
  const r = runShip(work, "forkpoint");
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.equal(r.stdout.trim(), baseTip(work));
  assert.equal(git(work, ["rev-list", "--count", `${baseTip(work)}..HEAD`]), "1");
});

test("fetching the base leaves the work branch's own lease intact", () => {
  const { work, origin, root } = repo();
  const other = moveBase({ root, origin }, "z", "z", "base moves");
  git(other, ["checkout", "-b", "cez/run"]);
  commit(other, "x", "x", "foreign");
  git(other, ["push", "origin", "cez/run"]);
  const foreign = remoteSha(origin);
  const r = runShip(work);
  assert.equal(r.status, 4, r.stdout);
  assert.equal(klass(work), "lease");
  assert.equal(remoteSha(origin), foreign);
});