import { spawnSync } from "node:child_process";

const READS = {
  bare: ["config", "--get", "core.bare"],
  worktree: ["config", "--get", "core.worktree"],
  head: ["rev-parse", "HEAD"],
  branch: ["symbolic-ref", "-q", "HEAD"],
};

export function snapshot(cwd) {
  const out = {};
  for (const [key, args] of Object.entries(READS)) {
    const r = spawnSync("git", args, { cwd, encoding: "utf8" });
    out[key] = r.status === 0 ? r.stdout.trim() : "";
  }
  return out;
}

export function drift(before, after) {
  return Object.keys(READS)
    .filter((key) => before[key] !== after[key])
    .map((key) => `${key}: ${before[key] || "(unset)"} -> ${after[key] || "(unset)"}`);
}

export function driftRefusal(changes) {
  return [
    "repodrift: the suite changed the repo it ran in — a test wrote to the real repository instead of its fixture",
    ...changes.map((c) => `  ${c}`),
    "  repair: git config core.bare false; restore the moved branch from `git reflog`; never export GIT_DIR into a suite run",
  ].join("\n");
}
