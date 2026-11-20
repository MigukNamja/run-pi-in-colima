/**
 * Seam: domains.json + docs/architecture/gates.md (## Change-scoped selection).
 * The change-scoped selector #523 gives `npm run verify`: it resolves the
 * domains a diff touches, names every domain it does not run and why, and
 * executes the selected domains' suites plus the always-run contract group.
 * `plan --fallback-all` answers the push gate's scoped-vs-all question
 * with a one-line stdout protocol — exactly `scoped` or `all`, driven by the same
 * manifest the general planning path reads; anything else the hook treats as all.
 * Exit vocabulary mirrors verify-local's: 0 ran and passed, 1 refused or could
 * not plan, 3 nothing could run here (a missing dependency the manifest names).
 * A plan that cannot be computed — a missing base, a malformed manifest, a
 * touched path no domain owns — exits 1: an unscoped run must never become a
 * silent pass. Pin: test/domainmap.test.mjs.
 */
import { driftRefusal, drift, snapshot } from "./domainslib/repodrift.mjs";
import { mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { pushGateAnswer } from "./domainslib/select.mjs";
import { jsonPlan, plan, printPlan } from "./domainslib/plan.mjs";
import { suiteDenyPlan } from "./domainslib/child.mjs";
import { domainDrainSecs, domainTimeoutSecs, runCommand, runSelectedSuites } from "./domainslib/runone.mjs";
import { canaryRefusalExit, executionExitCode, runRequiresGate, runVerdictOutcome } from "./domainslib/outcomes.mjs";

const BOOL_FLAGS = { "--all": "all", "--strict": "strict", "--json": "json", "--fallback-all": "fallbackAll" };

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
  const driftBefore = snapshot(opts.root);
  const code = await execute(opts.root, opts, result, logBase);
  const changes = drift(driftBefore, snapshot(opts.root));
  if (changes.length) {
    process.stderr.write(`${driftRefusal(changes)}\n`);
    process.exit(1);
  }
  process.exit(code);
}

export { runCommand, domainTimeoutSecs, domainDrainSecs } from "./domainslib/runone.mjs";
export { PUSH_HARNESS_TRIGGERS } from "./domainslib/manifest.mjs";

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
