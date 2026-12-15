import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { repoLocationKeys } from "../suiteclone.mjs";

const ROOT = join(import.meta.dirname, "..", "..", "..");
const TOOLS = join(ROOT, ".github", "scripts", "verifylocallib", "tools.sh");
const read = (file) => readFileSync(file, "utf8");
const held = [];
const sh = (cwd, args) => spawnSync("git", args, { cwd, encoding: "utf8" });
const identity = ["-c", "user.name=t", "-c", "user.email=t@t"];

test.after(() => {
  for (const dir of held) rmSync(dir, { recursive: true, force: true });
});

const tree = () => {
  const dir = mkdtempSync(join(tmpdir(), "repoenv-suicide-"));
  held.push(dir);
  assert.equal(sh(dir, ["init", "-q"]).status, 0, `the fixture in ${dir} is a repository the cases below measure, and a directory that is not one answers no state at all`);
  return dir;
};

const stateOf = (dir) => [
  sh(dir, ["config", "--local", "--list"]).stdout,
  sh(dir, ["for-each-ref", "--format=%(refname) %(objectname)"]).stdout,
  sh(dir, ["rev-parse", "HEAD"]).stdout,
].join("\n");

const leaked = (sentinel) => ({
  ...process.env,
  CONTROL_KEEP: "1",
  GIT_DIR: join(sentinel, ".git"),
  GIT_WORK_TREE: sentinel,
  GIT_INDEX_FILE: join(sentinel, ".git", "index"),
});

const trackedFiles = () => execFileSync("git", ["ls-files", "-z"], { cwd: ROOT, encoding: "utf8" }).split("\0").filter(Boolean);

const writesOf = (source) => {
  const found = [];
  const argvForm = /"config"[^\]]*?"core\.bare"\s*,\s*"[^"]*"\s*,\s*"([^"]*)"/g;
  for (const line of source.split("\n")) {
    if (line.includes("--get")) continue;
    for (const m of line.matchAll(argvForm)) found.push({ value: m[1] });
    const shellForm = /(?:^|[\s`;"'(])config\s+(?:--?[A-Za-z-]+\s+)*core\.bare\s+([A-Za-z0-9_-]+)/g;
    for (const m of line.matchAll(shellForm)) found.push({ value: m[1] });
  }
  return found;
};

test("the suite's one list of location keys is the list every scrub reads", () => {
  const readers = {
    ".github/scripts/suiteclone.mjs": /repoLocationKeys\(/,
    "harness/lib/netguard.cjs": /repo-location\.txt/,
    ".github/scripts/verifylocallib/tools.sh": /REPO_LOCATION_SCRUB/,
    ".github/scripts/verify-local.sh": /repo_location_scrub/,
  };
  for (const [file, pattern] of Object.entries(readers)) {
    assert.match(read(join(ROOT, file)), pattern, `${file} scrubs the git location and no longer reads .github/scripts/verifylocallib/repo-location.txt, so a key that list gained is a key this scrub leaves behind`);
  }
  for (const key of repoLocationKeys()) {
    assert.ok(key.startsWith("GIT_"), `${key} is not a git location variable, and a scrub of it takes an unrelated variable from every child the suite starts`);
  }
});

test("the gate script strips the location before it dispatches a step, and refuses when the list is unreadable", () => {
  const source = read(join(ROOT, ".github", "scripts", "verify-local.sh"));
  const sourced = source.indexOf('source "$VL_DIR/verifylocallib/tools.sh"');
  const scrubbed = source.indexOf("repo_location_scrub");
  assert.ok(sourced > -1 && scrubbed > sourced, "verify-local.sh scrubs the repository the hook handed it after it has sourced the helper that defines the scrub, so the strip would run against a function that does not exist yet");
  assert.match(source, /repo_location_scrub \|\| exit 1/, "a run that could not read the list is a run whose steps still carry the hook's repository, and that run must refuse instead of proceeding with the leak in it");
});

test("repo_location_scrub takes the hook's repository out of the shell that runs the steps", () => {
  const sentinel = tree();
  const run = spawnSync("bash", ["-c", `source ${JSON.stringify(TOOLS)} && repo_location_scrub && env`], { env: leaked(sentinel), encoding: "utf8" });
  assert.equal(run.status, 0, run.stderr);
  for (const key of repoLocationKeys()) {
    assert.ok(!run.stdout.split("\n").some((line) => line === `${key}=`), `${key} survived the scrub, and every step the hook runs afterwards resolves its repository through it`);
  }
  assert.match(run.stdout, /^CONTROL_KEEP=1$/m, "the scrub is about where a command resolves, and a scrub that takes the whole environment with it breaks the steps that need their own settings");
});

test("a fixture's commit under a leaked location lands in the fixture and leaves the repository it must not touch untouched", () => {
  const sentinel = tree();
  const before = stateOf(sentinel);
  const fixture = tree();
  const scrubbed = spawnSync(
    "bash",
    ["-c", `source ${JSON.stringify(TOOLS)} && cd ${JSON.stringify(fixture)} && node_test_without_repo git ${identity.map((w) => JSON.stringify(w)).join(" ")} commit -q --allow-empty -m fixture`],
    { env: leaked(sentinel), encoding: "utf8" },
  );
  assert.equal(scrubbed.status, 0, scrubbed.stderr);
  assert.equal(stateOf(sentinel), before, "the scrub failed: a commit the fixture meant for itself landed in the repository the hook carried, which is how one run moves the branches every other task shares");
  assert.equal(sh(fixture, ["log", "-1", "--format=%s"]).stdout.trim(), "fixture", "the fixture's own commit is the one that has to land, or the case above passes by running nothing");

  const unscrubbed = spawnSync("bash", ["-c", `cd ${JSON.stringify(fixture)} && git ${identity.map((w) => JSON.stringify(w)).join(" ")} commit -q --allow-empty -m leaked`], { env: leaked(sentinel), encoding: "utf8" });
  assert.equal(unscrubbed.status, 0, unscrubbed.stderr);
  assert.notEqual(stateOf(sentinel), before, "with the location in the environment the fixture's commit reached the sentinel, so the case above proves the scrub and not an accident of the fixture resolving somewhere else");
});

test("no tracked file writes core.bare to a value that is not false", () => {
  const writers = [];
  for (const file of trackedFiles()) {
    let source;
    try {
      source = read(join(ROOT, file));
    } catch {
      continue;
    }
    for (const { value } of writesOf(source)) {
      if (value !== "false") writers.push(`${file} writes core.bare=${value}`);
    }
  }
  assert.deepEqual(writers, [], "a write of core.bare to anything but false is the one act that leaves a repository unusable for everyone sharing it, and a run killed before it undoes itself never undoes it: the tree needs a fixture that is bare by birth, or a snapshot handed to drift() directly");
});

test("the writer this rule protects is judged without writing the key", () => {
  const source = read(join(ROOT, "guards", "gitenvguard.test.mjs"));
  assert.deepEqual(writesOf(source), [], "gitenvguard.test.mjs is the file the three incidents started from, and it now judges the bare leg on a snapshot it is handed and a fixture that is bare by birth");
});