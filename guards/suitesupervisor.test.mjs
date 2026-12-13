import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { spawnSync } from "node:child_process";
import { cleanFixtureEnv } from "../.github/scripts/suiteclone.mjs";
import { spawnBackstopMs } from "../harness/lib/spawnbackstop.mjs";

const SCRIPT = resolve(import.meta.dirname, "..", "scripts", "test-parallel.mjs");
const SUPERVISOR = resolve(import.meta.dirname, "..", "scripts", "suite-supervisor.py");

const LEAKER = [
  'import { test } from "node:test";',
  'import { spawn } from "node:child_process";',
  'test("leaves a writer", () => {',
  '  const c = spawn("sh", ["-c", "sleep 30; echo late > $TMPDIR/late.txt"], { detached: true, stdio: "ignore" });',
  "  c.unref();",
  "});",
].join("\n");

const fixture = (files) => {
  const dir = mkdtempSync(join(tmpdir(), "supervisor-fx-"));
  mkdirSync(join(dir, "t"));
  for (const [n, body] of Object.entries(files)) writeFileSync(join(dir, "t", n), body);
  return dir;
};

const run = (dir, base) => {
  const env = cleanFixtureEnv();
  delete env.NODE_TEST_CONTEXT;
  return spawnSync("python3", [SUPERVISOR, process.execPath, SCRIPT, "t/*.test.mjs"], { cwd: dir, env: { ...env, TMPDIR: base, SUITE_IN_CLONE: "1", SUITE_ORPHAN_BASELINE: "" }, encoding: "utf8", timeout: spawnBackstopMs() });
};

test("a shard that leaves a detached writer fails the run naming it, keeps the results and reaps only after the join", () => {
  const dir = fixture({ "a.test.mjs": LEAKER, "b.test.mjs": 'import { test } from "node:test";\ntest("y", () => {});\n' });
  const base = mkdtempSync(join(tmpdir(), "supervisor-base-"));
  try {
    const r = run(dir, base);
    assert.notEqual(r.status, 0, r.stderr);
    const named = r.stderr.match(/ORPHAN pid=(\d+) start=\d+ parent=\S+ test=\S+\/t\/a\.test\.mjs cmd=sleep 30/);
    assert.ok(named, r.stderr);
    assert.throws(() => process.kill(Number(named[1]), 0), /ESRCH/, "the named writer was not killed");
    assert.match(r.stdout, /^ok 1 - leaves a writer$/m);
    assert.match(r.stdout, /^ok 1 - y$/m);
    assert.deepEqual(readdirSync(base), []);
  } finally {
    rmSync(dir, { recursive: true, force: true });
    rmSync(base, { recursive: true, force: true });
  }
});

test("a clean run passes and leaves no entry behind", () => {
  const dir = fixture({ "a.test.mjs": 'import { test } from "node:test";\ntest("x", () => {});\n', "b.test.mjs": 'import { test } from "node:test";\ntest("y", () => {});\n' });
  const base = mkdtempSync(join(tmpdir(), "supervisor-base-"));
  try {
    const r = run(dir, base);
    assert.equal(r.status, 0, r.stderr);
    assert.doesNotMatch(r.stderr, /ORPHAN/);
    assert.deepEqual(readdirSync(base), []);
  } finally {
    rmSync(dir, { recursive: true, force: true });
    rmSync(base, { recursive: true, force: true });
  }
});

const orphanScript = (dir, count, { bare = false } = {}) => {
  const stamps = Array.from({ length: count }, (_, i) => join(dir, `orphan-${i}.pid`));
  const starts = stamps.map((f) => `(${bare ? "env -i " : ""}sleep 30 & echo $! > "${f}")`);
  const unwritten = stamps.map((f) => `[ ! -s "${f}" ]`).join(" || ");
  return [...starts, `i=0; while [ "$i" -lt 2500 ] && { ${unwritten}; }; do sleep 0.02; i=$((i + 1)); done`, "exit 0"].join("; ");
};

test("the supervisor keeps the runner's exit status, not the last reaped process's", () => {
  const dir = mkdtempSync(join(tmpdir(), "supervisor-status-"));
  try {
    const r = spawnSync("python3", [SUPERVISOR, "sh", "-c", orphanScript(dir, 1).replace(/exit 0$/, "exit 7")], { encoding: "utf8", timeout: spawnBackstopMs(), env: { ...process.env, SUITE_ORPHAN_BASELINE: "" } });
    assert.equal(r.status, 7);
    assert.match(r.stderr, /ORPHAN pid=\d+/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the supervisor deletes a registered dir only after every descendant is gone", () => {
  const base = mkdtempSync(join(tmpdir(), "supervisor-reap-"));
  const probe = join(base, "dir");
  try {
    const script = `mkdir ${probe}; echo ${probe} >> "$SUITE_SUPERVISOR_MANIFEST"; exit 0`;
    const r = spawnSync("python3", [SUPERVISOR, "sh", "-c", script], { encoding: "utf8", timeout: spawnBackstopMs() });
    assert.equal(r.status, 0, r.stderr);
    assert.equal(existsSync(probe), false);
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});

test("without python3 the runner refuses, and the opt-out labels the run unsupervised", () => {
  const dir = fixture({ "a.test.mjs": 'import { test } from "node:test";\ntest("x", () => {});\n', "b.test.mjs": 'import { test } from "node:test";\ntest("y", () => {});\n' });
  try {
    const env = { ...cleanFixtureEnv(), PATH: "", SUITE_IN_CLONE: "1" };
    delete env.NODE_TEST_CONTEXT;
    const refused = spawnSync(process.execPath, [SCRIPT, "t/*.test.mjs"], { cwd: dir, env, encoding: "utf8", timeout: spawnBackstopMs() });
    assert.equal(refused.status, 3);
    assert.match(refused.stderr, /refusing to run the suite without a process supervisor/);
    const optOut = spawnSync(process.execPath, [SCRIPT, "t/*.test.mjs"], { cwd: dir, env: { ...env, SUITE_UNSUPERVISED: "1" }, encoding: "utf8", timeout: spawnBackstopMs() });
    assert.equal(optOut.status, 0, optOut.stderr);
    assert.match(optOut.stderr, /UNSUPERVISED run/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("an orphan owned by a baselined test is named but does not fail the run; an unlisted owner does", () => {
  const base = mkdtempSync(join(tmpdir(), "supervisor-baseline-"));
  try {
    const list = join(base, "baseline.txt");
    writeFileSync(list, "guards/known.test.mjs\n");
    const go = (owner) => spawnSync("python3", [SUPERVISOR, "sh", "-c", orphanScript(base, 1)], { encoding: "utf8", timeout: spawnBackstopMs(), env: { ...process.env, SUITE_ORPHAN_BASELINE: list, SUITE_TEST_FILE: owner } });
    const known = go("/clone/guards/known.test.mjs");
    assert.equal(known.status, 0, known.stderr);
    assert.match(known.stderr, /KNOWN-ORPHAN/);
    const unknown = go("/clone/guards/other.test.mjs");
    assert.equal(unknown.status, 1);
    assert.doesNotMatch(unknown.stderr, /KNOWN-ORPHAN/);
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});

test("canary: a run with the orphan check disabled fails, so a silenced check cannot pass green", () => {
  const r = spawnSync("python3", [SUPERVISOR, "true"], { encoding: "utf8", timeout: spawnBackstopMs(), env: { ...process.env, SUITE_ORPHAN_CHECK: "off" } });
  assert.equal(r.status, 5);
  assert.match(r.stderr, /orphan check DISABLED/);
  const on = spawnSync("python3", [SUPERVISOR, "true"], { encoding: "utf8", timeout: spawnBackstopMs(), env: { ...process.env, SUITE_ORPHAN_CHECK: "" } });
  assert.equal(on.status, 0, on.stderr);
});

test("a command that cannot be run fails the run with a code that is neither a pass nor a skip, and leaves no manifest", () => {
  const base = mkdtempSync(join(tmpdir(), "supervisor-norunner-"));
  try {
    const r = spawnSync("python3", [SUPERVISOR, "no-such-runner-command"], { encoding: "utf8", timeout: spawnBackstopMs(), env: { ...process.env, TMPDIR: base, SUITE_ORPHAN_BASELINE: "" } });
    assert.equal(r.status, 127, r.stderr);
    assert.match(r.stderr, /suite-supervisor: cannot run no-such-runner-command/);
    assert.deepEqual(readdirSync(base), []);
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});

const pollWhile = (cond, tries, step = 0.02) => `i=0; while [ "$i" -lt ${tries} ] && ${cond}; do sleep ${step}; i=$((i + 1)); done`;

test("an orphan with no environment and no live parent is attributed to the one test alive when it started", () => {
  const base = mkdtempSync(join(tmpdir(), "supervisor-sole-"));
  const stamp = join(base, "orphan.pid");
  const env = { ...process.env, SUITE_ORPHAN_BASELINE: "", SUITE_TEST_FILE: "/clone/guards/sole.test.mjs" };
  const alive = `kill -0 "$(cat "${stamp}")" 2>/dev/null`;
  const pidWritten = pollWhile(`[ ! -s "${stamp}" ]`, 250);
  const sweepHold = pollWhile(alive, 10, 0.05);
  const cmd = [`env -i sleep 5 & echo $! > "${stamp}"`, pidWritten, sweepHold, "exit 0"].join("; ");
  try {
    const r = spawnSync("python3", [SUPERVISOR, "sh", "-c", cmd], { encoding: "utf8", timeout: spawnBackstopMs(), env });
    assert.match(r.stderr, /ORPHAN pid=\d+ .*test=\/clone\/guards\/sole\.test\.mjs/, r.stderr);
  } finally {
    const orphan = Number(readFileSync(stamp, "utf8").trim());
    if (Number.isInteger(orphan) && orphan > 0) {
      try { process.kill(orphan, "SIGKILL"); } catch {}
    }
    rmSync(base, { recursive: true, force: true });
  }
});

test("a run reports every baseline entry that produced no orphan and still exits by the orphans alone", () => {
  const base = mkdtempSync(join(tmpdir(), "supervisor-unused-"));
  try {
    const list = join(base, "baseline.txt");
    writeFileSync(list, "guards/known.test.mjs\nguards/unused.test.mjs\n*anonymous* max=5\n");
    const env = { ...process.env, SUITE_ORPHAN_BASELINE: list, SUITE_TEST_FILE: "/clone/guards/known.test.mjs" };
    const r = spawnSync("python3", [SUPERVISOR, "sh", "-c", orphanScript(base, 1)], { encoding: "utf8", timeout: spawnBackstopMs(), env });
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stderr, /suite-supervisor: baseline entry guards\/unused\.test\.mjs produced no orphan this run/);
    assert.doesNotMatch(r.stderr, /baseline entry guards\/known\.test\.mjs produced no orphan/);
    const idle = spawnSync("python3", [SUPERVISOR, "true"], { encoding: "utf8", timeout: spawnBackstopMs(), env });
    assert.equal(idle.status, 0, idle.stderr);
    assert.match(idle.stderr, /baseline entry guards\/known\.test\.mjs produced no orphan this run/);
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});

test("unattributed orphans are tolerated up to the baseline ceiling and the first one over it fails the run", () => {
  const base = mkdtempSync(join(tmpdir(), "supervisor-ceiling-"));
  try {
    const go = (max) => {
      const list = join(base, `ceiling-${max}.txt`);
      mkdirSync(join(base, `n${max}`));
      writeFileSync(list, `*anonymous* max=${max}\n`);
      const env = { ...process.env, SUITE_ORPHAN_BASELINE: list };
      delete env.SUITE_TEST_FILE;
      return spawnSync("python3", [SUPERVISOR, "sh", "-c", orphanScript(join(base, `n${max}`), 2, { bare: true })], { encoding: "utf8", timeout: spawnBackstopMs(), env });
    };
    const within = go(2);
    assert.equal(within.status, 0, within.stderr);
    assert.match(within.stderr, /2 unattributed orphans, ceiling 2/);
    const over = go(1);
    assert.equal(over.status, 1, over.stderr);
    assert.match(over.stderr, /2 unattributed orphans, ceiling 1/);
    assert.equal((over.stderr.match(/KNOWN-ORPHAN/g) ?? []).length, 1);
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});

const ZOMBIE_PARENT = [
  "import os, time",
  "pid = os.fork()",
  "if pid == 0:",
  "    os._exit(0)",
  "time.sleep(0.5)",
  "os._exit(0)",
].join("\n");

test("a descendant that exited before the sweep saw it is reaped, never failed as a leak", () => {
  const env = { ...cleanFixtureEnv(), SUITE_ORPHAN_BASELINE: "" };
  const r = spawnSync("python3", [SUPERVISOR, "python3", "-c", ZOMBIE_PARENT], { encoding: "utf8", timeout: spawnBackstopMs(), env });
  assert.equal(r.status, 0, r.stderr);
  assert.doesNotMatch(r.stderr, /ORPHAN/);
});
