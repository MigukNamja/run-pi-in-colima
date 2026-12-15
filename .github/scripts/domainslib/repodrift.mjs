import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { withoutRepoLocation } from "../suiteclone.mjs";

const BARE_REPAIR = ["config", "--local", "core.bare", "false"];
const GIT_ENV = withoutRepoLocation();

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
    const r = spawnSync("git", args, { cwd, encoding: "utf8", env: GIT_ENV });
    out[key] = r.status === 0 ? r.stdout.trim() : "";
  }
  assert(
    Object.keys(READS).every((key) => key in out),
    `snapshot returned ${Object.keys(out).length} of the ${Object.keys(READS).length} reads it owes, and drift compares a missing key in both snapshots as equal — a real change would pass unnoticed`,
  );
  return out;
}

export function enforceBare(root) {
  assert(
    typeof root === "string" && root !== "",
    `enforceBare asks whether the repository in ${JSON.stringify(root)} is bare, and a blank cwd leaves spawnSync answering for this process's own directory — a run would then refuse over, or silently repair, a tree it never measured`,
  );
  const bare = spawnSync("git", ["rev-parse", "--is-bare-repository"], { cwd: root, encoding: "utf8", env: GIT_ENV });
  if (bare.status === null) {
    const present = spawnSync("git", ["--version"], { encoding: "utf8", env: GIT_ENV });
    assert(
      present.status !== 0,
      `git rev-parse --is-bare-repository did not run in ${JSON.stringify(root)} while git itself answers (${(present.stdout || "").trim() || `exit ${present.status}`}): ${bare.error?.message ?? "no reason given"} — a git that cannot answer about a tree is a broken environment, and reading its silence as a tree that needs no repair is how a bare repository survives a run`,
    );
    return null;
  }
  assert(
    bare.status === 0 || bare.status === 128,
    `git rev-parse --is-bare-repository exited ${bare.status} in ${JSON.stringify(root)}, and it answers only "is a repository" or "is not a repository" — any other exit is a broken git the run would read as a healthy tree and carry on through`,
  );
  if (bare.stdout.trim() !== "true") return null;
  const repaired = spawnSync("git", BARE_REPAIR, { cwd: root, encoding: "utf8", env: GIT_ENV });
  assert(
    repaired.status === 0,
    `the run found ${JSON.stringify(root)} bare and could not set core.bare back to false (git exited ${repaired.status}${repaired.stderr ? `: ${repaired.stderr.trim()}` : ""}) — every git command resolving from this tree still fails, and the next run to read it calls the repository missing`,
  );
  return [
    `repodrift: ${root} was bare (core.bare=true) and the run set it back to false`,
    "  while it was true, every git command resolving from this tree failed — a task reading this repository found no repository, and that is what ended a run before it started",
    "  a fixture wrote it: GIT_DIR leaked out of the hook that started the run, or a fixture directory that was not a repository let git walk up to here",
  ].join("\n");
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
