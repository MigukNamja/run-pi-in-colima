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

function git(cwd, args) {
  const r = spawnSync(realGit, args, { cwd, encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
  return r.stdout.trim();
}

function repo() {
  const root = mkdtempSync(join(tmpdir(), "shippush-"));
  const origin = join(root, "origin.git");
  const work = join(root, "work");
  git(root, ["init", "--bare", "-b", "vito", origin]);
  git(root, ["clone", origin, work]);
  for (const [k, v] of [["user.name", "t"], ["user.email", "t@example.invalid"]]) git(work, ["config", k, v]);
  writeFileSync(join(work, "a"), "1");
  git(work, ["add", "a"]);
  git(work, ["commit", "-m", "init"]);
  git(work, ["push", "origin", "HEAD:vito"]);
  git(work, ["checkout", "-b", "cez/run"]);
  writeFileSync(join(work, "b"), "2");
  git(work, ["add", "b"]);
  git(work, ["commit", "-m", "#7: change"]);
  mkdirSync(join(work, "bin"));
  mkdirSync(join(work, "tmp"));
  writeFileSync(join(work, "bin", "gh"), `#!/bin/sh\n[ "$2" = create ] && echo created > "${work}/tmp/pr.created"\n[ "$2" = list ] && [ -f "${work}/tmp/pr.created" ] && echo 7\nexit 0\n`, { mode: 0o755 });
  return { root, origin, work };
}

function shim(work, body) {
  writeFileSync(join(work, "bin", "git"), `#!/bin/sh\nn=$(cat "${work}/tmp/pushes" 2>/dev/null || echo 0)\nif [ "$1" = push ]; then echo $((n + 1)) > "${work}/tmp/pushes"; ${body}; fi\nexec ${realGit} "$@"\n`, { mode: 0o755 });
}

function run(work, cmd = "publish", over = {}) {
  const env = { ...process.env, CEZ_BASE: "vito", CEZ_GITHUB_NUMBER: "7", SHIP_PUSH_BACKOFF: "0", PATH: `${join(work, "bin")}:${process.env.PATH}`, ...over };
  return spawnSync("bash", [ship, cmd], { cwd: work, encoding: "utf8", env });
}

const refuse = (work, text) => {
  writeFileSync(join(work, "tmp", "refusal.txt"), text);
  writeFileSync(join(work, ".git", "hooks", "pre-push"), `#!/bin/sh\ncat "${join(work, "tmp", "refusal.txt")}" >&2\necho 'pre-push: push blocked - one of: zanity refused these commits.' >&2\nexit 1\n`, { mode: 0o755 });
};

const verdict = (work) => {
  const r = run(work, "push-environment");
  return { status: r.status, line: (r.stdout + r.stderr).trim() };
};

const pushes = (work) => Number(readFileSync(join(work, "tmp", "pushes"), "utf8"));
const klass = (work) => readFileSync(join(work, "tmp", "push.class"), "utf8").trim();
const remoteSha = (origin) => spawnSync(realGit, ["rev-parse", "refs/heads/cez/run"], { cwd: origin, encoding: "utf8" }).stdout.trim();

test("a push refusal routes into the repair budget or a human ask, a missing base ends in environment, other failures end unpublished", () => {
  for (const e of ["publish.fail>baserefusal", "baserefusal.pass>environment", "baserefusal.fail>pushenv", "pushenv.fail>pushrepair", "pushenv.pass>pushask", "pushask.approve>pushretry", "pushretry.repeat>publish", "pushretry.exhausted>pushblocked", "pushask.reject>pushblocked", "pushrepair.pass>repairs", "pushrepair.fail>unpublished", "publish.pass>landed"]) assert.ok(edges.includes(e), `missing edge ${e}`);
  assert.ok(!edges.includes("publish.fail>unpublished"));
  assert.ok(!edges.includes("publish.fail>pushrepair"));
});

test("a publish whose base is not on origin exits 6 with a named reason, leaves no push classification and never creates a PR", () => {
  const { work, origin } = repo();
  git(work, ["branch", "cez/local"]);
  const r = run(work, "publish", { CEZ_BASE: "cez/local" });
  assert.equal(r.status, 6, r.stdout + r.stderr);
  assert.match(r.stdout, /the base branch cez\/local is not on origin.*push the base branch \(git push -u origin cez\/local\) or fork this run from main/);
  assert.ok(!existsSync(join(work, "tmp", "pr.created")), "gh pr create must not be reached");
  assert.ok(!existsSync(join(work, "tmp", "push.class")), "the refusal is no push classification, so no repair budget sees it");
  assert.equal(remoteSha(origin), git(work, ["rev-parse", "HEAD"]), "the work itself is still pushed");
});

test("a clean push publishes the branch and opens the PR", () => {
  const { work, origin } = repo();
  const r = run(work);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.equal(remoteSha(origin), git(work, ["rev-parse", "HEAD"]));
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
  git(root, ["clone", origin, other]);
  for (const [k, v] of [["user.name", "o"], ["user.email", "o@example.invalid"]]) git(other, ["config", k, v]);
  git(other, ["checkout", "-b", "cez/run"]);
  writeFileSync(join(other, "x"), "x");
  git(other, ["add", "x"]);
  git(other, ["commit", "-m", "foreign"]);
  git(other, ["push", "origin", "cez/run"]);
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
  assert.equal(remoteSha(origin), git(work, ["rev-parse", "HEAD"]));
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
  assert.equal(remoteSha(origin), git(work, ["rev-parse", "HEAD"]));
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

test("a refusal naming only tool causes says so with the install line the human needs", () => {
  const { work } = repo();
  refuse(work, "\n== secrets\n   took secrets 0s\n   FAIL secrets — the step cannot run here: install gitleaks: a checksummed release from https://github.com/gitleaks/gitleaks/releases (or brew install gitleaks)\n\n== summary\n   0 passed, 1 failed, 0 skipped\n   failed: secrets\n");
  const r = run(work);
  assert.equal(r.status, 3, r.stdout);
  assert.equal(klass(work), "hook");
  const v = verdict(work);
  assert.equal(v.status, 0, v.line);
  assert.match(v.line, /^environment: .*install gitleaks: a checksummed release/);
});

test("a tool that is not the pin is an environment refusal and names the pin", () => {
  const { work } = repo();
  refuse(work, "\n== zanity\n   zanity version is 0.0.1 but vito/cezar/lib/tools.list pins 0.7.33; a different zanity can turn the whole backlog new\n   ran /usr/local/bin/zanity\n   took zanity 0s\n   FAIL zanity\n\n== summary\n   0 passed, 1 failed, 0 skipped\n   failed: zanity\n");
  assert.equal(run(work).status, 3);
  const v = verdict(work);
  assert.equal(v.status, 0, v.line);
  assert.match(v.line, /^environment: .*but vito\/cezar\/lib\/tools\.list pins /);
});

test("an infra-classed gate verdict is an environment refusal", () => {
  const { work } = repo();
  refuse(work, '\n== zanity\n   gate-verdict: {"gate":"zanity","status":"infra-error","reason":"zanity printed no findings array","failureClass":"infra","items":[]}\n   took 0s\n   FAIL zanity\n\n== summary\n   12 passed, 1 failed, 0 skipped\n   failed: zanity\n');
  assert.equal(run(work).status, 3);
  const v = verdict(work);
  assert.equal(v.status, 0, v.line);
  assert.match(v.line, /zanity printed no findings array/);
});

test("a code refusal beside a tool gap stays a code defect and reaches the repair budget", () => {
  const { work } = repo();
  refuse(work, "\n== secrets\n   took 0s\n   FAIL secrets — the step cannot run here: install gitleaks: brew install gitleaks\n\n== suite\n   FAIL suite\n   FAIL vito/back-end — cmd exited 1 (verdict null)\n\n== summary\n   10 passed, 2 failed, 0 skipped\n   failed: secrets suite\n");
  assert.equal(run(work).status, 3);
  const v = verdict(work);
  assert.equal(v.status, 1, v.line);
  assert.match(v.line, /^not environment: /);
  assert.equal(run(work, "push-repairable").status, 0);
});

test("a gate verdict classing its own failure as code stays a code defect", () => {
  const { work } = repo();
  refuse(work, '\n== zanity\n   gate-verdict: {"gate":"zanity","status":"fail","reason":"3 new finding(s)","failureClass":"code","items":[]}\n   took 1s\n   FAIL zanity\n\n== summary\n   12 passed, 1 failed, 0 skipped\n   failed: zanity\n');
  assert.equal(run(work).status, 3);
  const v = verdict(work);
  assert.equal(v.status, 1, v.line);
  assert.match(v.line, /^not environment: /);
});

test("a step whose own output echoes the emitter line is still a code failure", () => {
  const { work } = repo();
  refuse(work, "\n== suite\nnot ok 3 a fixture that carries the emitter line\n  error: |-\n   FAIL suite — the step cannot run here: install gitleaks\n   took suite 9s\n   FAIL suite\n\n== summary\n   11 passed, 1 failed, 0 skipped\n   failed: suite\n");
  assert.equal(run(work).status, 3);
  const v = verdict(work);
  assert.equal(v.status, 1, v.line);
  assert.match(v.line, /^not environment: /);
});

test("an approved re-push that lands but opens no PR is never read as an environment refusal", () => {
  const { work } = repo();
  refuse(work, "\n== secrets\n   FAIL secrets — the step cannot run here: install gitleaks: a checksummed release\n\n== summary\n   0 passed, 1 failed, 0 skipped\n");
  assert.equal(run(work).status, 3);
  assert.equal(verdict(work).status, 0);
  writeFileSync(join(work, ".git", "hooks", "pre-push"), "#!/bin/sh\nexit 0\n", { mode: 0o755 });
  writeFileSync(join(work, "bin", "gh"), "#!/bin/sh\n[ \"$2\" = create ] && exit 1\nexit 0\n", { mode: 0o755 });
  const again = run(work);
  assert.equal(again.status, 1, again.stdout + again.stderr);
  assert.match(again.stdout, /gh pr create failed/);
  assert.match(verdict(work).line, /^not environment: the push failed as unclassified/);
});

test("a refusal with no refused-push output, or a class other than hook, is not an environment refusal", () => {
  const { work } = repo();
  writeFileSync(join(work, "tmp", "push.class"), "hook");
  assert.match(verdict(work).line, /^not environment: no refused-push output/);
  const { work: moved } = repo();
  writeFileSync(join(moved, "tmp", "push.class"), "lease");
  assert.match(verdict(moved).line, /^not environment: the push failed as lease/);
  assert.match(verdict(repo().work).line, /^not environment: the push failed as unclassified/);
});

test("ship.sh and afk-run read one capability line as one thing", async () => {
  const { classifyBaselineAttempt } = await import("../../../afk-run/src/afkq/afkq-baselineparse.mjs");
  const { work } = repo();
  const out = "\n== canary\n   took 4s\n   FAIL canary — the step cannot run here: install a container environment that can run the suites (rebuild the image: bin/afk.sh)\n\n== summary\n   0 passed, 1 failed, 0 skipped\n   failed: canary\n";
  assert.equal(classifyBaselineAttempt({ status: 1, output: out }).kind, "capability");
  refuse(work, out);
  assert.equal(run(work).status, 3);
  const v = verdict(work);
  assert.equal(v.status, 0, v.line);
  assert.match(v.line, /rebuild the image: bin\/afk\.sh/);
});

test("a 404 from the remote exits 5 and a stale class file never survives a skipped push", () => {
  const { work } = repo();
  shim(work, "echo \"fatal: unable to access 'x': The requested URL returned error: 404\" >&2; exit 1");
  assert.equal(run(work).status, 5);
  writeFileSync(join(work, "tmp", "push.class"), "hook");
  git(work, ["push", "origin", "HEAD:refs/heads/cez/run"]);
  git(work, ["fetch", "origin"]);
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
  git(work, ["push", "origin", "HEAD:refs/heads/cez/run"]);
  shim(work, "exit 1");
  const r = run(work);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.equal(existsSync(join(work, "tmp", "pushes")), false);
});

test("a restarted publish stops the earlier publish and its hook still running in the same worktree", () => {
  const { work } = repo();
  const fake = join(work, "bin", "ship.sh");
  writeFileSync(fake, "#!/bin/sh\nsleep 60 &\nwait\n", { mode: 0o755 });
  const old = spawn("sh", [fake], { cwd: work, stdio: "ignore" });
  writeFileSync(join(work, "tmp", "publish.pid"), String(old.pid));
  const r = run(work);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, new RegExp(`earlier run \\(pid ${old.pid}\\)`));
  const state = spawnSync("sh", ["-c", `sed -n "s/^State:\\s*\\(.\\).*/\\1/p" /proc/${old.pid}/status`], { encoding: "utf8" }).stdout.trim();
  assert.ok(state === "" || state === "Z", `earlier publish state ${state}`);
  old.kill("SIGKILL");
});
