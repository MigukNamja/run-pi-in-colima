/**
 * Seam: domains.json + docs/architecture/gates.md (## Change-scoped selection).
 * The change-scoped selector #523 gives `npm run verify`: it resolves the
 * domains a diff touches, names every domain it does not run and why, and
 * executes the selected domains' suites plus the always-run contract group.
 * `plan --fallback-all` answers the push gate's scoped-vs-all question (ADR-0057)
 * with a one-line stdout protocol — exactly `scoped` or `all`, driven by the same
 * manifest the general planning path reads; anything else the hook treats as all.
 * Exit vocabulary mirrors verify-local's: 0 ran and passed, 1 refused or could
 * not plan, 3 nothing could run here (a missing dependency the manifest names).
 * A plan that cannot be computed — a missing base, a malformed manifest, a
 * touched path no domain owns — exits 1: an unscoped run must never become a
 * silent pass. Pin: test/domainmap.test.mjs.
 */
import { spawn, spawnSync } from "node:child_process";
import { appendFileSync, closeSync, copyFileSync, existsSync, mkdirSync, openSync, readFileSync, realpathSync, writeFileSync, writeSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { startSuiteHeartbeat } from "./suite-heartbeat.mjs";
import { guardNodeOptions, isNodeTestCommand, renderSuiteCommand, NODE_OPTIONS_REPORTER_RE } from "./suite-guard.mjs";
import { requiresState } from "./deps-satisfied.mjs";
import { CANARY_STEP, canaryRefusalLine, denyChildEnv, droppedKeysLine, planForTree, runCanary, rungLine, wrapCommandString } from "./egress-deny.mjs";

let denyMemo = null;
let denyAnnounced = false;
function suiteDenyPlan(root) {
  if (!denyMemo) denyMemo = planForTree(root);
  if (!denyAnnounced) {
    denyAnnounced = true;
    process.stderr.write(`${rungLine(denyMemo)}\n`);
    const dropped = droppedKeysLine(denyMemo);
    if (dropped) process.stderr.write(`${dropped}\n`);
  }
  return denyMemo;
}

const MANIFEST = "domains.json";
const HERE = import.meta.dirname;
const VERDICT = join(HERE, "suite-log-verdict.sh");
const PUSH_HARNESS_TRIGGERS = [
  "test/lib/",
  ".github/scripts/domains.mjs",
  ".github/scripts/suite-guard.mjs",
  ".github/scripts/suite-log-verdict.sh",
  ".github/scripts/suite-heartbeat.mjs",
];
const DEFAULT_DOMAIN_TIMEOUT_SECS = 180;
const DEFAULT_DOMAIN_DRAIN_SECS = 10;
const BOOL_FLAGS = { "--all": "all", "--strict": "strict", "--json": "json", "--fallback-all": "fallbackAll" };
const KILL_GRACE_MS = 2000;

function domainTimeoutSecs(env = process.env) {
  const raw = Number(env?.VERIFY_DOMAIN_TIMEOUT_SECS);
  return Number.isFinite(raw) && raw > 0 ? raw : DEFAULT_DOMAIN_TIMEOUT_SECS;
}

function domainDrainSecs(env = process.env) {
  const raw = Number(env?.VERIFY_DOMAIN_DRAIN_SECS);
  return Number.isFinite(raw) && raw > 0 ? raw : DEFAULT_DOMAIN_DRAIN_SECS;
}

function fail(message) {
  process.stderr.write(`domains: ${message}\n`);
  process.exit(1);
}

function rejectIncompatibleFallback(opts) {
  if (opts.mode !== "plan") fail("--fallback-all answers the push gate's question and only plan mode carries it");
  if (opts.all || opts.json) fail("--fallback-all takes no --all or --json: its answer is the one-line protocol");
}

function parseArgs(argv) {
  const opts = { mode: argv[0], base: "origin/main", all: false, strict: false, json: false, fallbackAll: false, root: process.cwd(), log: null };
  if (!["plan", "run"].includes(opts.mode)) fail("usage: domains.mjs plan|run [--base REF] [--all] [--strict] [--json] [--fallback-all] [--root DIR] [--log PATH]");
  for (let i = 1; i < argv.length; i++) {
    const arg = argv[i];
    const value = () => {
      if (i + 1 >= argv.length) fail(`${arg} needs a value`);
      return argv[++i];
    };
    if (arg === "--base") opts.base = value();
    else if (arg === "--root") opts.root = value();
    else if (arg === "--log") opts.log = value();
    else if (BOOL_FLAGS[arg]) opts[BOOL_FLAGS[arg]] = true;
    else fail(`unknown argument ${arg}`);
  }
  if (opts.fallbackAll) rejectIncompatibleFallback(opts);
  opts.root = resolve(opts.root);
  return opts;
}

function git(root, args) {
  return spawnSync("git", args, { cwd: root, encoding: "utf8" });
}

function readManifest(root) {
  const path = join(root, MANIFEST);
  if (!existsSync(path)) fail(`${MANIFEST} is missing at ${root} — the map is what makes scoping safe`);
  let manifest;
  try {
    manifest = JSON.parse(readFileSync(path, "utf8"));
  } catch (e) {
    fail(`${MANIFEST} does not parse (${e.message})`);
  }
  if (!Array.isArray(manifest.domains) || manifest.domains.length === 0) fail(`${MANIFEST} declares no domains`);
  if (!Array.isArray(manifest.globalTriggers)) fail(`${MANIFEST} declares no globalTriggers`);
  if (!Array.isArray(manifest.contractSuites) || manifest.contractSuites.length === 0) {
    fail(`${MANIFEST} declares no contractSuites — the always-run group is what a domain-only run still verifies`);
  }
  return manifest;
}

function matches(prefix, path) {
  return path === prefix || path.startsWith(prefix.endsWith("/") ? prefix : `${prefix}/`);
}

function classify(manifest, path) {
  const trigger = manifest.globalTriggers.find((t) => matches(t, path));
  if (trigger) return { kind: "global", trigger };
  let owner = null;
  for (const domain of manifest.domains) {
    for (const owned of domain.paths) {
      if (!matches(owned, path)) continue;
      if (!owner || owned.length > owner.owned.length) owner = { domain, owned };
    }
  }
  if (owner) return { kind: "domain", domain: owner.domain };
  const exempt = (manifest.exempt || []).find((e) => matches(e.path, path));
  if (exempt) return { kind: "exempt", exempt };
  return { kind: "unclassified" };
}

function touchedPaths(root, base) {
  const range = git(root, ["diff", "--name-only", "--no-renames", `${base}...HEAD`]);
  if (range.status !== 0) {
    fail(`cannot read the diff against ${base} (${range.stderr.trim() || `git diff exited ${range.status}`}) — fetch the base ref, or run with --all`);
  }
  const worktree = git(root, ["diff", "--name-only", "--no-renames", "HEAD"]);
  const untracked = git(root, ["ls-files", "--others", "--exclude-standard"]);
  for (const [label, result] of [["worktree", worktree], ["untracked", untracked]]) {
    if (result.status !== 0) fail(`cannot read the ${label} changes (${result.stderr.trim() || `git exited ${result.status}`})`);
  }
  const lines = [range.stdout, worktree.stdout, untracked.stdout]
    .flatMap((out) => out.split("\n"))
    .map((line) => line.trim())
    .filter(Boolean);
  return { range: `${base}...HEAD`, paths: [...new Set(lines)].sort() };
}

function classificationBuckets(classifications) {
  const exemptHits = [];
  const globalHits = [];
  const unknown = [];
  for (const hit of classifications) {
    if (hit.kind === "unclassified") unknown.push(hit.path);
    if (hit.kind === "exempt") exemptHits.push({ path: hit.path, because: hit.exempt.because });
    if (hit.kind === "global") globalHits.push({ path: hit.path, trigger: hit.trigger });
  }
  return { exemptHits, globalHits, unknown };
}

function mapAdd(selected, name, because) {
  if (selected.has(name)) return false;
  selected.set(name, because);
  return true;
}

function domainHitsAdd(selected, classifications) {
  for (const hit of classifications) {
    if (hit.kind === "domain") mapAdd(selected, hit.domain.name, `touched ${hit.path}`);
  }
}

function touchedIn(paths, pattern) {
  return paths.some((path) => matches(pattern, path));
}

function contractConsumers(contracts, name, paths, selected) {
  let grew = false;
  for (const contract of contracts || []) {
    if (!touchedIn(paths, contract.path)) continue;
    for (const consumer of contract.consumers || []) {
      if (mapAdd(selected, consumer, `consumer of ${name} — contract ${contract.path} moved`)) grew = true;
    }
  }
  return grew;
}

function renderInputConsumers(inputs, name, paths, selected) {
  let grew = false;
  for (const input of inputs || []) {
    if (!touchedIn(paths, input.path)) continue;
    for (const consumer of input.rerun || ["host"]) {
      if (mapAdd(selected, consumer, `ships ${name} — rendered source ${input.path} moved`)) grew = true;
    }
  }
  return grew;
}

function domainConsumers(manifest, name, paths, selected) {
  const domain = manifest.domains.find((d) => d.name === name);
  const fromContracts = contractConsumers(domain.contracts, name, paths, selected);
  const fromInputs = renderInputConsumers(domain.renderInputs, name, paths, selected);
  return fromContracts || fromInputs;
}

function consumerClosure(manifest, selected, paths) {
  let grew = true;
  while (grew) {
    grew = false;
    for (const name of [...selected.keys()]) {
      if (domainConsumers(manifest, name, paths, selected)) grew = true;
    }
  }
}

function select(manifest, paths) {
  const selected = new Map();
  const classifications = paths.map((path) => ({ path, ...classify(manifest, path) }));
  const { exemptHits, globalHits, unknown } = classificationBuckets(classifications);
  if (unknown.length > 0) {
    fail(`no domain owns ${unknown.join(", ")} — add a row to ${MANIFEST} (or an exempt entry with its reason) before scoping can be trusted`);
  }
  if (globalHits.length > 0) {
    for (const domain of manifest.domains) selected.set(domain.name, `the verification surface moved (${globalHits[0].path})`);
    return { selected, exemptHits, globalHits };
  }
  domainHitsAdd(selected, classifications);
  consumerClosure(manifest, selected, paths);
  return { selected, exemptHits, globalHits };
}

function pushGateAnswer(root, opts) {
  const manifest = readManifest(root);
  const touched = touchedPaths(root, opts.base);
  const classifications = touched.paths.map((path) => ({ path, ...classify(manifest, path) }));
  const unknown = classifications.filter((hit) => hit.kind === "unclassified").map((hit) => hit.path);
  if (unknown.length > 0) {
    fail(`no domain owns ${unknown.join(", ")} — the push gate runs the whole tree when the planner cannot answer`);
  }
  const global = classifications.find((hit) => hit.kind === "global");
  if (global) return { answer: "all", because: `a global trigger moved (${global.trigger})` };
  const harness = touched.paths.find((path) => PUSH_HARNESS_TRIGGERS.some((t) => matches(t, path)));
  if (harness) return { answer: "all", because: `the suite's own harness moved (${harness})` };
  return { answer: "scoped", because: "no global trigger and no harness path is touched" };
}

function contractCommand(manifest) {
  return `node --test ${manifest.contractSuites.map((s) => JSON.stringify(s.path)).join(" ")}`;
}

function dedupeExempt(hits) {
  const seen = new Map();
  for (const hit of hits) if (!seen.has(hit.path)) seen.set(hit.path, hit);
  return [...seen.values()];
}

function plan(root, opts) {
  const manifest = readManifest(root);
  const touched = opts.all ? { range: `${opts.base}...HEAD`, paths: [] } : touchedPaths(root, opts.base);
  const selection = opts.all
    ? { selected: new Map(manifest.domains.map((d) => [d.name, "every domain (--all)"])), exemptHits: [], globalHits: [] }
    : select(manifest, touched.paths);
  const domains = manifest.domains.map((domain) => ({ domain, because: selection.selected.get(domain.name) }));
  return {
    manifest,
    range: touched.range,
    touched: touched.paths,
    all: opts.all,
    selected: domains.filter((d) => d.because),
    skipped: domains.filter((d) => !d.because).map((d) => ({ name: d.domain.name, because: `untouched by ${touched.range}` })),
    exemptHits: dedupeExempt(selection.exemptHits),
    globalHits: selection.globalHits,
    contract: { command: contractCommand(manifest), paths: manifest.contractSuites.map((s) => s.path) },
  };
}

function printPlan(result) {
  const lines = [`   scope ${result.all ? "all domains (--all)" : result.range}`];
  for (const entry of result.selected) lines.push(`   RUN  ${entry.domain.name} — ${entry.because}`);
  lines.push(`   RUN  contract group — ${result.contract.paths.length} always-run cross-domain pins`);
  for (const hit of result.globalHits) lines.push(`   GLOBAL ${hit.path}`);
  for (const hit of result.exemptHits) lines.push(`   EXEMPT ${hit.path} — ${hit.because}`);
  for (const entry of result.skipped) lines.push(`   SKIP ${entry.name} — ${entry.because}`);
  process.stdout.write(`${lines.join("\n")}\n`);
}

function jsonPlan(result) {
  return {
    base: result.range,
    all: result.all,
    touched: result.touched,
    selected: result.selected.map((entry) => ({
      name: entry.domain.name,
      because: entry.because,
      suite: entry.domain.suite.map((s) => s.command),
      requires: entry.domain.requires || [],
    })),
    skipped: result.skipped,
    exempt: result.exemptHits,
    contract: result.contract,
  };
}

function safeName(name) {
  return name.replace(/[^A-Za-z0-9._-]+/g, "_");
}

function verdictOf(root, logPath, entry) {
  if (!entry.tap) return null;
  const args = entry.bite ? [VERDICT, logPath] : [VERDICT, "--no-bite", logPath];
  const verdict = spawnSync("bash", args, { cwd: root, encoding: "utf8" });
  if (verdict.stdout) process.stdout.write(verdict.stdout.replace(/^/gm, "   "));
  if (verdict.stderr) process.stdout.write(verdict.stderr.replace(/^/gm, "   "));
  return verdict.status ?? 1;
}

function childEnv(tap, command) {
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  delete env.NODE_V8_COVERAGE;
  env.CI = "true";
  if (tap) {
    const rest = (env.NODE_OPTIONS || "").replace(NODE_OPTIONS_REPORTER_RE, "").trim();
    env.NODE_OPTIONS = rest ? `${rest} --test-reporter=tap` : "--test-reporter=tap";
  }
  if (isNodeTestCommand(command)) env.NODE_OPTIONS = guardNodeOptions(env.NODE_OPTIONS);
  return env;
}

function exitStatus(code, signal) {
  return signal ? 1 : (code ?? 1);
}

function openSuiteLog(logPath, header) {
  const body = [];
  const fd = openSync(logPath, "w");
  const toLog = (block) => {
    try {
      writeSync(fd, block);
    } catch {}
  };
  toLog(header);
  return {
    logPath,
    body,
    append: (block) => {
      body.push(block);
      toLog(block);
    },
    close: () => closeSync(fd),
  };
}

function streamSink(cap, heartbeat, isSettled) {
  let tail = "";
  const emit = cap.append;
  return {
    push: (chunk) => {
      if (isSettled()) return;
      heartbeat.observe(chunk.length);
      const lines = (tail + chunk).split("\n");
      tail = lines.pop();
      if (lines.length > 0) emit(lines.map((l) => `${l}\n`).join(""));
    },
    flush: () => {
      if (isSettled() || !tail) return;
      emit(`${tail}\n`);
      tail = "";
    },
  };
}

function superviseSuiteChild({ root, command, tap, cap, heartbeat, timeoutSecs, drainSecs, startedAt }) {
  const at = () => `${((Date.now() - startedAt) / 1000).toFixed(1)}s`;
  const state = { settled: false, exceeded: null };
  const record = (line) => {
    if (!state.settled) cap.append(`${line}\n`);
  };
  return new Promise((done) => {
    const timers = { deadline: null, kill: null, drain: null, force: null };
    const plan = suiteDenyPlan(root);
    const env = childEnv(tap, command);
    const composed = wrapCommandString(command, plan, env);
    const child = spawn("bash", ["-c", composed], { cwd: root, env: denyChildEnv(plan, env), detached: true });
    const killGroup = (signal) => {
      try {
        process.kill(-child.pid, signal);
      } catch {}
    };
    const destroyStreams = () => {
      child.stdout.destroy();
      child.stderr.destroy();
    };
    const sinks = { stdout: streamSink(cap, heartbeat, () => state.settled), stderr: streamSink(cap, heartbeat, () => state.settled) };
    const finish = (status) => {
      if (state.settled) return;
      state.settled = true;
      for (const t of Object.values(timers)) clearTimeout(t);
      for (const sink of Object.values(sinks)) sink.flush();
      heartbeat.stop();
      cap.close();
      done({ logPath: cap.logPath, status, exceeded: state.exceeded });
    };
    const drainThenFinish = (code, signal) => {
      timers.drain = setTimeout(() => {
        record(
          `# exit without close within ${drainSecs}s — a descendant still holds the domain's stdio; proceeding, the verdict derives from the TAP above`,
        );
        destroyStreams();
        finish(exitStatus(code, signal));
      }, drainSecs * 1000);
    };
    const killAtDeadline = () => {
      state.exceeded = { timeoutSecs };
      record(`# deadline: exceeded ${timeoutSecs}s at ${at()} — killing the domain's process group (SIGTERM); the TAP above is partial`);
      killGroup("SIGTERM");
      timers.kill = setTimeout(() => {
        record(`# deadline: the group survived SIGTERM for ${KILL_GRACE_MS / 1000}s — SIGKILL`);
        killGroup("SIGKILL");
      }, KILL_GRACE_MS);
      timers.force = setTimeout(() => {
        record(`# close never arrived even after the group kill — a descendant outside the group holds the stdio; proceeding on the TAP above`);
        destroyStreams();
        finish(null);
      }, KILL_GRACE_MS + drainSecs * 1000);
    };
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (d) => sinks.stdout.push(d));
    child.stderr.on("data", (d) => sinks.stderr.push(d));
    child.stdout.on("end", () => {
      sinks.stdout.flush();
      record(`# signal stdout end at ${at()}`);
    });
    child.stderr.on("end", () => {
      sinks.stderr.flush();
      record(`# signal stderr end at ${at()}`);
    });
    child.on("error", (e) => {
      record(`# spawn error: ${e?.message ?? e} at ${at()}`);
      finish(1);
    });
    child.on("exit", (code, signal) => {
      record(`# signal exit: ${signal ? `signal ${signal}` : `code ${code}`} at ${at()}`);
      drainThenFinish(code, signal);
    });
    child.on("close", (code, signal) => {
      record(`# signal close at ${at()}`);
      finish(exitStatus(code, signal));
    });
    timers.deadline = setTimeout(killAtDeadline, timeoutSecs * 1000);
  });
}

async function runCommand(root, name, entry, index, logBase) {
  const command = renderSuiteCommand(entry.command);
  const logPath = `${logBase}.${safeName(name)}-${index}.log`;
  const timeoutSecs = domainTimeoutSecs();
  const drainSecs = domainDrainSecs();
  const startedAt = Date.now();
  const cap = openSuiteLog(
    logPath,
    [
      `# domain: ${name} (entry ${index})`,
      `# command: ${command}`,
      `# deadline: ${timeoutSecs}s (VERIFY_DOMAIN_TIMEOUT_SECS), drain: ${drainSecs}s (VERIFY_DOMAIN_DRAIN_SECS)`,
      `# started: ${new Date(startedAt).toISOString()}`,
      "",
    ].join("\n") + "\n",
  );
  const heartbeat = startSuiteHeartbeat({
    write: (line) => process.stderr.write(`${line}\n`),
    compose: (elapsed, pending) =>
      `domains: ${name} progressing — ${elapsed}s elapsed, ${pending} B captured since the previous line`,
    composeQuiet: (elapsed, quiet) => `domains: ${name} still running — ${elapsed}s elapsed, no output for ${quiet}s`,
  });
  const result = await superviseSuiteChild({ root, command, tap: entry.tap, cap, heartbeat, timeoutSecs, drainSecs, startedAt });
  if (entry.tap && logBase) appendFileSync(logBase, `# ${name}: ${command}\n${cap.body.join("")}\n`);
  return result;
}

function publishLog(root, logPath) {
  try {
    const dest = join(root, ".sandcastle", "logs", basename(logPath));
    mkdirSync(dirname(dest), { recursive: true });
    copyFileSync(logPath, dest);
    return dest;
  } catch {
    return logPath;
  }
}

function canaryRefusalExit(plan, result) {
  if (plan.mode !== "docker") return null;
  const runnerCommand = result.selected[0]?.domain.suite[0]?.command ?? result.contract.command;
  const runner = (runnerCommand ?? "node").trim().split(/\s+/)[0] || "node";
  const said = runCanary(plan, denyChildEnv(plan, childEnv(false, runnerCommand)), runner, { spawnSync });
  if (!said) return null;
  process.stdout.write(`== ${CANARY_STEP}\n   ${canaryRefusalLine(said)}\n`);
  return 3;
}

function requiresOutcome(root, requires) {
  const absent = [];
  const stale = [];
  for (const need of requires || []) {
    const st = requiresState(root, need);
    if (st.state === "absent") absent.push(need);
    else if (st.state === "stale") stale.push({ need, served: st.served, current: st.current });
  }
  return { absent, stale };
}

function staleRequiresWhy(stale) {
  return stale
    .map(
      (s) =>
        `${s.need.path} is served by ${s.need.servedBy} but the baked tree is stale — baked lockfile ${s.served}, current ${s.current} — the served tree is rebuilt by the image, never provisioned into the shared tree; relaunch the launcher (bin/afk.sh) to rebuild the image once`,
    )
    .join("; ");
}

function runRequiresGate(root, name, requires, opts, notRun) {
  const { absent, stale } = requiresOutcome(root, requires);
  if (stale.length > 0) {
    process.stdout.write(`   FAIL ${name} — ${staleRequiresWhy(stale)}\n`);
    return "fail";
  }
  if (absent.length > 0) {
    const why = absent.map((need) => `${need.path} is missing (${need.hint})`).join("; ");
    notRun.push(name);
    process.stdout.write(`   ${opts.strict ? "FAIL" : "SKIP"} ${name} — ${why}\n`);
    return "skip";
  }
  return null;
}

function runVerdictOutcome(root, name, entry, logBase, ran) {
  if (ran.exceeded) {
    process.stdout.write(`   FAIL ${name} — exceeded ${ran.exceeded.timeoutSecs}s — ${entry.command}\n`);
    process.stdout.write(`   log  ${publishLog(root, ran.logPath)}\n`);
    return "fail";
  }
  const verdict = verdictOf(root, ran.logPath, entry);
  if (ran.status === 0 && (verdict === null || verdict === 0)) {
    process.stdout.write(`   PASS ${name} — ${entry.command}\n`);
    return "pass";
  }
  process.stdout.write(`   FAIL ${name} — ${entry.command} exited ${ran.status}${verdict === null ? "" : ` (verdict ${verdict})`}\n`);
  process.stdout.write(`   log  ${publishLog(root, ran.logPath)}\n`);
  return "fail";
}

async function runSelectedSuites(result, runOne) {
  const passed = [];
  const failed = [];
  for (const entry of result.selected) {
    for (let index = 0; index < entry.domain.suite.length; index++) {
      const outcome = await runOne(entry.domain.name, entry.domain.suite[index], entry.domain.requires, index);
      if (outcome === "pass") passed.push(entry.domain.name);
      if (outcome === "fail") failed.push(entry.domain.name);
    }
  }
  return { passed, failed };
}

function executionExitCode(opts, tally, contractOk, notRun) {
  if (tally.failed.length > 0 || contractOk !== "pass") return 1;
  if (opts.strict && notRun.length > 0) return 1;
  if (tally.passed.length === 0 && contractOk !== "pass") return 3;
  return 0;
}

async function execute(root, opts, result, logBase) {
  const notRun = [];
  const runOne = async (name, entry, requires, index) => {
    const gated = runRequiresGate(root, name, requires, opts, notRun);
    if (gated) return gated;
    return runVerdictOutcome(root, name, entry, logBase, await runCommand(root, name, entry, index, logBase));
  };
  const tally = await runSelectedSuites(result, runOne);
  const contractOk = await runOne("contract", { command: result.contract.command, tap: true, bite: false }, [], 0);
  process.stdout.write(`   contract group: ${contractOk === "pass" ? "PASS" : "FAIL"} — ${result.contract.paths.length} cross-domain pins\n`);
  process.stdout.write(`   ${tally.passed.length} domain suites passed, ${tally.failed.length} failed, ${notRun.length} could not run\n`);
  return executionExitCode(opts, tally, contractOk, notRun);
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.mode === "plan" && opts.fallbackAll) {
    const answer = pushGateAnswer(opts.root, opts);
    process.stderr.write(`domains: plan --fallback-all — ${answer.because}\n`);
    process.stdout.write(`${answer.answer}\n`);
    process.exit(0);
  }
  const result = plan(opts.root, opts);
  if (opts.mode === "plan") {
    if (opts.json) process.stdout.write(`${JSON.stringify(jsonPlan(result), null, 2)}\n`);
    else printPlan(result);
    process.exit(0);
  }
  printPlan(result);
  const canaryExit = canaryRefusalExit(suiteDenyPlan(opts.root), result);
  if (canaryExit !== null) process.exit(canaryExit);
  const logBase = resolve(opts.root, opts.log || join(".scratch", "domains-run"));
  mkdirSync(dirname(logBase), { recursive: true });
  writeFileSync(logBase, "");
  process.exit(await execute(opts.root, opts, result, logBase));
}

export { runCommand, domainTimeoutSecs, domainDrainSecs, PUSH_HARNESS_TRIGGERS };

function isMainModule() {
  if (!process.argv[1]) return false;
  try {
    return realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

if (isMainModule()) {
  main().catch((e) => fail(e instanceof Error ? e.message : String(e)));
}
