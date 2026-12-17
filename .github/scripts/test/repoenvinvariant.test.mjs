import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { drift, driftRefusal, enforceBare, repoSnapshot } from "../domainslib/repodrift.mjs";
import { childEnv } from "../domainslib/child.mjs";
import { cleanFixtureEnv, repoLocationKeys } from "../suiteclone.mjs";
import { spawnBackstopMs } from "../../../harness/lib/spawnbackstop.mjs";
const ROOT = join(import.meta.dirname, "..", "..", "..");
const read = (file) => readFileSync(file, "utf8");
const sh = (cwd, args) => spawnSync("git", args, { cwd, encoding: "utf8" });
const held = [];

const tree = (init = true) => {
  const dir = mkdtempSync(join(tmpdir(), "repoenv-invariant-"));
  held.push(dir);
  if (init) assert.equal(sh(dir, ["init", "-q"]).status, 0, `the fixture in ${dir} is a repository the assertions below measure, and init failing leaves a directory that is not one — every case would then read as the not-a-repository branch instead of the case it names`);
  return dir;
};
const isBare = (dir) => sh(dir, ["rev-parse", "--is-bare-repository"]).stdout.trim();
const bareTree = () => {
  const dir = mkdtempSync(join(tmpdir(), "repoenv-bare-"));
  held.push(dir);
  assert.equal(sh(dir, ["init", "-q", "--bare"]).status, 0, `the bare fixture in ${dir} is the state this file's repair leg needs, and a directory that is not a repository answers no bare check at all`);
  return dir;
};
const suite = (cwd, args) => spawnSync("git", ["-c", "user.email=suite@example.invalid", "-c", "user.name=suite", ...args], { cwd, encoding: "utf8", env: cleanFixtureEnv() });
const COMMIT = ["-c", "user.email=suite@example.invalid", "-c", "user.name=suite", "commit", "-q", "--allow-empty", "-m", "the suite wrote to the tree"];
const SUITE_HEAD = `import { test } from "node:test";
import { spawnSync } from "node:child_process";
`;
const SUITE_COMMITS = `${SUITE_HEAD}test("the suite commits in the tree it ran in", () => {
  const r = spawnSync("git", ${JSON.stringify(COMMIT)}, { cwd: process.cwd(), encoding: "utf8" });
  if (r.status !== 0) throw new Error(r.stderr);
});
`;
const SUITE_INITS_A_REPO = `${SUITE_HEAD}const steps = ${JSON.stringify([["init", "-q"], COMMIT])};
test("the suite turns the tree it ran in into a repository", () => {
  for (const argv of steps) {
    const r = spawnSync("git", argv, { cwd: process.cwd(), encoding: "utf8" });
    if (r.status !== 0) throw new Error(r.stderr);
  }
});
`;
const driftTree = () => {
  const dir = tree();
  const step = (args) => assert.equal(suite(dir, args).status, 0, `the fixture is a repository the run can diff against, and git ${args.join(" ")} failing leaves a tree the planner reads as carrying no change at all`);
  step(["commit", "-q", "--allow-empty", "-m", "base"]);
  const branch = sh(dir, ["rev-parse", "--abbrev-ref", "HEAD"]).stdout.trim();
  assert.notEqual(branch, "HEAD", "the fixture's base branch is unborn, so there is no ref for the run to diff against and the planner refuses before the suite runs");
  const base = sh(dir, ["rev-parse", "HEAD"]).stdout.trim();
  step(["checkout", "-q", "-B", "main"]);
  mkdirSync(join(dir, "test"), { recursive: true });
  writeFileSync(join(dir, "app.mjs"), "export const app = true;\n");
  writeFileSync(join(dir, "domains.json"), `${JSON.stringify({ domains: [{ name: "app", purpose: "a domain whose suite commits in the tree it ran in", paths: ["app.mjs", "domains.json", "test/"], suite: [{ command: "node --test test/*.test.mjs", tap: true, bite: false }], requires: [] }], globalTriggers: [".github"], contractSuites: [{ path: "test/pin.test.mjs", because: "a pin the runner must not skip" }] }, null, 2)}\n`);
  writeFileSync(join(dir, "test", "pin.test.mjs"), "import { test } from 'node:test';\ntest('pin', () => {});\n");
  writeFileSync(join(dir, "test", "repodrift.test.mjs"), SUITE_COMMITS);
  step(["add", "-A"]);
  step(["commit", "-q", "-m", "fixture"]);
  return { dir, base };
};

test.after(() => {
  for (const dir of held) rmSync(dir, { recursive: true, force: true });
});

test("a working tree the suite may run in answers nothing to repair", () => {
  assert.equal(enforceBare(tree()), null, "a repository that is not bare is left alone, and a repair line here would make every run print a finding for a healthy tree and refuse over it");
});

test("a bare tree is set back to false and named", () => {
  const dir = bareTree();
  assert.equal(isBare(dir), "true", "the fixture is bare by birth rather than flipped here, because flipping a repository's core.bare is the one write that leaves every later run in a tree that has no repository — and a fixture that runs under a leaked location flips the tree running the suite");
  const note = enforceBare(dir);
  assert.equal(typeof note, "string", "a bare tree is the one state in this file a run must not carry on through, and enforceBare returned nothing for it — the next run reads the repository as missing");
  assert.match(note, /core\.bare=true/, "the report names the key that was wrong, and a reader of the log otherwise has no way to tell what the run repaired");
  assert.equal(isBare(dir), "false", "the repair has to land in the fixture's own config, because the whole point is that the repository is usable to whatever runs here next");
});

test("#2128 the bare report carries the shared config's own mtime, read before the repair overwrites it", () => {
  const dir = bareTree();
  assert.equal(isBare(dir), "true", "the fixture is bare by birth, which is the only state in which enforceBare writes anything");
  const conf = join(dir, sh(dir, ["rev-parse", "--git-path", "config"]).stdout.trim());
  const taken = new Date(1_700_000_000_000);
  utimesSync(conf, taken, taken);
  const note = enforceBare(dir);
  assert.equal(typeof note, "string", "a bare tree is repaired, and a repair that reports nothing leaves the operator with a fixed tree and no record of what it found");
  assert.match(note, new RegExp(taken.toISOString()), "the repair rewrites the very file the mtime names, so a report taken after it carries the repair's timestamp and says nothing about when the flip happened");
  assert.notEqual(statSync(conf).mtimeMs, taken.getTime(), "the repair does write the config, which is what makes the stamp above evidence of the ordering rather than of an unchanged file");
  assert.match(note, /worktrees sharing that config/, "the census is who else reads and writes this shared config, and it is the only attribution the detector can offer");
});

test("a directory that is not a repository is left to the suite to complain about", () => {
  assert.equal(enforceBare(tree(false)), null, "a fixture directory outside any repository reaches test-parallel as its working directory, and refusing there would break every test that runs the shard builder in a scratch tree");
});

test("#2128 a census git refused to answer says so instead of counting zero neighbours", () => {
  const dir = tree(false);
  assert.equal(sh(dir, ["rev-parse", "--git-path", "config"]).status, 128, "the case below needs a directory git answers nothing for; a TMPDIR that resolves inside a repository would make git name a config and the census would list real worktrees");
  const before = repoSnapshot(dir);
  const after = repoSnapshot(dir);
  assert.deepEqual(drift(before, after), [], "a directory git will not answer for reads the same on both sides, so the case reaches the refusal rather than tripping the change list first");
  const text = driftRefusal([], before, after);
  assert.match(text, /the worktree census could not be read/, "a census git refused to answer has to read as unknown: the operator reads a count as a fact about the repository, and a claim that no neighbour shares this config is the one reassurance this report must never invent");
  assert.equal(/worktrees sharing that config \(0\)/.test(text), false, "the zero is the false reassurance in its printed form");
});

test("an unanswerable git is not read as a healthy tree", () => {
  const dir = tree();
  rmSync(join(dir, ".git"), { recursive: true, force: true });
  assert.throws(
    () => enforceBare(join(dir, "no", "such", "directory")),
    /git rev-parse/,
    "a git that cannot answer is a broken environment, and enforceBare would otherwise take its silence for a tree that needs no repair",
  );
});

test("both executors hold the invariant before they measure the tree", () => {
  for (const file of [join(ROOT, ".github", "scripts", "domains.mjs"), join(ROOT, "scripts", "test-parallel.mjs")]) {
    const source = read(file);
    const guard = source.indexOf("enforceBare(");
    const measured = source.indexOf("repoSnapshot(");
    assert.ok(guard > -1, `${file} no longer holds the core.bare invariant, and a tree left bare by another writer is measured as unchanged and reported as a clean run`);
    assert.ok(guard < measured, `${file} measures the repository before it enforces the invariant, so a tree already bare reads as bare -> bare and no drift is reported for it`);
  }
});

test("the environment handed to a domain child carries no git location", () => {
  const env = childEnv(false, "npm run typecheck", { GIT_DIR: "/elsewhere/.git", GIT_WORK_TREE: "/elsewhere", GIT_INDEX_FILE: "/elsewhere/index", GIT_SSL_CAINFO: "/ca.pem" });
  for (const key of ["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE"]) {
    assert.ok(!(key in env), `a domain child inherits ${key} from the runner, which got it from the hook that pushed: a fixture's git would resolve to the tree running the suite and write its repository settings there`);
  }
  assert.equal(env.GIT_SSL_CAINFO, "/ca.pem", "the scrub is about where a command resolves, and dropping the CA bundle takes the suite's TLS with it");
});

test("a gate step runs its tests without the repository the hook handed it", () => {
  const source = read(join(ROOT, ".github", "scripts", "verifylocallib", "steps.sh"));
  const invocations = source.split("\n").map((line, i) => ({ line, at: i + 1 })).filter(({ line }) => /(^|\s)node\s+--test(\s|$)/.test(line));
  assert.ok(invocations.length > 0, "steps.sh no longer runs node --test at all, and this case has nothing left to protect");
  for (const { line, at } of invocations) {
    assert.match(line, /node_test_without_repo\s+node\s+--test/, `verify-local step at steps.sh:${at} runs \`${line.trim()}\` in the shell git started the hook from, so every guard in it resolves its repository to the tree running the gate and writes its repository settings there`);
  }
});

test("the gate step's scrub strips every location key the suite strips", () => {
  const helper = read(join(ROOT, ".github", "scripts", "verifylocallib", "tools.sh"));
  const body = /node_test_without_repo\(\)\s*\{([\s\S]*?)\n\}/.exec(helper);
  assert.ok(body, "tools.sh no longer defines node_test_without_repo, so the gate step's scrub runs nothing and its tests inherit the hook's repository");
  assert.match(body[1], /REPO_LOCATION_SCRUB/, "the gate step's scrub runs env with the -u list repo_location_scrub built from the one file every other scrub reads, so a key that list gained and this one leaves behind is no longer possible");
  for (const key of repoLocationKeys()) {
    assert.ok(key.startsWith("GIT_"), `${key} is not a git location key, and a list that carries one scrubs an unrelated variable out of every step`);
  }
});

test("the solo re-run of one flaky file carries no git location either", () => {
  const source = read(join(ROOT, ".github", "scripts", "suite-solo.mjs"));
  assert.match(source, /withoutRepoLocation\(env\)/, "runSolo spawns node --test on one file with the runner's environment, and a hook that pushed carries its own repository in it: the re-run would write the tree it is supposed to be measuring");
});

test("the one writer of core.bare aims its git at its own fixture", () => {
  const source = read(join(ROOT, "guards", "gitenvguard.test.mjs"));
  const helper = /const sh = \(cwd, argv\) => spawnSync\("git"[^;]*;/.exec(source);
  assert.ok(helper, "gitenvguard.test.mjs no longer defines the git helper this case pins, and the writer it protects is unaccounted for");
  assert.match(helper[0], /env: SH_ENV/, "every git this file runs resolves by cwd alone, because a run killed between two writes leaves whatever repository the ambient GIT_DIR names in that state for every task sharing it");
  assert.match(source, /const SH_ENV = withoutRepoLocation\(\);/, "the helper's environment must be built from the same list every other scrub reads, or a key that list gained keeps drawing the write back at the tree running the gate");
});

test("a run with no git on its PATH reports no bare tree instead of crashing", () => {
  const dir = tree();
  const child = spawnSync(
    process.execPath,
    ["--input-type=module", "-e", `const { enforceBare } = await import(${JSON.stringify(join(ROOT, ".github", "scripts", "domainslib", "repodrift.mjs"))}); process.stdout.write(String(enforceBare(${JSON.stringify(dir)})));`],
    { env: { PATH: "" }, encoding: "utf8" },
  );
  assert.equal(child.status, 0, `a run whose PATH is empty — no tool on it resolves, git included — exits ${child.status} on the bare check: ${child.stderr.trim()}`);
  assert.equal(child.stdout.trim(), "null", "with no git to ask, the check owes the run its real failure — the refusal, or the unsupervised label — not a second error about a repository it never measured");
});

test("the drift check measures the tree it is handed, not the repository the hook named", () => {
  const source = read(join(ROOT, ".github", "scripts", "domainslib", "repodrift.mjs"));
  assert.match(source, /const GIT_ENV = withoutRepoLocation\(\);/, "the drift check reads and repairs through git, and a GIT_DIR in its own environment outranks the cwd every call is given");
  for (const line of source.split("\n").filter((l) => l.includes("spawnSync("))) {
    assert.match(line, /env: GIT_ENV/, `repodrift spawns git as \`${line.trim()}\`, so a run started from a hook measures and repairs the repository the hook carried instead of the tree named in the argument — the tree it measured stays bare and the leaked one is the one it touches`);
  }
});

test("#2128 a tree whose config cannot be statted carries no stamp instead of failing the run", () => {
  const dir = tree();
  rmSync(join(dir, ".git", "config"), { force: true });
  assert.equal(sh(dir, ["rev-parse", "--git-path", "config"]).status, 0, "this case needs git to still name a config after the file is gone; a tree git answers nothing for takes the census branch below instead of the mtime branch here");
  const before = repoSnapshot(dir);
  const after = repoSnapshot(dir);
  assert.equal(before.written, "", "a config that cannot be statted owes the snapshot no stamp: the drift check is what reports damage, and a snapshot that throws turns an unreadable mtime into a crash before any refusal is printed");
  const text = driftRefusal([], before, after);
  assert.match(text, /was last written unreadable/, "the stamp line has to say the stamp is missing, because a blank there reads as a config written at the epoch");
  assert.match(text, /could not be read at the end of the window/, "the verdict names the side of the window nobody measured; moved or unmoved would be a claim about a file this run never statted");
});

test("#2128 the runner writes the drift refusal into the log the run owns", () => {
  const { dir, base } = driftTree();
  const log = join(dir, "run.log");
  const r = spawnSync(process.execPath, [join(ROOT, ".github", "scripts", "domains.mjs"), "run", "--base", base, "--log", log], { cwd: dir, env: cleanFixtureEnv(), encoding: "utf8", timeout: spawnBackstopMs() });
  assert.equal(r.status, 1, `a run whose suite rewrote the tree is refused, and it exited ${r.status}: ${r.stderr.trim()}`);
  assert.ok(existsSync(log), `the run left no log at ${log}, so the case below cannot tell a refusal that was recorded from one that only reached a terminal`);
  const logged = read(log);
  assert.match(logged, /repodrift: the repo this run ran in changed/, `the refusal never reached the run's own log, which is the whole of the ticket: a refusal that exists only on a terminal cannot be re-read after the run`);
  assert.match(logged, /window: \S+ \.\. \S+/, "the log has to carry the window the drift was measured over, because that is the part a terminal-only refusal takes with it");
  assert.match(logged, /worktrees sharing that config/, "the log has to carry the census too, since the reader of the log is the only reader the ticket describes");
});

test("#2128 the shard builder reports the drift it measured, not only that the tree moved", () => {
  const dir = tree(false);
  mkdirSync(join(dir, "test"));
  writeFileSync(join(dir, "test", "repodrift.test.mjs"), SUITE_INITS_A_REPO);
  const env = cleanFixtureEnv();
  delete env.NODE_TEST_CONTEXT;
  const r = spawnSync(process.execPath, [join(ROOT, "scripts", "test-parallel.mjs"), "test/*.test.mjs"], { cwd: dir, env, encoding: "utf8", timeout: spawnBackstopMs() });
  assert.equal(r.status, 1, `a shard run that turned its own tree into a repository is refused, and it exited ${r.status}: ${r.stderr.trim()}`);
  assert.match(r.stderr, /repodrift: the repo this run ran in changed/, "the shard builder's refusal is the second runner the ticket names, and it still prints nothing at all here");
  assert.match(r.stderr, /window: \S+ \.\. \S+/, "the builder owes the operator the window it measured, which is what makes the refusal re-readable after the run");
  assert.match(r.stderr, /was unreadable at the start of the window/, "a tree that was not a repository when the run started has no stamp to compare, and the report has to say so rather than imply the config was written at the epoch");
});
