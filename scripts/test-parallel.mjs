#!/usr/bin/env node
import { strict as assert } from "node:assert";
import { spawn } from "node:child_process";
import { availableParallelism, tmpdir } from "node:os";
import { IN_CLONE_ENV, isRepoRoot, runInClone } from "../.github/scripts/suiteclone.mjs";
import { capVerdict, capWrap, startDiskCap } from "../.github/scripts/suite-caps.mjs";
import { startSuiteHeartbeat } from "../.github/scripts/suite-heartbeat.mjs";
import { deadlineFlag, guardNodeOptions } from "../.github/scripts/suite-guard.mjs";
import { reporterArgs, startRecorder, telemetryDir } from "../.github/scripts/suite-telemetry.mjs";
import { killGroups, reapOnSignals } from "../.github/scripts/suite-procgroup.mjs";
import { makeSockRoot, SOCK_ROOT_ENV } from "../harness/lib/sockroot.mjs";
import { stockCliSuites } from "../harness/lib/stockcli.mjs";
import { driftRefusal, drift, enforceBare, repoSnapshot } from "../.github/scripts/domainslib/repodrift.mjs";
import { chooseScratch, leakLine, makeSuiteTmp, reapSuiteTmp } from "../.github/scripts/suite-tmpdir.mjs";
import { isSupervised, register, superviseOrContinue, withoutSupervisor } from "../.github/scripts/suite-supervise.mjs";
import { installRefusal, provisionInstall } from "../.github/scripts/suite-installcheck.mjs";
import { shardWatchLimits, watchShards } from "../.github/scripts/suite-shardwatch.mjs";
import { failingFiles, soloRerun, flakyVerdictLine, FLAKY_EXIT } from "../.github/scripts/suite-solo.mjs";
import { slotReexec } from "../.github/scripts/suite-slots.mjs";

const GLOB_SHAPE = /^(.*?)\/(?:\*\*\/)?\*\.test\.mjs$/;

const limits = shardWatchLimits();

const supervisedRc = await superviseOrContinue([process.argv[1], ...process.argv.slice(2)]);
if (supervisedRc !== null) process.exit(supervisedRc);
const supervised = isSupervised();

const argv = process.argv.slice(2);
const globs = [];
const extra = [];
for (const a of argv) {
  if (a.includes("*") && a.endsWith(".test.mjs")) globs.push(a);
  else extra.push(a);
}
if (globs.length === 0) {
  console.error("test-parallel: no *.test.mjs globs on the command line");
  process.exit(1);
}
const globDirs = new Map(globs.map((g) => {
  const m = g.match(GLOB_SHAPE);
  if (!m) {
    console.error(`test-parallel: glob ${g} is not a <dir>/**/*.test.mjs glob`);
    process.exit(1);
  }
  return [g, m[1]];
}));

if (!process.env[IN_CLONE_ENV] && isRepoRoot(process.cwd())) {
  let refusal = installRefusal(process.cwd());
  if (refusal && provisionInstall(process.cwd())) refusal = installRefusal(process.cwd());
  if (refusal) {
    process.stderr.write(`${refusal}\n`);
    process.exit(1);
  }
  process.exit(await runInClone(process.cwd(), process.argv.slice(1)));
}

const slotted = slotReexec({ argv: [process.execPath, ...process.argv.slice(1)], label: "test-parallel" });
if (slotted !== null) process.exit(slotted);

const A_PREFIXES = ["guards/", "payload/", ".github/scripts/test/", "bin/test/", "scanners/test/", "bin/lib/slice/tpl/test/", "bin/lib/image/test/", "bin/lib/test/", "test/", "credential-proxy/", "comment-gate/"];
const B_FILES = new Set(["test/afklive.test.mjs", "test/afklive-failure.test.mjs", "test/afklive-inflight.test.mjs", "test/afklive-titles.test.mjs", "bin/lib/test/afkrunlog.test.mjs", "bin/lib/test/afkrunlogawk.test.mjs", "bin/lib/test/afkrunlogdrain.test.mjs", "bin/lib/test/afkrunloglocale.test.mjs", "bin/lib/image/test/interactivebuild/interactivebuild.test.mjs"]);
const shardA = [];
const shardB = [];
const seen = new Set();
globs.forEach((g) => {
  const base = globDirs.get(g);
  const dir = `${base}/`;
  const files = stockCliSuites(base, g.includes("/**/"));
  if (files.length === 0) {
    console.error(`test-parallel: glob ${g} matches no file under ${dir}`);
    process.exit(1);
  }
  files.forEach((f) => {
    const p = `${dir}${f}`;
    if (seen.has(p)) return;
    seen.add(p);
    const toA = !B_FILES.has(p) && A_PREFIXES.some((q) => p === q || p.startsWith(q));
    (toA ? shardA : shardB).push(p);
  });
});
if (shardA.length === 0 || shardB.length === 0) {
  shardA.push(...shardB);
  shardB.length = 0;
  shardB.push(...shardA.splice(Math.ceil(shardA.length / 2)));
}

const slotConcurrency = Number(process.env.SUITE_TEST_CONCURRENCY);
const shardConcurrency = Number.isInteger(slotConcurrency) && slotConcurrency > 0 ? slotConcurrency : Math.max(1, Math.min(10, Math.floor(availableParallelism() / 2)));
const telemetry = telemetryDir();
const recorder = startRecorder(telemetry, { shardA: shardA.length, shardB: shardB.length, concurrency: shardConcurrency, deadline: deadlineFlag(), watchdogMs: limits.ceilingMs, progressWindowMs: limits.windowMs });

const scratch = chooseScratch({ minKb: 0 });
const suiteTmp = makeSuiteTmp(scratch.dir ?? tmpdir());
const ownsSockRoot = !process.env[SOCK_ROOT_ENV];
const sockRoot = ownsSockRoot ? makeSockRoot() : process.env[SOCK_ROOT_ENV];
if (supervised) {
  register(suiteTmp);
  if (ownsSockRoot) register(sockRoot);
}

const runShard = (g, name) => {
  assert(Array.isArray(g), `runShard's glob list is ${typeof g}; pass the shard's *.test.mjs paths`);
  assert(typeof name === "string" && name !== "", `runShard's shard name is ${JSON.stringify(name)}; pass "shardA" or "shardB"`);
  const env = { ...withoutSupervisor(process.env), TMPDIR: suiteTmp, [SOCK_ROOT_ENV]: sockRoot, DO_NOT_TRACK: "1", ...(scratch.ceiling ? { GIT_CEILING_DIRECTORIES: scratch.ceiling } : {}) };
  delete env.NODE_TEST_CONTEXT;
  delete env.NODE_V8_COVERAGE;
  env.NODE_OPTIONS = guardNodeOptions({ env, fileTrace: telemetry, owner: true });
  const argv = [process.execPath, "--test", deadlineFlag(), `--test-concurrency=${shardConcurrency}`, ...(telemetry ? reporterArgs(telemetry, name) : ["--test-reporter=tap"]), ...extra.filter((a) => a !== "--test-reporter=tap"), ...g];
  const capped = capWrap(argv);
  capped.notes.forEach((n) => process.stderr.write(`${n}\n`));
  return spawn(capped.argv[0], capped.argv.slice(1), { stdio: ["ignore", "pipe", "pipe"], env });
};

const bare = enforceBare(process.cwd());
if (bare) {
  process.stderr.write(`${bare}\n`);
  process.exit(1);
}

const driftBefore = repoSnapshot(process.cwd());

const shards = [
  { name: "shard A", child: runShard(shardA, "shardA"), out: [], err: [] },
  { name: "shard B", child: runShard(shardB, "shardB"), out: [], err: [] },
].filter((s) => s.child);

reapOnSignals(shards.map((s) => s.child));

const tally = (chunks) => {
  assert(Array.isArray(chunks), `tally got ${typeof chunks}; pass the shard's captured output chunks`);
  const lines = chunks.join("").split("\n");
  const result = {
    ok: lines.filter((l) => /^ok \d/.test(l)).length,
    notOk: lines.filter((l) => /^not ok \d/.test(l)).length,
    bytes: chunks.reduce((n, d) => n + d.length, 0),
  };
  assert(result.ok + result.notOk <= lines.length, `tally counted ${result.ok + result.notOk} verdicts in ${lines.length} lines; it can never exceed them`);
  return result;
};

const composeHeartbeat = (elapsed) => {
  assert(Number.isFinite(elapsed), `heartbeat elapsed is ${JSON.stringify(elapsed)}; startSuiteHeartbeat passes elapsed seconds`);
  const line = `test-parallel: ${elapsed}s elapsed — ${shards
    .map((s) => {
      const t = tally(s.out);
      return `${s.name}: ${t.ok} ok, ${t.notOk} not ok, ${t.bytes} B captured`;
    })
    .join(" · ")}`;
  assert(shards.every((s) => line.includes(s.name)), `heartbeat line ${line} omits the name of a shard`);
  return line;
};

const heartbeat = startSuiteHeartbeat({
  write: (line) => process.stderr.write(`${line}\n`),
  compose: composeHeartbeat,
});

for (const s of shards) {
  s.child.stdout.setEncoding("utf8");
  s.child.stderr.setEncoding("utf8");
  s.child.stdout.on("data", (d) => {
    s.out.push(d);
    heartbeat.observe(d.length);
    watch.touch(s.name);
  });
  s.child.stderr.on("data", (d) => {
    s.err.push(d);
    heartbeat.observe(d.length);
    watch.touch(s.name);
  });
}

let rc = 0;
let watchdogFired = false;
const onWatchdogKill = (rule, line) => {
  assert(rule === "silence" || rule === "ceiling", `watchdog rule is ${JSON.stringify(rule)}; watchShards fires on silence or ceiling`);
  assert(typeof line === "string" && line !== "", `watchdog line is ${JSON.stringify(line)}; watchShards hands a kill reason as a string`);
  watchdogFired = true;
  process.stderr.write(`${line}\n`);
  recorder.event({ ev: "watchdog", rule, afterMs: rule === "silence" ? limits.windowMs : limits.ceilingMs });
  killGroups(shards.map((s) => s.child));
  process.exitCode = 1;
  finish();
};
const onDiskBreach = (line) => {
  assert(typeof line === "string" && line !== "", `disk-cap verdict is ${JSON.stringify(line).slice(0, 80)}; startDiskCap hands a breach reason as a string`);
  assert(suiteTmp.length > 0, `disk cap watches ${JSON.stringify(suiteTmp)}; makeSuiteTmp must return a path`);
  watchdogFired = true;
  process.stderr.write(`${line}\n`);
  recorder.event({ ev: "disk-cap" });
  killGroups(shards.map((s) => s.child));
  process.exitCode = 1;
  finish();
};
const watch = watchShards({
  shards,
  limits,
  onKill: onWatchdogKill,
});
const diskCap = startDiskCap({
  dir: suiteTmp,
  onBreach: onDiskBreach,
});

const reapRoots = () => {
  assert(typeof suiteTmp === "string" && suiteTmp !== "", `the suite tmp dir is ${JSON.stringify(suiteTmp)}; makeSuiteTmp must return a path`);
  if (supervised) return "";
  const roots = [suiteTmp, ownsSockRoot ? sockRoot : null].filter(Boolean);
  assert(roots.length <= 2, `reapRoots gathered ${roots.length} roots; only the suite tmp dir and its own sock root are ever reaped`);
  return roots
    .map((dir) => leakLine(reapSuiteTmp(dir)))
    .filter(Boolean)
    .join("\n");
};

const soloVerdict = () => {
  const unique = new Set();
  let unattributed = 0;
  for (const { out } of shards) {
    const found = failingFiles(out.join(""));
    assert(Array.isArray(found.files), `failingFiles answered ${typeof found.files} for its files; its contract is an array of test file paths`);
    found.files.forEach((f) => unique.add(f));
    unattributed += found.unattributed;
  }
  if (unique.size === 0) return null;
  const { flaky, real } = soloRerun([...unique]);
  assert(Array.isArray(real) && Array.isArray(flaky), `soloRerun answered real=${typeof real}, flaky=${typeof flaky}; both must be arrays of files`);
  if (real.length || unattributed) return 1;
  if (flaky.length === 0) return null;
  process.stdout.write(`${flakyVerdictLine(flaky)}\n`);
  return FLAKY_EXIT;
};

const soloGate = () => {
  assert(Array.isArray(notRun), `notRun is ${typeof notRun}; it collects the shards whose child never ran`);
  if (watchdogFired || notRun.length) return;
  const verdict = soloVerdict();
  assert(verdict === null || verdict === 1 || verdict === FLAKY_EXIT, `soloVerdict answered ${verdict}; it returns null, 1 or FLAKY_EXIT`);
  if (verdict === FLAKY_EXIT) rc = FLAKY_EXIT;
  else if (verdict !== null) rc = rc || 1;
};

let done = 0;
const notRun = [];
const finish = () => {
  assert(Array.isArray(notRun), `notRun is ${typeof notRun}; it must collect the shards whose child never ran`);
  assert(shards.length > 0, `finish ran with ${shards.length} shards; both shard spawns must produce at least one child`);
  heartbeat.stop();
  diskCap.stop();
  watch.stop();
  for (const { out, err } of shards) {
    if (out.length) process.stdout.write(out.join(""));
    if (err.length) process.stderr.write(err.join(""));
  }
  const leak = reapRoots();
  if (leak) process.stderr.write(`${leak}\n`);
  if (notRun.length) {
    const total = notRun.reduce((n, s) => n + s.files, 0);
    process.stderr.write(
      `test-parallel: INCOMPLETE — ${total} files not run (${notRun.map((s) => `${s.name}: ${s.files}`).join(", ")}); the TAP totals above cover only the shards that ran, not the whole suite\n`,
    );
    process.stdout.write(`# INCOMPLETE: ${total} files not run — the totals above are partial\n`);
    rc = rc || 1;
  }
  soloGate();
  const driftAfter = repoSnapshot(process.cwd());
  const changes = drift(driftBefore, driftAfter);
  if (changes.length) {
    process.stderr.write(`${driftRefusal(changes, driftBefore, driftAfter)}\n`);
    rc = 1;
  }
  process.exitCode = process.exitCode === 1 ? 1 : rc;
};

for (const s of shards) {
  s.child.on("close", (code, signal) => {
    recorder.event({ ev: "shard-exit", shard: s.name, code, signal });
    if (code !== 0) {
      process.stderr.write(
        `test-parallel: ${s.name} exited rc=${code ?? "signal:" + signal} (files: ${s.child.spawnargs.filter((a) => a.endsWith(".test.mjs")).join(" ")})\n`,
      );
      rc = code ?? 1;
      const capLine = capVerdict({ output: s.out.join("") + s.err.join("") });
      if (capLine) {
        process.stderr.write(`${capLine}\n`);
        recorder.event({ ev: "cap-kill", shard: s.name });
      }
      const t = tally(s.out);
      if (t.ok + t.notOk === 0) {
        notRun.push({ name: s.name, files: s.child.spawnargs.filter((a) => a.endsWith(".test.mjs")).length });
      }
    }
    if (!watchdogFired && ++done === shards.length) finish();
  });
}
