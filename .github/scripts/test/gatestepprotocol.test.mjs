/**
 * Seam: .github/scripts/test/gatestepprotocol.test.mjs — the gate-step line protocol (#2213):
 * the lines verify-local.sh and domains.mjs print are the only input parseBaselineOutput
 * (afk-run/src/afkq/afkq-baselineparse.mjs) accepts, so the REAL emitters' stdout is bound
 * to the REAL parser here. Every emitted line is either consumed by one of the five protocol
 * regexes or matched by a named ignorable pattern; a protocol-shaped line that no regex
 * matches is drift and fails the suite red. The mutated-fixture tests pin what the parser
 * does with drifted lines — it drops them without a verdict — so the drop is a decision on
 * record, not an accident. gate-verdict: lines are out of scope (their own pin) and named.
 */
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { run, withTempRepo, minimalPathDir } from "./verifylocal-helpers.mjs";
import { RUNNER, tempRepo } from "../../../harness/lib/domainmapkit.mjs";
import {
  parseBaselineOutput, BASELINE_STEP_HEADER, BASELINE_VERDICT_LINE,
  BASELINE_TOOK_LINE, BASELINE_CONTRACT_LINE, CANNOT_RUN_LINE,
} from "../../../afk-run/src/afkq/afkq-baselineparse.mjs";

const PROTOCOL = [
  ["step header", BASELINE_STEP_HEADER],
  ["took", BASELINE_TOOK_LINE],
  ["verdict", BASELINE_VERDICT_LINE],
  ["contract group", BASELINE_CONTRACT_LINE],
  ["cannot-run", CANNOT_RUN_LINE],
];
const LOOSE = [/^==/, /^\s*(PASS|FAIL|SKIP)/, /^\s*took\b/, /^\s*contract group\b/, /cannot run here/];
const IGNORABLE = [
  { id: "gate-verdict (out of scope, its own pin)", re: /^[ \t]*gate-verdict: / },
  { id: "the mirror's summary counters", re: /^ {3}\d+ passed, \d+ failed, \d+ skipped$/ },
  { id: "the mirror's failed and skipped lists", re: /^ {3}(failed|skipped): / },
  { id: "the mirror's limit footer", re: /^ {3}local only — / },
  { id: "the zanityledger step's own streamed output", re: /^ {3}zanity-ledger: / },
  { id: "the slot admission line", re: /^slot: / },
  { id: "the domains plan scope and RUN rows", re: /^ {3}(scope|RUN  )/ },
  { id: "the domains duration row", re: /^ {3}duration \S+ — \d+s$/ },
  { id: "the domains log-path row", re: /^ {3}log  \S+$/ },
  { id: "the verdict script's streamed line", re: /^ {3}suite-log-verdict: / },
  { id: "the verdict script's echoed TAP line", re: /^\s+(not ok \d+ - |# )/ },
  { id: "the solo re-run notice", re: /^\s+\S+ — re-running \d+ file\(s\) alone/ },
  { id: "the domains progress line", re: /^ {3}domains: / },
  { id: "the domains tally", re: /^ {3}\d+ domain suites passed, \d+ failed, \d+ flaky, \d+ could not run$/ },
];

function classify(raw) {
  for (const [id, re] of PROTOCOL) if (re.test(raw)) return { bucket: "protocol", id };
  for (const re of LOOSE) if (re.test(raw)) return { bucket: "drift" };
  for (const entry of IGNORABLE) if (entry.re.test(raw)) return { bucket: "ignorable", id: entry.id };
  return { bucket: "unknown" };
}

function bind(stdout, label) {
  for (const raw of stdout.split("\n")) {
    if (!raw.trim()) continue;
    const hit = classify(raw);
    assert.notEqual(hit.bucket, "drift", `${label}: a protocol-shaped line matches no parser regex — the emitter drifted and parseBaselineOutput would drop it without a verdict: ${JSON.stringify(raw)}`);
    assert.notEqual(hit.bucket, "unknown", `${label}: a line outside the protocol and outside every named ignorable pattern — classify it or fix the emitter: ${JSON.stringify(raw)}`);
  }
}

function mirrorSteps(stdout) {
  const steps = new Map();
  for (const raw of stdout.split("\n")) {
    const header = BASELINE_STEP_HEADER.exec(raw);
    if (header) steps.set(header[1], { verdict: null, line: null, secs: undefined });
    const took = BASELINE_TOOK_LINE.exec(raw);
    if (took && steps.has(took[1])) steps.get(took[1]).secs = Number(took[2]);
    const verdict = BASELINE_VERDICT_LINE.exec(raw);
    if (verdict && steps.has(verdict[2])) steps.set(verdict[2], { verdict: verdict[1], line: raw, secs: steps.get(verdict[2]).secs });
  }
  return steps;
}

function assertMirrorFiled(stdout, parsed, label) {
  for (const [step, seen] of mirrorSteps(stdout)) {
    assert.ok(parsed.census[step], `${label}: the emitter opened ${step} and the parser filed no census entry for it`);
    if (seen.verdict === null) continue;
    const expected = seen.verdict === "FAIL" && CANNOT_RUN_LINE.test(seen.line) ? "capability" : seen.verdict.toLowerCase();
    assert.equal(parsed.census[step].outcome, expected, `${label}: ${step} came back ${seen.verdict} and the census filed ${parsed.census[step].outcome}`);
    if (seen.secs !== undefined) assert.equal(parsed.stepSecs[step], seen.secs, `${label}: ${step} printed its timing and the parse lost it`);
  }
}

const captured = {};
let logDir;

function runDomains(dir, args) {
  const r = spawnSync(process.execPath, [RUNNER, ...args, "--root", dir, "--log", join(logDir, "run.log")], { cwd: dir, encoding: "utf8" });
  assert.equal(typeof r.stdout, "string");
  return r;
}

before(() => {
  logDir = mkdtempSync(join(tmpdir(), "gatestep-domains-"));
  withTempRepo((dir, g, script) => {
    g(["checkout", "-q", "-b", "feature"]);
    writeFileSync(join(dir, "app.mjs"), "export const BASE = 1;\nexport const NEXT = 2;\n");
    g(["add", "-A"]);
    g(["commit", "-q", "-m", "a clean change"]);
    captured.green = run(["--only", "comments", "--only", "zanityledger"], { cwd: dir, script, env: { VERIFY_BASE: "main" } });
    const home = mkdtempSync(join(tmpdir(), "gatestep-home-"));
    const bin = minimalPathDir(["git", "mktemp", "node", "sed", "grep"]);
    try {
      captured.red = run(["--only", "secrets", "--strict"], { cwd: dir, script, env: { VERIFY_BASE: "main", PATH: bin, HOME: home } });
    } finally {
      rmSync(home, { recursive: true, force: true });
      rmSync(bin, { recursive: true, force: true });
    }
  });
  const repo = tempRepo();
  try {
    repo.commit("herdr/test/example.mjs");
    captured.pass = runDomains(repo.dir, ["run", "--base", "HEAD~1"]);
    captured.plan = runDomains(repo.dir, ["plan", "--base", "HEAD~1"]);
  } finally {
    rmSync(repo.dir, { recursive: true, force: true });
  }
  const failed = tempRepo();
  try {
    failed.commit("test/contract-pin.test.mjs", "import { test } from 'node:test';\ntest('pin', () => { throw new Error('boom'); });\n");
    captured.fail = runDomains(failed.dir, ["run", "--base", "HEAD~1"]);
  } finally {
    rmSync(failed.dir, { recursive: true, force: true });
  }
});
after(() => rmSync(logDir, { recursive: true, force: true }));

test("#2213: verify-local's pass+skip stdout is fully bound — every line protocol or named ignorable, each step and its timing filed", () => {
  assert.equal(captured.green.status, 0, captured.green.out);
  bind(captured.green.stdout, "verify-local pass+skip");
  const parsed = parseBaselineOutput(captured.green.stdout);
  assertMirrorFiled(captured.green.stdout, parsed, "verify-local pass+skip");
  assert.equal(parsed.census.comments.outcome, "pass");
  assert.equal(parsed.census.zanityledger.outcome, "skip");
});

test("#2213: verify-local's strict capability line parses as a capability refusal, never as a red test", () => {
  assert.equal(captured.red.status, 1, captured.red.out);
  bind(captured.red.stdout, "verify-local strict capability");
  const parsed = parseBaselineOutput(captured.red.stdout);
  assertMirrorFiled(captured.red.stdout, parsed, "verify-local strict capability");
  assert.equal(parsed.census.secrets.outcome, "capability");
  assert.match(parsed.census.secrets.install, /^install gitleaks/, "the capability gap survives the parse whole");
  assert.deepEqual(parsed.failures, [], "a capability FAIL is a refusal, not a red test");
});

test("#2213: domains run's PASS contract line binds — contractFailed stays false and no red is filed", () => {
  assert.equal(captured.pass.status, 0, `${captured.pass.stdout}\n${captured.pass.stderr}`);
  bind(captured.pass.stdout, "domains run");
  assert.match(captured.pass.stdout, /^ {3}contract group: PASS — 1 cross-domain pins$/m, "the emitter prints the contract line the parser reads");
  assert.ok(BASELINE_CONTRACT_LINE.test("   contract group: PASS — 1 cross-domain pins"));
  const parsed = parseBaselineOutput(captured.pass.stdout);
  assert.equal(parsed.contractFailed, false);
  assert.deepEqual(parsed.failures, []);
});

test("#2213: the plan's RUN contract row never reaches the contract regex, and its SKIP rows file no red", () => {
  assert.equal(captured.plan.status, 0, `${captured.plan.stdout}\n${captured.plan.stderr}`);
  bind(captured.plan.stdout, "domains plan");
  assert.match(captured.plan.stdout, /^ {3}RUN  contract group — 1 always-run cross-domain pins$/m);
  assert.ok(!BASELINE_CONTRACT_LINE.test("   RUN  contract group — 1 always-run cross-domain pins"), "the plan's RUN row carries no colon — only run mode's contract group: line sets contractFailed");
  const parsed = parseBaselineOutput(captured.plan.stdout);
  assert.equal(parsed.contractFailed, false, "the plan's RUN row leaves the contract state untouched");
  const skip = captured.plan.stdout.split("\n").find((l) => /^ {3}SKIP \S+ — untouched/.test(l));
  assert.ok(skip && BASELINE_VERDICT_LINE.test(skip), "the plan's SKIP row matches the verdict regex and is consumed");
  assert.deepEqual(parsed.failures, [], "a plan SKIP row is a verdict no-op that files no red");
});

test("#2213: domains run's FAIL contract line sets contractFailed and files the contract row as a failure", () => {
  assert.equal(captured.fail.status, 1, `${captured.fail.stdout}\n${captured.fail.stderr}`);
  bind(captured.fail.stdout, "domains contract-fail");
  assert.match(captured.fail.stdout, /^ {3}contract group: FAIL — 1 cross-domain pins$/m);
  const parsed = parseBaselineOutput(captured.fail.stdout);
  assert.equal(parsed.contractFailed, true, "the contract group's FAIL line sets the state main-red-evidence reads");
  assert.ok(parsed.failures.some((f) => f.name === "contract"), "the FAIL contract row is filed as a failure");
  assert.equal(parsed.failing, "contract");
});

const MUTATIONS = [
  { line: "=== comments", finding: "a header the step regex refuses — the step leaves the census entirely" },
  { line: "   FAIL comments - banned comment found", finding: "a hyphen where the em dash belongs — the red verdict is dropped whole" },
  { line: "   took comments 3.5s", finding: "a non-integer timing — the parse loses the duration without a word" },
  { line: "   contract group: fail — 3 cross-domain pins", finding: "a lowercase verdict — a failed contract group reads as passed" },
];
const baseline = "== comments\n   took comments 0s\n   PASS comments\n== contract\n   contract group: PASS — 1 cross-domain pins";

for (const [i, set] of [MUTATIONS.slice(0, 2), MUTATIONS.slice(2)].entries()) {
  test(`#2213 mutated emitter fixture set ${i + 1}: a drifted line turns the binding red, and the parser's silent drop of it is pinned as the finding`, () => {
    const clean = parseBaselineOutput(baseline);
    for (const { line, finding } of set) {
      assert.equal(classify(line).bucket, "drift", `the binding must flag ${JSON.stringify(line)} as drift — this is how a drifted producer line goes red`);
      assert.throws(() => bind(`${baseline}\n${line}`, "mutated"), /emitter drifted/, `${JSON.stringify(line)} must fail the binding red`);
      assert.deepEqual(parseBaselineOutput(`${baseline}\n${line}`), clean, `FINDING (#2213): the parser swallows ${JSON.stringify(line)} without a verdict — ${finding}; naming both sides is a follow-up ticket, not a fix here`);
    }
  });
}