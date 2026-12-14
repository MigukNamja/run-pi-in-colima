import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { guardNodeOptions } from "../.github/scripts/suite-guard.mjs";

const dirs = [];
after(() => dirs.forEach((d) => rmSync(d, { recursive: true, force: true })));

const git = (cwd, argv) => {
  const r = spawnSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...argv], { cwd, encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
};

const sideWorktree = () => {
  const base = realpathSync(mkdtempSync(join(tmpdir(), "wtadmin-")));
  dirs.push(base);
  const main = join(base, "main");
  git(base, ["init", "-q", main]);
  git(main, ["commit", "-q", "--allow-empty", "-m", "root"]);
  const wt = join(base, "wt");
  git(main, ["worktree", "add", "-q", "--detach", wt]);
  return { main, wt };
};

const run = (cwd, script) => {
  const env = { ...process.env, NODE_OPTIONS: guardNodeOptions(process.env.NODE_OPTIONS) };
  return spawnSync(process.execPath, ["-e", script], { cwd, encoding: "utf8", env });
};

test("#933 a process that leaves its worktree's admin dir alone exits clean", () => {
  const { wt } = sideWorktree();
  const r = run(wt, "0");
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stderr, "");
});

test("#933 a process under which the worktree's admin dir vanishes exits 1 and names the loss", () => {
  const { wt } = sideWorktree();
  const script = `const fs=require("fs");const g=fs.readFileSync(".git","utf8").slice(8).trim();fs.rmSync(g,{recursive:true,force:true});`;
  const r = run(wt, script);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /ERR_TEST_WORKTREE_ADMIN_LOST/);
});

test("#933 a plain checkout with a .git directory is not judged", () => {
  const { main } = sideWorktree();
  const r = run(main, `require("fs").rmSync(".git/worktrees",{recursive:true,force:true})`);
  assert.equal(r.status, 0, r.stderr);
});
