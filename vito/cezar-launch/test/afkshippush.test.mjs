import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, mkdtempSync, mkdirSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { spawn, spawnSync } from "node:child_process";

const yaml = readFileSync("vito/cezar/afk-ticket.yaml", "utf8");
const ship = resolve("vito/cezar/lib/ship.sh");
const edges = [...yaml.matchAll(/^\s*- \{ from: (\S+), to: (\S+) \}/gm)].map((m) => `${m[1]}>${m[2]}`);
const realGit = spawnSync("sh", ["-c", "command -v git"], { encoding: "utf8" }).stdout.trim();

function git(cwd, ...a) {
  const r = spawnSync(realGit, a, { cwd, encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
  return r.stdout.trim();
}

function repo() {
  const root = mkdtempSync(join(tmpdir(), "shippush-"));
  const origin = join(root, "origin.git");
  const work = join(root, "work");
  git(root, "init", "--bare", "-b", "vito", origin);
  git(root, "clone", origin, work);
  for (const [k, v] of [["user.name", "t"], ["user.email", "t@example.invalid"]]) git(work, "config", k, v);
  writeFileSync(join(work, "a"), "1");
  git(work, "add", "a");
  git(work, "commit", "-m", "init");
  git(work, "push", "origin", "HEAD:vito");
  git(work, "checkout", "-b", "cez/run");
  writeFileSync(join(work, "b"), "2");
  git(work, "add", "b");
  git(work, "commit", "-m", "#7: change");
  mkdirSync(join(work, "bin"));
  mkdirSync(join(work, "tmp"));
  writeFileSync(join(work, "bin", "gh"), `#!/bin/sh\n[ "$2" = create ] && echo created > "${work}/tmp/pr.created"\n[ "$2" = list ] && [ -f "${work}/tmp/pr.created" ] && echo 7\nexit 0\n`, { mode: 0o755 });
  return { root, origin, work };
}

function shim(work, body) {
  writeFileSync(join(work, "bin", "git"), `#!/bin/sh\nn=$(cat "${work}/tmp/pushes" 2>/dev/null || echo 0)\nif [ "$1" = push ]; then echo $((n + 1)) > "${work}/tmp/pushes"; ${body}; fi\nexec ${realGit} "$@"\n`, { mode: 0o755 });
}

function run(work, cmd = "publish") {
  const env = { ...process.env, CEZ_BASE: "vito", CEZ_GITHUB_NUMBER: "7", SHIP_PUSH_BACKOFF: "0", PATH: `${join(work, "bin")}:${process.env.PATH}` };
  return spawnSync("bash", [ship, cmd], { cwd: work, encoding: "utf8", env });
}

const pushes = (work) => Number(readFileSync(join(work, "tmp", "pushes"), "utf8"));
const klass = (work) => readFileSync(join(work, "tmp", "push.class"), "utf8").trim();
const remoteSha = (origin) => spawnSync(realGit, ["rev-parse", "refs/heads/cez/run"], { cwd: origin, encoding: "utf8" }).stdout.trim();

test("a push refusal routes through a check into the repair budget, other failures end unpublished", () => {
  for (const e of ["publish.fail>pushrepair", "pushrepair.pass>repairs", "pushrepair.fail>unpublished", "publish.pass>landed"]) assert.ok(edges.includes(e), `missing edge ${e}`);
  assert.ok(!edges.includes("publish.fail>unpublished"));
});

test("a clean push publishes the branch and opens the PR", () => {
  const { work, origin } = repo();
  const r = run(work);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.equal(remoteSha(origin), git(work, "rev-parse", "HEAD"));
  assert.ok(existsSync(join(work, "tmp", "pr.created")));
});

test("a pre-push hook refusal exits 3, saves the hook output, is repairable and opens no PR", () => {
  const { work } = repo();
  writeFileSync(join(work, ".git", "hooks", "pre-push"), "#!/bin/sh\necho 'pre-push: push blocked - suite refused these commits.' >&2\nexit 1\n", { mode: 0o755 });
  const r = run(work);
  assert.equal(r.status, 3, r.stdout);
  assert.match(r.stdout, /suite refused these commits/);
  assert.equal(klass(work), "hook");
  assert.equal(run(work, "push-repairable").status, 0);
  assert.ok(!existsSync(join(work, "tmp", "pr.created")));
});

test("a branch another writer moved exits 4, is not repairable and is never overwritten", () => {
  const { work, origin, root } = repo();
  const other = join(root, "other");
  git(root, "clone", origin, other);
  for (const [k, v] of [["user.name", "o"], ["user.email", "o@example.invalid"]]) git(other, "config", k, v);
  git(other, "checkout", "-b", "cez/run");
  writeFileSync(join(other, "x"), "x");
  git(other, "add", "x");
  git(other, "commit", "-m", "foreign");
  git(other, "push", "origin", "cez/run");
  const foreign = remoteSha(origin);
  const r = run(work);
  assert.equal(r.status, 4, r.stdout);
  assert.equal(klass(work), "lease");
  assert.equal(remoteSha(origin), foreign);
  assert.equal(run(work, "push-repairable").status, 1);
});

test("a remote refusal exits 5 without a retry and is not repairable", () => {
  const { work } = repo();
  shim(work, "echo \"remote: Permission to o/r.git denied to x.\" >&2; exit 1");
  const r = run(work);
  assert.equal(r.status, 5, r.stdout);
  assert.equal(pushes(work), 1);
  assert.equal(run(work, "push-repairable").status, 1);
});

test("a transient transport failure is retried and then publishes", () => {
  const { work, origin } = repo();
  shim(work, `if [ $n -lt 2 ]; then echo "fatal: unable to access 'x': Could not resolve host: h" >&2; exit 1; fi`);
  const r = run(work);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.equal(pushes(work), 3);
  assert.equal(remoteSha(origin), git(work, "rev-parse", "HEAD"));
});

test("a persistent transport failure stops after three attempts with exit 1", () => {
  const { work } = repo();
  shim(work, "echo \"fatal: unable to access 'x': Connection timed out\" >&2; exit 1");
  const r = run(work);
  assert.equal(r.status, 1, r.stdout);
  assert.equal(pushes(work), 3);
  assert.equal(klass(work), "transport");
});

test("a push that landed while the client saw an error counts as success without a retry", () => {
  const { work, origin } = repo();
  shim(work, `${realGit} "$@" >/dev/null 2>&1; echo "fatal: unable to access 'x': Connection reset by peer" >&2; exit 1`);
  const r = run(work);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.equal(pushes(work), 1);
  assert.equal(remoteSha(origin), git(work, "rev-parse", "HEAD"));
  assert.ok(existsSync(join(work, "tmp", "pr.created")));
});

test("an unrecognised push failure exits 1 and is not repairable", () => {
  const { work } = repo();
  shim(work, "echo 'fatal: something odd' >&2; exit 1");
  assert.equal(run(work).status, 1);
  assert.equal(pushes(work), 1);
  assert.equal(run(work, "push-repairable").status, 1);
});

test("the classifier's hook marker is the text the pre-push hook prints", () => {
  assert.ok(readFileSync(".githooks/pre-push", "utf8").includes("pre-push: push blocked"));
});

test("a 404 from the remote exits 5 and a stale class file never survives a skipped push", () => {
  const { work } = repo();
  shim(work, "echo \"fatal: unable to access 'x': The requested URL returned error: 404\" >&2; exit 1");
  assert.equal(run(work).status, 5);
  writeFileSync(join(work, "tmp", "push.class"), "hook");
  git(work, "push", "origin", "HEAD:refs/heads/cez/run");
  git(work, "fetch", "origin");
  assert.equal(run(work).status, 0);
  assert.equal(run(work, "push-repairable").status, 1);
});

test("a push that reports success but never reached the remote cannot end as published", () => {
  const { work } = repo();
  writeFileSync(join(work, "bin", "git"), `#!/bin/sh\nif [ "$1" = push ]; then exit 0; fi\nexec ${realGit} "$@"\n`, { mode: 0o755 });
  const r = run(work);
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.match(r.stdout, /verify failed, origin has no cez\/run/);
});

test("a restarted publish whose earlier push already reached the remote pushes nothing again", () => {
  const { work } = repo();
  git(work, "push", "origin", "HEAD:refs/heads/cez/run");
  shim(work, "exit 1");
  const r = run(work);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.equal(existsSync(join(work, "tmp", "pushes")), false);
});

test("a restarted publish stops the earlier publish and its hook still running in the same worktree", () => {
  const { work } = repo();
  const fake = join(work, "bin", "ship.sh");
  writeFileSync(fake, "#!/bin/sh\nsleep 60 &\nwait\n", { mode: 0o755 });
  const old = spawn("sh", [fake], { cwd: work, stdio: "ignore", detached: true });
  old.unref();
  writeFileSync(join(work, "tmp", "publish.pid"), String(old.pid));
  const r = run(work);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, new RegExp(`earlier run \\(pid ${old.pid}\\)`));
  const state = spawnSync("sh", ["-c", `sed -n "s/^State:\\s*\\(.\\).*/\\1/p" /proc/${old.pid}/status`], { encoding: "utf8" }).stdout.trim();
  assert.ok(state === "" || state === "Z", `earlier publish state ${state}`);
});
