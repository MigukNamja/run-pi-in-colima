import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const ROOT = resolve(import.meta.dirname, "..");
const SCOPES = ["bin", ".github", ".githooks", "afk-run/src", "vito/orchestrator/src", "scripts"];
const ADD = /worktree\s+add\b|["']worktree["']\s*,\s*["']add["']/;

export const unlockedAdds = (text) => text.split("\n").flatMap((l, i) => (ADD.test(l) && !/--lock\b|["']--lock["']/.test(l) ? [i + 1] : []));

test("#994: every runner or script worktree add registers the worktree locked", () => {
  const files = execFileSync("git", ["ls-files", "-z", "--", ...SCOPES], { cwd: ROOT, encoding: "utf8" }).split("\0").filter(Boolean);
  const hits = files.flatMap((p) => (/\.test\.|\/test\//.test(p) || !existsSync(resolve(ROOT, p)) ? [] : unlockedAdds(readFileSync(resolve(ROOT, p), "utf8")).map((n) => `${p}:${n}`)));
  assert.deepEqual(hits, [], `git worktree add needs --lock so a prune from the other side of the shared .git cannot drop it: ${hits.join(", ")}`);
});

test("#994: the matcher sees shell and argv spellings and accepts --lock", () => {
  assert.deepEqual(unlockedAdds("git worktree add x\n"), [1]);
  assert.deepEqual(unlockedAdds('git(["worktree", "add", "--detach", wt])'), [1]);
  assert.deepEqual(unlockedAdds("git worktree add --lock x"), []);
  assert.deepEqual(unlockedAdds('git(["worktree", "add", "--lock", wt])'), []);
});

test("#994: bin/side-worktree.sh makes a locked worktree on work/<name> that survives git worktree prune", () => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "sidewt-")));
  const run = (args, opts = {}) => execFileSync("git", args, { cwd: dir, encoding: "utf8", env: { PATH: process.env.PATH, HOME: dir, GIT_CONFIG_GLOBAL: "/dev/null" }, ...opts });
  try {
    run(["init", "-q", "-b", "main"]);
    run(["-c", "user.email=a@b", "-c", "user.name=a", "commit", "-q", "--allow-empty", "-m", "i"]);
    const out = execFileSync("bash", [join(ROOT, "bin/side-worktree.sh"), "t1"], { cwd: dir, encoding: "utf8", env: { PATH: process.env.PATH, HOME: dir, GIT_CONFIG_GLOBAL: "/dev/null" } }).trim();
    assert.equal(out, join(dir, ".scratch", "t1"));
    assert.match(run(["worktree", "list", "--porcelain"]), /locked/);
    assert.equal(run(["-C", out, "branch", "--show-current"]).trim(), "work/t1");
    rmSync(out, { recursive: true });
    run(["worktree", "prune"]);
    assert.match(run(["worktree", "list"]), /\.scratch\/t1/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("#994: bin/side-worktree.sh refuses a missing or unsafe name", () => {
  for (const arg of [[], ["../x"]]) {
    assert.throws(() => execFileSync("bash", [join(ROOT, "bin/side-worktree.sh"), ...arg], { stdio: "pipe" }), (e) => e.status === 2);
  }
});

const ENV = (dir) => ({ PATH: process.env.PATH, HOME: dir, GIT_CONFIG_GLOBAL: "/dev/null" });
const fixture = () => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "wtlock-")));
  const run = (args, cwd = dir) => execFileSync("git", args, { cwd, encoding: "utf8", env: ENV(dir) });
  run(["init", "-q", "-b", "main"]);
  run(["-c", "user.email=a@b", "-c", "user.name=a", "commit", "-q", "--allow-empty", "-m", "i"]);
  return { dir, run };
};

test("#996: with the repo's hooks a bare git worktree add comes out locked and survives a prune", () => {
  const { dir, run } = fixture();
  try {
    run(["config", "core.hooksPath", join(ROOT, ".githooks")]);
    run(["worktree", "add", "-q", "--detach", join(dir, "w1")]);
    run(["worktree", "add", "-q", "-b", "b2", join(dir, "w2")]);
    rmSync(join(dir, "w1"), { recursive: true });
    run(["worktree", "prune"]);
    const list = run(["worktree", "list"]);
    assert.match(list, /w1 .*locked/);
    assert.match(list, /w2 .*locked/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("#996: the hook leaves an ordinary checkout and the main tree unlocked", () => {
  const { dir, run } = fixture();
  try {
    run(["config", "core.hooksPath", join(ROOT, ".githooks")]);
    run(["checkout", "-q", "-b", "other"]);
    assert.doesNotMatch(run(["worktree", "list", "--porcelain"]), /locked/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("#997: the launcher sweep locks every unlocked registered worktree, even one whose path is gone", () => {
  const { dir, run } = fixture();
  try {
    run(["worktree", "add", "-q", "--detach", join(dir, "a")]);
    run(["worktree", "add", "-q", "--detach", join(dir, "b")]);
    run(["worktree", "add", "-q", "--no-checkout", "--detach", join(dir, "c")]);
    rmSync(join(dir, "b"), { recursive: true });
    const fn = execFileSync("sed", ["-n", "/^launcher_lock_worktrees()/,/^}/p", join(ROOT, "bin/lib/launcherlib.sh")], { encoding: "utf8" });
    execFileSync("bash", ["-c", `${fn}\nlauncher_lock_worktrees`], { cwd: dir, env: ENV(dir) });
    run(["worktree", "prune"]);
    const list = run(["worktree", "list"]);
    for (const n of ["a", "b", "c"]) assert.match(list, new RegExp(`/${n} .*locked`));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("#997: launcher_preflight runs the sweep before anything that can refuse", () => {
  const src = readFileSync(join(ROOT, "bin/lib/launcherlib.sh"), "utf8");
  assert.match(src, /launcher_preflight\(\) \{\n  launcher_lock_worktrees\n/);
});

const sweep = (dir) => {
  const fn = execFileSync("sed", ["-n", "/^launcher_lock_worktrees()/,/^}/p", join(ROOT, "bin/lib/launcherlib.sh")], { encoding: "utf8" });
  execFileSync("bash", ["-c", `${fn}\nlauncher_lock_worktrees`], { cwd: dir, env: ENV(dir) });
};

test("#998: a sandcastle-owned worktree stays unlocked so the package's own remove --force cleans it up", () => {
  const { dir, run } = fixture();
  try {
    run(["config", "core.hooksPath", join(ROOT, ".githooks")]);
    const wt = join(dir, ".sandcastle", "worktrees", "run1");
    run(["worktree", "add", "-q", "-b", "afk/run1", wt]);
    assert.doesNotMatch(run(["worktree", "list", "--porcelain"]), /locked/);
    run(["worktree", "remove", "--force", wt]);
    assert.doesNotMatch(run(["worktree", "list"]), /run1/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("#998: the sweep unlocks an auto-locked sandcastle worktree, keeps a human lock, and locks the rest", () => {
  const { dir, run } = fixture();
  try {
    const sc = (n) => join(dir, ".sandcastle", "worktrees", n);
    run(["worktree", "add", "-q", "--lock", "--reason", "auto-locked by post-checkout", "-b", "b1", sc("auto")]);
    run(["worktree", "add", "-q", "--lock", "--reason", "mine", "-b", "b2", sc("human")]);
    run(["worktree", "add", "-q", "--detach", join(dir, "side")]);
    sweep(dir);
    const list = run(["worktree", "list"]);
    assert.doesNotMatch(list, /sandcastle\/worktrees\/auto .*locked/);
    assert.match(list, /sandcastle\/worktrees\/human .*locked/);
    assert.match(list, /\/side .*locked/);
    run(["worktree", "remove", "--force", sc("auto")]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
