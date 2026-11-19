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

const hygiene = () => {
  const text = readFileSync(resolve(ROOT, "AGENTS.md"), "utf8");
  const at = text.indexOf("## Host-tree hygiene");
  return at < 0 ? "" : text.slice(at + 3).split("\n## ")[0];
};

const sideWorktreeRule = (section) => {
  const line = section.split("\n").find((l) => /side worktrees/i.test(l)) ?? "";
  return {
    insideMount: /\.scratch\//.test(line) && /tmp\//.test(line) && /inside the workspace mount/.test(line),
    forbidsOutside: /never beside it/.test(line) && /\.sandcastle\/worktrees\//.test(line),
    reason: /virtiofs/.test(line) && /overlay/.test(line) && /restart/.test(line) && /prune/.test(line),
  };
};

test("#890: AGENTS.md host-tree hygiene says side worktrees live inside the workspace mount, and why", () => {
  assert.deepEqual(sideWorktreeRule(hygiene()), { insideMount: true, forbidsOutside: true, reason: true });
});

test("#890: the side-worktree matcher fails when the guidance is dropped or loses its reason", () => {
  const all = { insideMount: false, forbidsOutside: false, reason: false };
  assert.deepEqual(sideWorktreeRule(""), all);
  assert.deepEqual(sideWorktreeRule("- Side worktrees go in `.scratch/` or `tmp/` inside the workspace mount"), { ...all, insideMount: true });
});
