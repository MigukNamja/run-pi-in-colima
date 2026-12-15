import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { runCaptured } from "../harness/lib/runcaptured.mjs";
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { after, test } from "node:test";
import { guardNodeOptions } from "../.github/scripts/suite-guard.mjs";
import { cleanFixtureEnv, createSuiteClone, isRepoRoot, removeSuiteClone, runInClone, sweepStaleClones, withoutRepoLocation } from "../.github/scripts/suiteclone.mjs";
import { drift, driftRefusal, repoSnapshot } from "../.github/scripts/domainslib/repodrift.mjs";

const ROOT = resolve(import.meta.dirname, "..");
const CLOCK_MS = 1_700_000_000_000;
const dirs = [];
let rootClone = null;
after(() => {
  if (rootClone) removeSuiteClone(rootClone);
  dirs.forEach((d) => rmSync(d, { recursive: true, force: true }));
});

const SH_ENV = withoutRepoLocation();
const sh = (cwd, argv) => spawnSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...argv], { cwd, encoding: "utf8", env: SH_ENV });
const tmp = () => {
  const d = mkdtempSync(join(tmpdir(), "gitenvguard-"));
  dirs.push(d);
  return d;
};
const victim = () => {
  const d = tmp();
  sh(d, ["init", "-q"]);
  sh(d, ["commit", "-q", "--allow-empty", "-m", "real"]);
  return d;
};
const suiteCloneOnce = () => (rootClone ??= createSuiteClone(ROOT));

const FIXTURE_CHILD = `
const { spawnSync } = require("node:child_process");
const { mkdtempSync } = require("node:fs");
const { join } = require("node:path");
const dir = mkdtempSync(join(require("node:os").tmpdir(), "fx-"));
const g = (argv) => spawnSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...argv], { cwd: dir });
g(["init", "-q"]);
g(["commit", "-q", "--allow-empty", "-m", "fixture"]);
console.log(JSON.stringify({ dir, config: process.env.GIT_CONFIG_COUNT ?? null, gitDir: process.env.GIT_DIR ?? null }));
`;

const runChild = (home, withGuard) => {
  const env = { ...process.env, GIT_DIR: join(home, ".git"), GIT_WORK_TREE: home, GIT_INDEX_FILE: join(home, ".git", "index"), GIT_CONFIG_COUNT: "0" };
  delete env.NODE_OPTIONS;
  if (withGuard) env.NODE_OPTIONS = guardNodeOptions("");
  const r = spawnSync(process.execPath, ["-e", FIXTURE_CHILD], { encoding: "utf8", env });
  assert.equal(r.status, 0, r.stderr);
  const out = JSON.parse(r.stdout);
  dirs.push(out.dir);
  return out;
};

test("#910 without the preload, a leaked GIT_DIR sends a fixture's git into the host repo — the hazard is real", () => {
  const home = victim();
  runChild(home, false);
  assert.match(sh(home, ["log", "-1", "--format=%s"]).stdout, /fixture/);
});

test("#910 the suite preload strips the repo-location variables, so a fixture's git stays in its own directory", () => {
  const home = victim();
  const out = runChild(home, true);
  assert.equal(out.gitDir, null);
  assert.equal(sh(home, ["log", "-1", "--format=%s"]).stdout.trim(), "real");
  assert.equal(sh(out.dir, ["log", "-1", "--format=%s"]).stdout.trim(), "fixture");
});

test("#910 the preload keeps GIT_CONFIG_COUNT — only repo-location variables go, never the wrap's declared config", () => {
  assert.equal(runChild(victim(), true).config, "0");
});

test("#910 both suite executors check the repo for drift after the run", () => {
  for (const f of ["scripts/test-parallel.mjs", ".github/scripts/domains.mjs"]) {
    const src = readFileSync(join(ROOT, f), "utf8");
    assert.match(src, /repodrift\.mjs/, `${f} imports the drift check`);
    assert.match(src, /driftRefusal\(changes, \w+, \w+\)/, `${f} refuses on drift without handing the refusal the two snapshots it compared, so the report it prints carries no window and names no config — the one thing a later reader cannot reconstruct from the log`);
  }
});

test("#910 drift names a flipped core.bare, a moved HEAD and a switched branch; an untouched repo reports none", () => {
  const home = victim();
  const before = repoSnapshot(home);
  assert.deepEqual(drift(before, repoSnapshot(home)), []);
  assert.deepEqual(drift(before, { ...before, bare: "true" }), ["bare: false -> true"], "drift() is the judgement this case exists for, and the bare leg is judged on a snapshot it is handed rather than on a repository flipped here: writing core.bare=true into any repository this file resolves is the one act that ends every later run for everyone sharing it");
  const born = tmp();
  sh(born, ["init", "-q", "--bare"]);
  assert.equal(repoSnapshot(born).bare, "true", "a fixture that is bare by birth answers the same as a flipped one, so the read leg is still judged against a real repository and no test has to write the key");
  sh(home, ["commit", "-q", "--allow-empty", "-m", "moved"]);
  assert.match(drift(before, repoSnapshot(home)).join("\n"), /^head: /m);
  sh(home, ["checkout", "-q", "-b", "other"]);
  assert.match(drift(before, repoSnapshot(home)).join("\n"), /^branch: /m);
});

test("#910 the refusal names every change and the repair", () => {
  const home = victim();
  const before = repoSnapshot(home);
  const text = driftRefusal(["bare: false -> true"], before, repoSnapshot(home));
  assert.match(text, /bare: false -> true/);
  assert.match(text, /git config core\.bare false/);
  assert.match(text, /never export GIT_DIR/);
});

test("#2128 the refusal states the window it measured and names no writer", () => {
  const home = victim();
  const before = repoSnapshot(home);
  sh(home, ["config", "user.name", "t"]);
  const after = repoSnapshot(home);
  assert.notEqual(before.written, after.written, "a write to the shared config moved its mtime, and a detector blind to that rewrite cannot say whether the change landed inside its own window");
  const text = driftRefusal(["bare: false -> true"], before, after);
  assert.match(text, /which process made it is not established/, "the report the run leaves behind must not blame the suite for a change a concurrent task's worktree — sharing this one config — could just as well have made");
  assert.match(text, new RegExp(`window: ${before.at} \\.\\. ${after.at}`), "the window is the one fact a later reader cannot reconstruct, and the refusal is the only place it is written down");
  assert.match(text, /the config's mtime moved inside this window/);
  assert.match(text, /worktrees sharing that config/, "the census is who could have written the config, which is all the detector can establish");
});

test("#2128 a repo nothing touched reports no drift, and its refusal says the config did not move in the window", () => {
  const home = victim();
  const before = repoSnapshot(home);
  const after = repoSnapshot(home);
  assert.deepEqual(drift(before, after), [], "the stamps and the cwd a snapshot now carries beside the four reads must not reach the comparison — an untouched repo that reports drift refuses every clean run");
  assert.match(driftRefusal([], before, after), /did not move inside this window/);
});

test("#2128 the evidence names the watched keys, and never the rest of the shared config", () => {
  const home = victim();
  sh(home, ["config", "http.https://example.invalid/.extraheader", "Authorization: Bearer SECRET-TOKEN"]);
  const born = tmp();
  sh(born, ["init", "-q", "--bare"]);
  const text = driftRefusal(["bare: false -> true"], repoSnapshot(home), repoSnapshot(born));
  assert.equal(text.includes("SECRET-TOKEN"), false, "the refusal is pasted into tickets and read by agents, and a dump of the whole shared config would carry whatever credential the repository's http extraheader holds into the run log");
  assert.match(text, /core\.bare = file:\S+\s+true/, "the evidence names where the key was set, which is what tells a shared-config write apart from one in config.worktree");
});

test("the suite runs in a throwaway clone, so a concurrent merge in the live tree cannot read as drift", () => {
  const src = readFileSync(join(ROOT, "scripts/test-parallel.mjs"), "utf8");
  assert.match(src, /runInClone\(/);
  const dir = suiteCloneOnce();
  assert.notEqual(dir, ROOT);
  assert.equal(sh(dir, ["rev-parse", "HEAD"]).stdout.trim(), sh(ROOT, ["rev-parse", "HEAD"]).stdout.trim());
});

test("the suite clone carries uncommitted edits, and a non-repo directory is not cloned", () => {
  const dir = suiteCloneOnce();
  const dirty = sh(ROOT, ["diff", "--name-only"]).stdout.split("\n").filter(Boolean)[0];
  if (dirty && existsSync(join(ROOT, dirty))) {
    assert.equal(readFileSync(join(dir, dirty), "utf8"), readFileSync(join(ROOT, dirty), "utf8"));
  }
  assert.ok(existsSync(join(dir, ".github/scripts/suiteclone.mjs")));
  assert.equal(isRepoRoot(ROOT), true);
  assert.equal(isRepoRoot(mkdtempSync(join(tmpdir(), "norepo-"))), false);
});

test("#1357 the suite clone drops a staged deletion, so the run never executes a file the change deleted", () => {
  const src = victim();
  const names = ["kept.test.mjs", "staged.test.mjs", "unstaged.test.mjs", "moved.test.mjs"];
  for (const name of names) writeFileSync(join(src, name), "throw");
  sh(src, ["add", "-A"]);
  sh(src, ["commit", "-q", "-m", "four"]);
  sh(src, ["mv", "moved.test.mjs", "renamed.test.mjs"]);
  rmSync(join(src, "staged.test.mjs"));
  sh(src, ["add", "-A"]);
  rmSync(join(src, "unstaged.test.mjs"));
  const dir = createSuiteClone(src);
  try {
    assert.ok(existsSync(join(dir, "kept.test.mjs")));
    assert.equal(existsSync(join(dir, "staged.test.mjs")), false, "a staged deletion must not survive into the clone");
    assert.equal(existsSync(join(dir, "unstaged.test.mjs")), false);
    assert.equal(existsSync(join(dir, "moved.test.mjs")), false, "a staged rename must not keep its deleted side");
  } finally {
    removeSuiteClone(dir);
  }
});

test("#1357 the suite clone drops an assume-unchanged worktree deletion, the one case only ls-files -d sees", () => {
  const src = victim();
  writeFileSync(join(src, "hidden.test.mjs"), "throw");
  sh(src, ["add", "-A"]);
  sh(src, ["commit", "-q", "-m", "hidden"]);
  sh(src, ["update-index", "--assume-unchanged", "hidden.test.mjs"]);
  rmSync(join(src, "hidden.test.mjs"));
  const dir = createSuiteClone(src);
  try {
    assert.equal(existsSync(join(dir, "hidden.test.mjs")), false);
  } finally {
    removeSuiteClone(dir);
  }
});

test("#1357 the suite clone removes a deleted gitlink, a directory the clone does carry", () => {
  const inner = victim();
  const sha = sh(inner, ["rev-parse", "HEAD"]).stdout.trim();
  const src = victim();
  sh(src, ["update-index", "--add", "--cacheinfo", `160000,${sha},sub`]);
  sh(src, ["commit", "-q", "-m", "gitlink"]);
  sh(src, ["rm", "-q", "--cached", "sub"]);
  const dir = createSuiteClone(src);
  try {
    assert.equal(existsSync(join(dir, "sub")), false);
  } finally {
    removeSuiteClone(dir);
  }
});

test("#1384 the suite clone carries a staged-only modification, not the version HEAD holds", () => {
  const src = victim();
  writeFileSync(join(src, "base.test.mjs"), "export const v = 'head';\n");
  sh(src, ["add", "-A"]);
  sh(src, ["commit", "-q", "-m", "base"]);
  writeFileSync(join(src, "base.test.mjs"), "export const v = 'staged';\n");
  sh(src, ["add", "base.test.mjs"]);
  const dir = createSuiteClone(src);
  try {
    assert.equal(readFileSync(join(dir, "base.test.mjs"), "utf8"), "export const v = 'staged';\n");
  } finally {
    removeSuiteClone(dir);
  }
});

test("#1384 the suite clone copies a staged new file, which a clone command never carries", () => {
  const src = victim();
  writeFileSync(join(src, "newstaged.test.mjs"), "throw");
  sh(src, ["add", "newstaged.test.mjs"]);
  const dir = createSuiteClone(src);
  try {
    assert.equal(readFileSync(join(dir, "newstaged.test.mjs"), "utf8"), "throw");
  } finally {
    removeSuiteClone(dir);
  }
});

test("#1384 a worktree typechange lands as a file, and the clone does not write through a symlinked path", () => {
  const src = victim();
  writeFileSync(join(src, "a.test.mjs"), "export const v = 'target';\n");
  sh(src, ["add", "-A"]);
  sh(src, ["commit", "-q", "-m", "base"]);
  symlinkSync("a.test.mjs", join(src, "link.test.mjs"));
  sh(src, ["add", "-A"]);
  sh(src, ["commit", "-q", "-m", "link"]);
  rmSync(join(src, "link.test.mjs"));
  writeFileSync(join(src, "link.test.mjs"), "export const v = 'worktree';\n");
  const dir = createSuiteClone(src);
  try {
    const link = join(dir, "link.test.mjs");
    assert.equal(lstatSync(link).isSymbolicLink(), false, "the overlay must replace the symlink, not write through it");
    assert.equal(readFileSync(link, "utf8"), "export const v = 'worktree';\n");
    assert.equal(readFileSync(join(dir, "a.test.mjs"), "utf8"), "export const v = 'target';\n", "the symlink target must stay untouched");
  } finally {
    removeSuiteClone(dir);
  }
});

test("the suite clone sits on the root's HEAD commit, stale clones are swept, fixture env is scrubbed", () => {
  const dir = suiteCloneOnce();
  assert.equal(sh(dir, ["rev-parse", "HEAD"]).stdout.trim(), sh(ROOT, ["rev-parse", "HEAD"]).stdout.trim());
  const fixtureRoot = tmp();
  const stale = join(fixtureRoot, "tmp", "suite-clone-fixture");
  mkdirSync(stale, { recursive: true });
  const taken = new Date(CLOCK_MS);
  utimesSync(stale, taken, taken);
  sweepStaleClones(fixtureRoot, CLOCK_MS);
  assert.ok(existsSync(stale));
  sweepStaleClones(fixtureRoot, CLOCK_MS + 2 * 60 * 60 * 1000);
  assert.equal(existsSync(stale), false);
  assert.ok(existsSync(dir), "a sweep of another root never touches this clone");
  const env = cleanFixtureEnv({ GIT_DIR: "x", SUITE_IN_CLONE: "1", KEEP: "y" });
  assert.equal(env.GIT_DIR, undefined);
  assert.equal(env.SUITE_IN_CLONE, "");
  assert.equal(env.KEEP, "y");
});

test("#1578 a hook's GIT_DIR/GIT_WORK_TREE reach neither the suite clone's git nor the suite child, so a linked-worktree push cannot run fixtures against the host repo", async () => {
  const leaked = { GIT_DIR: "/nonexistent/.git", GIT_WORK_TREE: "/nonexistent", GIT_INDEX_FILE: "/nonexistent/index", GIT_COMMON_DIR: "/nonexistent/.git", GIT_CONFIG_COUNT: "0", KEEP: "1" };
  const out = withoutRepoLocation({ ...leaked });
  assert.deepEqual(Object.keys(out).sort(), ["GIT_CONFIG_COUNT", "KEEP"]);
  const probe = 'process.exit(process.env.GIT_DIR || process.env.GIT_WORK_TREE || process.env.GIT_INDEX_FILE || process.env.KEEP !== "1" ? 3 : 0)';
  const driver = `import { runInClone } from ${JSON.stringify(pathToFileURL(join(ROOT, ".github/scripts/suiteclone.mjs")).href)}; process.exit(await runInClone(${JSON.stringify(ROOT)}, ["-e", ${JSON.stringify(probe)}]));`;
  const child = await runCaptured(process.execPath, ["--input-type=module", "-e", driver], { env: { ...process.env, ...leaked } });
  assert.equal(child.status, 0, child.stderr + child.stdout);
});
