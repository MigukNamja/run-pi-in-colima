import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { statSync } from "node:fs";
import { resolve } from "node:path";
import { withoutRepoLocation } from "../suiteclone.mjs";

const BARE_REPAIR = ["config", "--local", "core.bare", "false"];
const GIT_ENV = withoutRepoLocation();

const READS = {
  bare: ["config", "--get", "core.bare"],
  worktree: ["config", "--get", "core.worktree"],
  head: ["rev-parse", "HEAD"],
  branch: ["symbolic-ref", "-q", "HEAD"],
};

const CONFIG_PATH = ["rev-parse", "--git-path", "config"];
const WORKTREES = ["worktree", "list", "--porcelain"];
const CONFIG_KEYS = ["core.bare", "core.worktree"];
const CENSUS_SHOWN = 6;

function gitText(cwd, args) {
  assert(
    Array.isArray(args) && args.length > 0 && args.every((a) => typeof a === "string" && a !== ""),
    `gitText runs git ${JSON.stringify(args)} in ${JSON.stringify(cwd)}, and an argument that is not a non-empty string reaches git as its own string form — the read fails, and a failed read comes back as the empty string every caller prints as "(unset)"`,
  );
  const run = spawnSync("git", args, { cwd, encoding: "utf8", env: GIT_ENV });
  assert(
    run.status !== 0 || typeof run.stdout === "string",
    `git ${args.join(" ")} in ${JSON.stringify(cwd)} exited 0 and handed back ${JSON.stringify(run.stdout)} instead of text — the refusal prints this string, and a buffer or a null renders as JSON where the operator reads the key's value`,
  );
  return run.status === 0 ? run.stdout.trim() : "";
}

function evidence(cwd) {
  assert(
    typeof cwd === "string" && cwd !== "",
    `evidence asks git which config ${JSON.stringify(cwd)} shares and stamps it, and a blank cwd resolves against this process's own directory — the report would name another tree's config and read its mtime as this run's`,
  );
  const path = gitText(cwd, CONFIG_PATH);
  const file = path ? resolve(cwd, path) : "";
  let written = "";
  if (file) {
    try {
      written = new Date(statSync(file).mtimeMs).toISOString();
    } catch {
      written = "";
    }
  }
  assert(
    written === "" || /^\d{4}-\d{2}-\d{2}T/.test(written),
    `the shared config stamped as ${JSON.stringify(written)} for ${JSON.stringify(file)}, and the drift refusal compares this stamp against the one taken at the start of the window — anything that is not an ISO date compares unequal to every other reading, so a config nobody touched reports as one that moved`,
  );
  return { file, written };
}

function attribution(cwd) {
  const stamp = evidence(cwd);
  const lines = [`  the shared config ${stamp.file || "(git named none)"} was last written ${stamp.written || "unreadable"}`];
  for (const key of CONFIG_KEYS) lines.push(`  ${key} = ${gitText(cwd, ["config", "--show-origin", "--get", key]) || "(unset)"}`);
  const listed = gitText(cwd, WORKTREES);
  const trees = listed.split("\n").filter((line) => line.startsWith("worktree ")).map((line) => line.slice("worktree ".length));
  assert(
    !listed || trees.length > 0,
    `git answered ${JSON.stringify(listed.slice(0, 80))} to \`worktree list --porcelain\` and not one line began with "worktree " — the census would print a zero and tell the operator that no other worktree shares this config, the one reassurance this report must never invent`,
  );
  const shown = trees.slice(0, CENSUS_SHOWN).join(", ");
  lines.push(listed ? `  worktrees sharing that config (${trees.length}): ${shown}` : "  the worktree census could not be read, so who else writes this config is unknown");
  assert(
    lines.length === CONFIG_KEYS.length + 2 && lines.every((line) => line.startsWith("  ") && line.length > 2),
    `attribution owes the refusal ${CONFIG_KEYS.length + 2} indented evidence lines and built ${lines.length} — a line missing or blank prints as a gap where the operator reads which config, which keys and which worktrees the run was looking at`,
  );
  return lines.join("\n");
}

export function repoSnapshot(cwd) {
  assert(
    typeof cwd === "string" && cwd !== "",
    `repoSnapshot reads the repo in ${JSON.stringify(cwd)}, and spawnSync with an empty cwd silently measures this process's directory — the drift check would compare the wrong tree`,
  );
  const out = {};
  for (const [key, args] of Object.entries(READS)) out[key] = gitText(cwd, args);
  assert(
    Object.keys(READS).every((key) => key in out),
    `repoSnapshot returned ${Object.keys(out).length} of the ${Object.keys(READS).length} reads it owes, and drift compares a missing key in both snapshots as equal — a real change would pass unnoticed`,
  );
  Object.assign(out, { cwd, at: new Date().toISOString(), written: evidence(cwd).written });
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
  const before = attribution(root);
  const repaired = spawnSync("git", BARE_REPAIR, { cwd: root, encoding: "utf8", env: GIT_ENV });
  assert(
    repaired.status === 0,
    `the run found ${JSON.stringify(root)} bare and could not set core.bare back to false (git exited ${repaired.status}${repaired.stderr ? `: ${repaired.stderr.trim()}` : ""}) — every git command resolving from this tree still fails, and the next run to read it calls the repository missing`,
  );
  return [
    `repodrift: ${root} was bare (core.bare=true) and the run set it back to false`,
    "  while it was true, every git command resolving from this tree failed — a task reading this repository found no repository, and that is what ended a run before it started",
    "  the writer is not established: this check runs at startup, so what it repairs was left by whatever ran before it",
    "  the shared config as it stood before the repair:",
    before,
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

function mtimeVerdict(before, after) {
  assert(
    [before, after].every((s) => typeof s.written === "string" && typeof s.at === "string" && s.at !== ""),
    `the mtime verdict compares the two snapshots' config stamps and their times, and one of them carries ${JSON.stringify([before.written, after.written, before.at, after.at])} — a stamp it never read compares equal to its own undefined, so a config written outside the window reports as untouched`,
  );
  if (!after.written) return "  the config's mtime could not be read at the end of the window";
  if (!before.written) return `  the config's mtime was unreadable at the start of the window and reads ${after.written} at its end`;
  if (after.written !== before.written) return `  the config's mtime moved inside this window (${before.written} -> ${after.written})`;
  const verdict = "  the config's mtime did not move inside this window — it moved before the run started, or after it ended";
  assert(
    verdict.length > 2 && typeof verdict === "string",
    `the verdict line the refusal prints is ${JSON.stringify(verdict)}, and a line this gate would drop leaves the report with a window and no statement of whether the config moved inside it`,
  );
  return verdict;
}

export function driftRefusal(changes, before, after) {
  assert(
    Array.isArray(changes),
    `driftRefusal lists the changes drift() returned, and it was handed ${typeof changes} — a non-array would render as "undefined" in the refusal instead of naming the repo keys a test moved`,
  );
  assert(
    [before, after].every((s) => s !== null && typeof s === "object" && typeof s.cwd === "string" && s.cwd !== ""),
    `driftRefusal reads the window and the evidence off the two snapshots drift() compared, and one of them carries ${JSON.stringify([before, after].map((s) => typeof s))} — a refusal with no tree to name reports a change no later reader can place in a repository`,
  );
  const text = [
    "repodrift: the repo this run ran in changed — the change is real, which process made it is not established",
    ...changes.map((c) => `  ${c}`),
    `  window: ${before.at} .. ${after.at}`,
    attribution(after.cwd),
    mtimeVerdict(before, after),
    "  a concurrent task in any worktree sharing this config writes the same file; the census says who could have, not who did",
    "  repair: git config core.bare false; restore the moved branch from `git reflog`; never export GIT_DIR into a suite run",
  ].join("\n");
  assert(
    changes.every((c) => text.includes(c)),
    `the refusal is the whole report the run leaves behind, and it dropped one of the ${changes.length} changes it was given — the repair note would point at the wrong key`,
  );
  return text;
}
