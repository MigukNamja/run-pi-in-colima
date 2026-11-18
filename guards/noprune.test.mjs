import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const ROOT = resolve(import.meta.dirname, "..");
const SCOPES = ["bin", ".github", ".githooks", "afk-run/src", ".sandcastle", "scripts"];
const PRUNE = /worktree\s+prune|["']worktree["']\s*,\s*["']prune["']/;

function tracked() {
  return execFileSync("git", ["ls-files", "-z", "--", ...SCOPES], { cwd: ROOT, encoding: "utf8" })
    .split("\0")
    .filter((p) => p && !/\.(png|jpg|gif|ico|woff2?)$/.test(p));
}

export const findPrune = (text) => text.split("\n").flatMap((l, i) => (PRUNE.test(l) ? [i + 1] : []));

test("#693: no runner or script code prunes worktrees — a registered worktree that will not stat is repaired, never pruned", () => {
  const hits = tracked().flatMap((p) => {
    let text;
    try {
      text = readFileSync(resolve(ROOT, p), "utf8");
    } catch {
      return [];
    }
    return findPrune(text).map((n) => `${p}:${n}`);
  });
  assert.deepEqual(hits, [], `git worktree prune is forbidden (AGENTS.md host-tree hygiene); repair with git worktree repair: ${hits.join(", ")}`);
});

test("#693: the lint's matcher sees the shell and argv spellings", () => {
  assert.deepEqual(findPrune("a\ngit worktree prune\n"), [2]);
  assert.deepEqual(findPrune('git(["worktree", "prune"])'), [1]);
  assert.deepEqual(findPrune("git worktree repair x"), []);
});
