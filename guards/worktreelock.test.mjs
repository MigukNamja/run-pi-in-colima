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
