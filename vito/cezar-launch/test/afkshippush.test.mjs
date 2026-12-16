import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { spawn, spawnSync } from "node:child_process";
import { repo, shim, runShip, refuse, verdict, pushes, klass, remoteSha, realGit, git } from "./afkshipfixture.mjs";

const yaml = readFileSync("vito/cezar/afk-ticket.yaml", "utf8");
const edges = [...yaml.matchAll(/^\s*- \{ from: (\S+), to: (\S+) \}/gm)].map((m) => `${m[1]}>${m[2]}`);

test("a push refusal routes into the repair budget or a human ask, a missing base ends in environment, other failures end unpublished", () => {
  for (const e of ["publish.fail>rebaseconflict", "rebaseconflict.pass>repairs", "rebaseconflict.fail>baserefusal", "baserefusal.pass>environment", "baserefusal.fail>pushenv", "pushenv.fail>pushrepair", "pushenv.pass>pushask", "pushask.approve>pushretry", "pushretry.repeat>publish", "pushretry.exhausted>pushblocked", "pushask.reject>pushblocked", "pushrepair.pass>repairs", "pushrepair.fail>unpublished", "publish.pass>landed"]) assert.ok(edges.includes(e), `missing edge ${e}`);
  assert.ok(!edges.includes("publish.fail>unpublished"));
  assert.ok(!edges.includes("publish.fail>pushrepair"));
});

test("a publish whose base is not on origin exits 6 with a named reason, leaves no push classification and never creates a PR", () => {
  const { work, origin } = repo();
  git(work, ["branch", "cez/local"]);
  const r = runShip(work, "publish", { CEZ_BASE: "cez/local" });
  assert.equal(r.status, 6, r.stdout + r.stderr);
  assert.match(r.stdout, /the base branch cez\/local is not on origin.*push the base branch \(git push -u origin cez\/local\) or fork this run from main/);
  assert.ok(!existsSync(join(work, "tmp", "pr.created")), "gh pr create must not be reached");
  assert.ok(!existsSync(join(work, "tmp", "push.class")), "the refusal is no push classification, so no repair budget sees it");
  assert.equal(remoteSha(origin), git(work, ["rev-parse", "HEAD"]), "the work itself is still pushed");
});

test("a clean push publishes the branch and opens the PR", () => {
  const { work, origin } = repo();
  const r = runShip(work);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.equal(remoteSha(origin), git(work, ["rev-parse", "HEAD"]));
  assert.ok(existsSync(join(work, "tmp", "pr.created")));
});

test("a pre-push hook refusal exits 3, saves the hook output, is repairable and opens no PR", () => {
  const { work } = repo();
  writeFileSync(join(work, ".git", "hooks", "pre-push"), "#!/bin/sh\necho 'pre-push: push blocked - suite refused these commits.' >&2\nexit 1\n", { mode: 0o755 });
  const r = runShip(work);
  assert.equal(r.status, 3, r.stdout);
  assert.match(r.stdout, /suite refused these commits/);
  assert.equal(klass(work), "hook");
  assert.equal(runShip(work, "push-repairable").status, 0);
  assert.ok(!existsSync(join(work, "tmp", "pr.created")));
});

test("a branch another writer moved exits 4, is not repairable and is never overwritten", () => {
  const { work, origin, root } = repo();
  const other = join(root, "other");
  git(root, ["clone", origin, other]);
  for (const [k, v] of [["user.name", "o"], ["user.email", "o@example.invalid"]]) git(other, ["config", k, v]);
  git(other, ["checkout", "-b", "cez/run"]);
  writeFileSync(join(other, "x"), "x");
  git(other, ["add", "x"]);
  git(other, ["commit", "-m", "foreign"]);
  git(other, ["push", "origin", "cez/run"]);
  const foreign = remoteSha(origin);
  const r = runShip(work);
  assert.equal(r.status, 4, r.stdout);
  assert.equal(klass(work), "lease");
  assert.equal(remoteSha(origin), foreign);
  assert.equal(runShip(work, "push-repairable").status, 1);
});

test("a remote refusal exits 5 without a retry and is not repairable", () => {
  const { work } = repo();
  shim(work, "echo \"remote: Permission to o/r.git denied to x.\" >&2; exit 1");
  const r = runShip(work);
  assert.equal(r.status, 5, r.stdout);
  assert.equal(pushes(work), 1);
  assert.equal(runShip(work, "push-repairable").status, 1);
});

test("a transient transport failure is retried and then publishes", () => {
  const { work, origin } = repo();
  shim(work, `if [ $n -lt 2 ]; then echo "fatal: unable to access 'x': Could not resolve host: h" >&2; exit 1; fi`);
  const r = runShip(work);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.equal(pushes(work), 3);
  assert.equal(remoteSha(origin), git(work, ["rev-parse", "HEAD"]));
});

test("a persistent transport failure stops after three attempts with exit 1", () => {
  const { work } = repo();
  shim(work, "echo \"fatal: unable to access 'x': Connection timed out\" >&2; exit 1");
  const r = runShip(work);
  assert.equal(r.status, 1, r.stdout);
  assert.equal(pushes(work), 3);
  assert.equal(klass(work), "transport");
});

test("a push that landed while the client saw an error counts as success without a retry", () => {
  const { work, origin } = repo();
  shim(work, `${realGit} "$@" >/dev/null 2>&1; echo "fatal: unable to access 'x': Connection reset by peer" >&2; exit 1`);
  const r = runShip(work);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.equal(pushes(work), 1);
  assert.equal(remoteSha(origin), git(work, ["rev-parse", "HEAD"]));
  assert.ok(existsSync(join(work, "tmp", "pr.created")));
});

test("an unrecognised push failure exits 1 and is not repairable", () => {
  const { work } = repo();
  shim(work, "echo 'fatal: something odd' >&2; exit 1");
  assert.equal(runShip(work).status, 1);
  assert.equal(pushes(work), 1);
  assert.equal(runShip(work, "push-repairable").status, 1);
});

test("the classifier's hook marker is the text the pre-push hook prints", () => {
  assert.ok(readFileSync(".githooks/pre-push", "utf8").includes("pre-push: push blocked"));
});

test("a 404 from the remote exits 5 and a stale class file never survives a skipped push", () => {
  const { work } = repo();
  shim(work, "echo \"fatal: unable to access 'x': The requested URL returned error: 404\" >&2; exit 1");
  assert.equal(runShip(work).status, 5);
  writeFileSync(join(work, "tmp", "push.class"), "hook");
  git(work, ["push", "origin", "HEAD:refs/heads/cez/run"]);
  git(work, ["fetch", "origin"]);
  assert.equal(runShip(work).status, 0);
  assert.equal(runShip(work, "push-repairable").status, 1);
});

test("a push that reports success but never reached the remote cannot end as published", () => {
  const { work } = repo();
  writeFileSync(join(work, "bin", "git"), `#!/bin/sh\nif [ "$1" = push ]; then exit 0; fi\nexec ${realGit} "$@"\n`, { mode: 0o755 });
  const r = runShip(work);
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.match(r.stdout, /verify failed, origin has no cez\/run/);
});

test("a restarted publish whose earlier push already reached the remote pushes nothing again", () => {
  const { work } = repo();
  git(work, ["push", "origin", "HEAD:refs/heads/cez/run"]);
  shim(work, "exit 1");
  const r = runShip(work);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.equal(existsSync(join(work, "tmp", "pushes")), false);
});

test("a restarted publish stops the earlier publish and its hook still running in the same worktree", () => {
  const { work } = repo();
  const fake = join(work, "bin", "ship.sh");
  writeFileSync(fake, "#!/bin/sh\nsleep 60 &\nwait\n", { mode: 0o755 });
  const old = spawn("sh", [fake], { cwd: work, stdio: "ignore" });
  writeFileSync(join(work, "tmp", "publish.pid"), String(old.pid));
  const r = runShip(work);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, new RegExp(`earlier run \\(pid ${old.pid}\\)`));
  const state = spawnSync("sh", ["-c", `sed -n "s/^State:\\s*\\(.\\).*/\\1/p" /proc/${old.pid}/status`], { encoding: "utf8" }).stdout.trim();
  assert.ok(state === "" || state === "Z", `earlier publish state ${state}`);
  old.kill("SIGKILL");
});
