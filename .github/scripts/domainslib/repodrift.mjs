import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";

const READS = {
  bare: ["config", "--get", "core.bare"],
  worktree: ["config", "--get", "core.worktree"],
  head: ["rev-parse", "HEAD"],
  branch: ["symbolic-ref", "-q", "HEAD"],
};

export function snapshot(cwd) {
  assert(
    typeof cwd === "string" && cwd !== "",
    `snapshot reads the repo in ${JSON.stringify(cwd)}, and spawnSync with an empty cwd silently measures this process's directory — the drift check would compare the wrong tree`,
  );
  const out = {};
  for (const [key, args] of Object.entries(READS)) {
    const r = spawnSync("git", args, { cwd, encoding: "utf8" });
    out[key] = r.status === 0 ? r.stdout.trim() : "";
  }
  assert(
    Object.keys(READS).every((key) => key in out),
    `snapshot returned ${Object.keys(out).length} of the ${Object.keys(READS).length} reads it owes, and drift compares a missing key in both snapshots as equal — a real change would pass unnoticed`,
  );
  return out;
}

export function drift(before, after) {
  assert(
    Object.keys(READS).every((key) => key in before),
    `drift reads before[key] for every key of ${Object.keys(READS).join(", ")}, and the snapshot it was handed is missing one — a key absent on both sides compares equal, so a changed repo would read as no drift`,
  );
  assert(
    Object.keys(READS).every((key) => key in after),
    `drift reads after[key] for every key of ${Object.keys(READS).join(", ")}, and the second snapshot is missing one — a key absent on both sides compares equal, so a changed repo would read as no drift`,
  );
  return Object.keys(READS)
    .filter((key) => before[key] !== after[key])
    .map((key) => `${key}: ${before[key] || "(unset)"} -> ${after[key] || "(unset)"}`);
}

export function driftRefusal(changes) {
  assert(
    Array.isArray(changes),
    `driftRefusal lists the changes drift() returned, and it was handed ${typeof changes} — a non-array would render as "undefined" in the refusal instead of naming the repo keys a test moved`,
  );
  const text = [
    "repodrift: the suite changed the repo it ran in — a test wrote to the real repository instead of its fixture",
    ...changes.map((c) => `  ${c}`),
    "  repair: git config core.bare false; restore the moved branch from `git reflog`; never export GIT_DIR into a suite run",
  ].join("\n");
  assert(
    changes.every((c) => text.includes(c)),
    `the refusal is the whole report the run leaves behind, and it dropped one of the ${changes.length} changes it was given — the repair note would point at the wrong key`,
  );
  return text;
}
