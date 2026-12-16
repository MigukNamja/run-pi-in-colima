import { test } from "node:test";
import { makeFixtureTree } from "../harness/lib/fixturetree.mjs";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative, resolve } from "node:path";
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

const run = (dir, base) => {
  const env = cleanFixtureEnv();
  delete env.NODE_TEST_CONTEXT;
  return spawnSync("python3", [SUPERVISOR, process.execPath, SCRIPT, "t/*.test.mjs"], { cwd: dir, env: { ...env, TMPDIR: base, SUITE_IN_CLONE: "1", SUITE_ORPHAN_BASELINE: "" }, encoding: "utf8", timeout: spawnBackstopMs() });
};

const NO_SUBREAPER = process.platform !== "linux" &&
  "this platform has no subreaper hand-off, and a detached writer's parent outlives it by about a millisecond, so a 50 ms sweep cannot see it";

test("a shard that leaves a detached writer fails the run naming it, keeps the results and reaps only after the join", { skip: NO_SUBREAPER }, () => {
  const dir = makeFixtureTree("supervisor-fx-", "t", { "a.test.mjs": LEAKER, "b.test.mjs": 'import { test } from "node:test";\ntest("y", () => {});\n' });
  const base = mkdtempSync(join(tmpdir(), "supervisor-base-"));
  try {
    const r = run(dir, base);
    assert.notEqual(r.status, 0, r.stderr);
    const named = r.stderr.match(/ORPHAN pid=(\d+) start=\d+ parent=\S+ test=\S+\/t\/a\.test\.mjs by=parentage cmd=sleep 30/);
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
  const dir = makeFixtureTree("supervisor-fx-", "t", { "a.test.mjs": 'import { test } from "node:test";\ntest("x", () => {});\n', "b.test.mjs": 'import { test } from "node:test";\ntest("y", () => {});\n' });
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

const nodeRunner = (script, holdMs = 0) => [process.execPath, "-e",
  `const s = require("child_process").spawnSync("sh", ["-c", ${JSON.stringify(script)}], { stdio: "inherit" });
   const code = s.status === null ? 0 : s.status;
   ` + (holdMs ? `setTimeout(() => process.exit(code), ${holdMs});` : "process.exit(code);")];

const OWNER_ENTRY = relative(resolve(import.meta.dirname, ".."), import.meta.filename);

test("the supervisor keeps the runner's exit status, not the last reaped process's", () => {
  const dir = mkdtempSync(join(tmpdir(), "supervisor-status-"));
  try {
    const list = join(dir, "baseline.txt");
    writeFileSync(list, `*anonymous* max=1\n${OWNER_ENTRY}\n`);
    const r = spawnSync("python3", [SUPERVISOR, "sh", "-c", orphanScript(dir, 1).replace(/exit 0$/, "exit 7")], { encoding: "utf8", timeout: spawnBackstopMs(), env: { ...process.env, SUITE_ORPHAN_BASELINE: list } });
    assert.equal(r.status, 7);
    assert.match(r.stderr, /KNOWN-ORPHAN/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the supervisor deletes a registered dir only after every descendant is gone", () => {
  const base = mkdtempSync(join(tmpdir(), "supervisor-reap-"));
  try {
    const probe = join(base, "dir");
    const script = `mkdir ${probe}; echo ${probe} >> "$SUITE_SUPERVISOR_MANIFEST"; exit 0`;
    const r = spawnSync("python3", [SUPERVISOR, "sh", "-c", script], { encoding: "utf8", timeout: spawnBackstopMs() });
    assert.equal(r.status, 0, r.stderr);
    assert.equal(existsSync(probe), false);
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});

const SUPERVISOR_BIN = "python3";

const toolchainDir = () => {
  const dir = mkdtempSync(join(tmpdir(), "supervisor-toolchain-"));
  const linked = new Set([SUPERVISOR_BIN]);
  for (const root of (process.env.PATH ?? "").split(":").filter((d) => d !== "")) {
    let names = [];
    try { names = readdirSync(root); } catch { continue; }
    for (const name of names) {
      if (linked.has(name)) continue;
      linked.add(name);
      symlinkSync(join(root, name), join(dir, name));
    }
  }
  return dir;
};

test("without python3 the runner refuses, and the opt-out labels the run unsupervised", () => {
  const dir = makeFixtureTree("supervisor-fx-", "t", { "a.test.mjs": 'import { test } from "node:test";\ntest("x", () => {});\n', "b.test.mjs": 'import { test } from "node:test";\ntest("y", () => {});\n' });
  const bin = toolchainDir();
  const slots = mkdtempSync(join(tmpdir(), "supervisor-slotdir-"));
  try {
    const env = { ...cleanFixtureEnv(), PATH: bin, SUITE_IN_CLONE: "1", CEZAR_SLOT_DIR: slots };
    delete env.NODE_TEST_CONTEXT;
    const refused = spawnSync(process.execPath, [SCRIPT, "t/*.test.mjs"], { cwd: dir, env, encoding: "utf8", timeout: spawnBackstopMs() });
    assert.equal(refused.status, 3);
    assert.match(refused.stderr, /refusing to run the suite without a process supervisor/);
    const optOut = spawnSync(process.execPath, [SCRIPT, "t/*.test.mjs"], { cwd: dir, env: { ...env, SUITE_UNSUPERVISED: "1" }, encoding: "utf8", timeout: spawnBackstopMs() });
    assert.equal(optOut.status, 0, optOut.stderr);
    assert.match(optOut.stderr, /UNSUPERVISED run/);
    assert.doesNotMatch(optOut.stderr, /running without/, `the opt-out run answered ${JSON.stringify(optOut.status)} and skipped the slot — no bash on this fixture's PATH, or no readable slot library or writable slot directory — so it proved nothing about the supervised path it stands in for`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
    rmSync(bin, { recursive: true, force: true });
    rmSync(slots, { recursive: true, force: true });
  }
});

test("an orphan owned by a baselined test is named but does not fail the run; an unlisted owner does", () => {
  const base = mkdtempSync(join(tmpdir(), "supervisor-baseline-"));
  try {
    const list = join(base, "baseline.txt");
    writeFileSync(list, "guards/known.test.mjs\n");
    const go = (owner) => spawnSync("python3", [SUPERVISOR, ...nodeRunner(orphanScript(base, 1), 1000)], { encoding: "utf8", timeout: spawnBackstopMs(), env: { ...process.env, SUITE_ORPHAN_BASELINE: list, SUITE_TEST_FILE: owner } });
    const known = go("/clone/guards/known.test.mjs");
    assert.equal(known.status, 0, known.stderr);
    assert.match(known.stderr, /KNOWN-ORPHAN/);
    const unknown = go("/clone/guards/other.test.mjs");
    assert.equal(unknown.status, 6);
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
  try {
    const env = { ...process.env, SUITE_ORPHAN_BASELINE: "" };
    delete env.SUITE_TEST_FILE;
    const pidWritten = pollWhile(`[ ! -s "${stamp}" ]`, 250);
    const orphanPending = `{ [ ! -s "$1" ] || kill -0 "$(cat "$1")" 2>/dev/null; }`;
    const ownerWindow = `env SUITE_TEST_FILE=/clone/guards/sole.test.mjs sh -c '${pollWhile(orphanPending, 250)}' sh ${JSON.stringify(stamp)} & window=$!`;
    const cmd = [ownerWindow, `( env -i sleep 5 & echo $! > "${stamp}" )`, pidWritten, "wait $window", "exit 0"].join("; ");
    const r = spawnSync("python3", [SUPERVISOR, ...nodeRunner(cmd)], { encoding: "utf8", timeout: spawnBackstopMs(), env });
    assert.match(r.stderr, /ORPHAN pid=\d+ .*test=\/clone\/guards\/sole\.test\.mjs by=window/, r.stderr);
  } finally {
    const orphan = Number(readFileSync(stamp, "utf8").trim());
    if (Number.isInteger(orphan) && orphan > 0) {
      try {
        process.kill(orphan, "SIGKILL");
      } catch (error) {
        assert.equal(error.code, "ESRCH", `killing the recorded orphan ${orphan} failed for a reason other than it being already gone, and this cleanup swallows it — a live process the sweep could not signal is left running against the host`);
      }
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
    const r = spawnSync("python3", [SUPERVISOR, ...nodeRunner(orphanScript(base, 1), 1000)], { encoding: "utf8", timeout: spawnBackstopMs(), env });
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
    assert.equal(over.status, 6, over.stderr);
    assert.match(over.stderr, /2 unattributed orphans, ceiling 1/);
    assert.equal((over.stderr.match(/KNOWN-ORPHAN/g) ?? []).length, 1);
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});

const supervised = (cmd, env = {}) => spawnSync("python3", [SUPERVISOR, "sh", "-c", cmd], { encoding: "utf8", timeout: spawnBackstopMs(), env: { ...process.env, SUITE_ORPHAN_BASELINE: "", ...env } });

const DETACHED_LEAKER = 'import { spawn } from "node:child_process";\nimport { test } from "node:test";\n\ntest("leaks", () => {\n  spawn("sh", ["-c", "exec sleep 30"], { detached: true, stdio: "ignore" }).unref();\n});\n';

test("#2021: green tests that leaked a process exit 6, red tests exit 1, both together exit 8, and none is a code the gate reads as a pass or a skip", () => {
  const base = mkdtempSync(join(tmpdir(), "supervisor-codes-"));
  try {
    const leaked = supervised(orphanScript(base, 1));
    assert.equal(leaked.status, 6, leaked.stderr);
    const red = supervised("exit 1");
    assert.equal(red.status, 1, red.stderr);
    const both = supervised(orphanScript(base, 1).replace(/exit 0$/, "exit 1"));
    assert.equal(both.status, 8, both.stderr);
    assert.match(both.stderr, /suite-supervisor: exit 8 — the run was already not green and (?:this process|these processes) leaked: pid=\d+ test=\S+ by=\S+ cmd=.+\n$/, both.stderr);
    for (const r of [leaked, both]) assert.ok(![0, 3, 4].includes(r.status), `the suite step and the verify mirror read 0 as a pass and 3 and 4 as a skip, so a leak must be none of them: ${r.stderr}`);
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});

test("#2021: the last line names every leaked process by pid, test path and command, so a red exit needs no grep", { skip: NO_SUBREAPER }, () => {
  const dir = makeFixtureTree("supervisor-fx-", "t", { "a.test.mjs": DETACHED_LEAKER });
  const base = mkdtempSync(join(tmpdir(), "supervisor-named-"));
  try {
    const r = run(dir, base);
    const named = [...r.stderr.matchAll(/ORPHAN pid=(\d+) start=\d+ parent=\S+(?: test=(\S+) by=(\S+))? cmd=(.*) reparented to the supervisor\n/g)];
    assert.ok(named.length > 0, r.stderr);
    const leaks = named.map((m) => `pid=${m[1]} test=${m[2] ?? "(unattributed)"} by=${m[3] ?? "none"} cmd=${m[4]}`).join("; ");
    assert.equal(r.stderr.trimEnd().split("\n").at(-1), `suite-supervisor: exit 6 — the tests passed and ${named.length === 1 ? "this process" : "these processes"} leaked: ${leaks}`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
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
