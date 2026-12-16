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
import assert from "node:assert/strict";
import { driftRefusal, drift, enforceBare, repoSnapshot } from "./domainslib/repodrift.mjs";
import { appendFileSync, mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { pushGateAnswer } from "./domainslib/select.mjs";
import { jsonPlan, plan, printPlan } from "./domainslib/plan.mjs";
import { domainDrainSecs, domainTimeoutSecs, runCommand, runSelectedSuites } from "./domainslib/runone.mjs";
import { executionExitCode, runRequiresGate, runVerdictOutcome } from "./domainslib/outcomes.mjs";
import { manifestFail } from "./domainslib/manifest.mjs";
import { slotReexec } from "./suite-slots.mjs";

const BOOL_FLAGS = { "--all": "all", "--strict": "strict", "--json": "json", "--fallback-all": "fallbackAll" };
const VALUE_KEYS = { "--base": "base", "--root": "root", "--log": "log" };

function parseArgs(argv) {
  const opts = { mode: argv[0], base: "origin/main", all: false, strict: false, json: false, fallbackAll: false, root: process.cwd(), log: null };
  assert(["plan", "run"].includes(opts.mode), `the selector is invoked as ${JSON.stringify(opts.mode)}, and any other word falls through both branches of main() and runs every domain the manifest names instead of the plan this diff asks for`);
  for (let i = 1; i < argv.length; i++) {
    const arg = argv[i];
    if (BOOL_FLAGS[arg]) opts[BOOL_FLAGS[arg]] = true;
    else if (VALUE_KEYS[arg]) {
      assert(argv[i + 1]?.length > 0, `${arg} was given ${JSON.stringify(argv[i + 1])} as its value, and a flag with no value takes whatever it finds next, so a path the caller never wrote reaches the plan`);
      opts[VALUE_KEYS[arg]] = argv[++i];
    } else manifestFail(`unknown argument ${arg}`);
  }
  if (opts.fallbackAll) {
    assert(opts.mode === "plan", `--fallback-all answers the push gate's scoped-or-all question and only plan mode carries it, and ${JSON.stringify(opts.mode)} mode would run the domains it planned instead of answering`);
    assert(opts.all === false && opts.json === false, `--fallback-all takes no --all or --json: its answer is the one line the hook reads, and a plan beside it reads as all`);
  }
  opts.root = resolve(opts.root);
  return opts;
}

async function execute(root, opts, result, logBase) {
  const contract = result?.contract ?? {};
  assert(contract.command?.length > 0, `the contract group runs after every selected domain and is judged by ${JSON.stringify(contract.command)}, and a plan without one reports a run that checked nothing across the domains`);
  assert(Array.isArray(contract.paths), `the summary line counts ${JSON.stringify(contract.paths)} cross-domain pins, and a plan whose contract carries no list prints a count the operator reads as "none"`);
  const notRun = [];
  const runOne = async (name, entry, requires, index) => {
    const gated = runRequiresGate({ root, opts }, name, requires, notRun);
    if (gated) {
      assert(gated === "fail" || gated === "skip", `the baked-tree gate answers ${JSON.stringify(gated)} for ${name}, and an answer that is neither refusal is read as a domain the gate let through`);
      return gated;
    }
    const outcome = await runVerdictOutcome(root, name, entry, await runCommand(root, { name, entry, index }, logBase));
    assert(["pass", "fail", "flaky"].includes(outcome), `the verdict for ${name} is ${JSON.stringify(outcome)}, and the tally counts anything else as neither a pass, a failure nor a flaky run, so a domain that ends there leaves the run short and the exit code 0`);
    return outcome;
  };
  const tally = await runSelectedSuites(result, runOne);
  const contractOk = await runOne("contract", { command: result.contract.command, tap: true, bite: false }, [], 0);
  const contractPaths = result.contract.paths;
  const contractWord = contractOk === "pass" ? "PASS" : contractOk === "flaky" ? "FLAKY" : "FAIL";
  process.stdout.write(`   contract group: ${contractWord} — ${contractPaths.length} cross-domain pins\n`);
  process.stdout.write(`   ${tally.passed.length} domain suites passed, ${tally.failed.length} failed, ${tally.flaky.length} flaky, ${notRun.length} could not run\n`);
  return executionExitCode(opts, tally, contractOk, notRun);
}

function slottedRun(args) {
  assert(Array.isArray(args), `admission is asked for the command line ${JSON.stringify(args)}, and a run re-execs itself with its own arguments; anything else re-execs a domain run that planned nothing`);
  const code = slotReexec({ argv: [process.execPath, fileURLToPath(import.meta.url), ...args], label: "domains" });
  assert(code === null || Number.isInteger(code), `the slotted run answered ${JSON.stringify(code)}; null means admission was not taken and the run continues here, and any other answer is the code this run has to exit with`);
  return code;
}

async function main() {
  const args = process.argv.slice(2);
  const opts = parseArgs(args);
  if (opts.mode === "plan" && opts.fallbackAll) {
    const answer = pushGateAnswer(opts.root, opts);
    assert(answer?.answer === "scoped" || answer?.answer === "all", `plan --fallback-all answers ${JSON.stringify(answer?.answer)} on stdout and the push gate reads that one line, so anything else is treated as all and an unscoped run is never silent`);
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
  const slotted = slottedRun(args);
  if (slotted !== null) process.exit(slotted);
  printPlan(result);
  const logBase = resolve(opts.root, opts.log || join(".scratch", "domains-run"));
  mkdirSync(dirname(logBase), { recursive: true });
  writeFileSync(logBase, "");
  const bare = enforceBare(opts.root);
  if (bare) {
    process.stderr.write(`${bare}\n`);
    process.exit(1);
  }
  const driftBefore = repoSnapshot(opts.root);
  const code = await execute(opts.root, opts, result, logBase);
  const driftAfter = repoSnapshot(opts.root);
  const changes = drift(driftBefore, driftAfter);
  assert(Array.isArray(changes), `the run is refused when the domains left the tree dirty, and ${typeof changes} carries no length, so a run that rewrote the manifest would exit with the code it passed`);
  if (changes.length) {
    const refusal = driftRefusal(changes, driftBefore, driftAfter);
    process.stderr.write(`${refusal}\n`);
    appendFileSync(logBase, `${refusal}\n`);
    process.exit(1);
  }
  process.exit(code);
}

export { runCommand, domainTimeoutSecs, domainDrainSecs } from "./domainslib/runone.mjs";
export { PUSH_HARNESS_TRIGGERS } from "./domainslib/manifest.mjs";

if (process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) {
  main().catch((e) => {
    process.stderr.write(`domains: ${e instanceof Error ? e.message : String(e)}\n`);
    process.exitCode = 1;
  });
}
