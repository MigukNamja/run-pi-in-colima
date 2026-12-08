#!/usr/bin/env node
import { spawn } from "node:child_process";
import { readdirSync } from "node:fs";
import { availableParallelism, tmpdir } from "node:os";
import { IN_CLONE_ENV, isRepoRoot, runInClone } from "../.github/scripts/suiteclone.mjs";
import { capVerdict, capWrap, startDiskCap } from "../.github/scripts/suite-caps.mjs";
import { startSuiteHeartbeat } from "../.github/scripts/suite-heartbeat.mjs";
import { deadlineFlag, guardNodeOptions, NODE_OPTIONS_REPORTER_RE } from "../.github/scripts/suite-guard.mjs";
import { reporterArgs, startRecorder, telemetryDir, withFileTrace } from "../.github/scripts/suite-telemetry.mjs";
import { killGroups, reapOnSignals } from "../.github/scripts/suite-procgroup.mjs";
import { makeSockRoot, SOCK_ROOT_ENV } from "../harness/lib/sockroot.mjs";
import { driftRefusal, drift, snapshot } from "../.github/scripts/domainslib/repodrift.mjs";
import { chooseScratch, leakLine, makeSuiteTmp, reapSuiteTmp } from "../.github/scripts/suite-tmpdir.mjs";
import { withOwner } from "../.github/scripts/suite-owner.mjs";
import { childEnv, isSupervised, register, superviseOrContinue } from "../.github/scripts/suite-supervise.mjs";
import { installRefusal } from "../.github/scripts/suite-installcheck.mjs";
import { shardWatchLimits, watchShards } from "../.github/scripts/suite-shardwatch.mjs";
import { failingFiles, soloRerun, flakyVerdictLine, FLAKY_EXIT } from "../.github/scripts/suite-solo.mjs";

const limits = shardWatchLimits();

const supervisedRc = await superviseOrContinue([process.argv[1], ...process.argv.slice(2)]);
if (supervisedRc !== null) process.exit(supervisedRc);
const supervised = isSupervised();

if (!process.env[IN_CLONE_ENV] && isRepoRoot(process.cwd())) {
  const refusal = installRefusal(process.cwd());
  if (refusal) {
    process.stderr.write(`${refusal}\n`);
    process.exit(1);
  }
  process.exit(await runInClone(process.cwd(), process.argv.slice(1)));
}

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

const A_PREFIXES = ["guards/", "payload/", ".github/scripts/test/", "bin/test/", "scanners/test/", "bin/lib/slice/tpl/test/", "bin/lib/image/test/", "bin/lib/test/", "test/", "credential-proxy/", "comment-gate/"];
const B_FILES = new Set(["test/afklive.test.mjs", "test/afklive-failure.test.mjs", "test/afklive-inflight.test.mjs", "test/afklive-titles.test.mjs", "bin/lib/test/afkrunlog.test.mjs", "bin/lib/test/afkrunlogawk.test.mjs", "bin/lib/test/afkrunlogdrain.test.mjs", "bin/lib/test/afkrunloglocale.test.mjs", "bin/lib/image/test/interactivebuild.test.mjs"]);
const shardA = [];
const shardB = [];
const seen = new Set();
globs.forEach((g) => {
  const m = g.match(/^(.*?)\/(?:\*\*\/)?\*\.test\.mjs$/);
  if (!m) {
    console.error(`test-parallel: glob ${g} is not a <dir>/**/*.test.mjs glob`);
    process.exit(1);
  }
  const dir = m[1] + "/";
  const files = readdirSync(m[1], { recursive: g.includes("/**/") })
    .filter((f) => f.endsWith(".test.mjs") && !f.split("/").includes("node_modules"))
    .sort();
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
  const env = { ...childEnv(process.env), TMPDIR: suiteTmp, [SOCK_ROOT_ENV]: sockRoot, ...(scratch.ceiling ? { GIT_CEILING_DIRECTORIES: scratch.ceiling } : {}) };
  delete env.NODE_TEST_CONTEXT;
  delete env.NODE_V8_COVERAGE;
  env.NODE_OPTIONS = withOwner(withFileTrace(guardNodeOptions((env.NODE_OPTIONS || "").replace(NODE_OPTIONS_REPORTER_RE, "").trim()), telemetry));
  const argv = [process.execPath, "--test", deadlineFlag(), `--test-concurrency=${shardConcurrency}`, ...(telemetry ? reporterArgs(telemetry, name) : ["--test-reporter=tap"]), ...extra.filter((a) => a !== "--test-reporter=tap"), ...g];
  const capped = capWrap(argv);
  capped.notes.forEach((n) => process.stderr.write(`${n}\n`));
  return spawn(capped.argv[0], capped.argv.slice(1), { stdio: ["ignore", "pipe", "pipe"], env });
};

const driftBefore = snapshot(process.cwd());

const shards = [
  { name: "shard A", child: runShard(shardA, "shardA"), out: [], err: [] },
  { name: "shard B", child: runShard(shardB, "shardB"), out: [], err: [] },
].filter((s) => s.child);

reapOnSignals(shards.map((s) => s.child));

const tally = (chunks) => {
  const lines = chunks.join("").split("\n");
  return {
    ok: lines.filter((l) => /^ok \d/.test(l)).length,
    notOk: lines.filter((l) => /^not ok \d/.test(l)).length,
    bytes: chunks.reduce((n, d) => n + d.length, 0),
  };
};

const heartbeat = startSuiteHeartbeat({
  write: (line) => process.stderr.write(`${line}\n`),
  compose: (elapsed) =>
    `test-parallel: ${elapsed}s elapsed — ${shards
      .map((s) => {
        const t = tally(s.out);
        return `${s.name}: ${t.ok} ok, ${t.notOk} not ok, ${t.bytes} B captured`;
      })
      .join(" · ")}`,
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
const watch = watchShards({
  shards,
  limits,
  onKill: (rule, line) => {
    watchdogFired = true;
    process.stderr.write(`${line}\n`);
    recorder.event({ ev: "watchdog", rule, afterMs: rule === "silence" ? limits.windowMs : limits.ceilingMs });
    killGroups(shards.map((s) => s.child));
    process.exitCode = 1;
    finish();
  },
});
const diskCap = startDiskCap({
  dir: suiteTmp,
  onBreach: (line) => {
    watchdogFired = true;
    process.stderr.write(`${line}\n`);
    recorder.event({ ev: "disk-cap" });
    killGroups(shards.map((s) => s.child));
    process.exitCode = 1;
    finish();
  },
});

const reapRoots = () =>
  supervised ? "" : [suiteTmp, ownsSockRoot ? sockRoot : null]
    .filter(Boolean)
    .map((dir) => leakLine(reapSuiteTmp(dir)))
    .filter(Boolean)
    .join("\n");

const soloVerdict = () => {
  const unique = new Set();
  let unattributed = 0;
  for (const s of shards) {
    const found = failingFiles(s.out.join(""));
    found.files.forEach((f) => unique.add(f));
    unattributed += found.unattributed;
  }
  if (unique.size === 0) return null;
  const { flaky, real } = soloRerun([...unique]);
  if (real.length || unattributed) return 1;
  if (flaky.length === 0) return null;
  process.stdout.write(`${flakyVerdictLine(flaky)}\n`);
  return FLAKY_EXIT;
};

const soloGate = () => {
  if (watchdogFired || notRun.length) return;
  const verdict = soloVerdict();
  if (verdict === FLAKY_EXIT) rc = FLAKY_EXIT;
  else if (verdict !== null) rc = rc || 1;
};

let done = 0;
const notRun = [];
const finish = () => {
  heartbeat.stop();
  diskCap.stop();
  watch.stop();
  for (const s of shards) {
    if (s.out.length) process.stdout.write(s.out.join(""));
    if (s.err.length) process.stderr.write(s.err.join(""));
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
  const changes = drift(driftBefore, snapshot(process.cwd()));
  if (changes.length) {
    process.stderr.write(`${driftRefusal(changes)}\n`);
    process.exit(1);
  }
  process.exit(process.exitCode === 1 ? 1 : rc);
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
    if (++done === shards.length) finish();
  });
}
