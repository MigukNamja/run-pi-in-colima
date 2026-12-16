import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { loadavg, tmpdir } from "node:os";
import { dirname, isAbsolute, join, resolve } from "node:path";

import { deadlineFlag, suiteTestTimeoutMs } from "./suite-guard.mjs";
import { killGroupPid } from "./suite-procgroup.mjs";
import { withoutRepoLocation } from "./suiteclone.mjs";

export const FLAKY_EXIT = 7;

const NOT_OK_RE = /^\s*not ok \d/;
const LOCATION_RE = /^\s*location: '([^']+):\d+:\d+'\s*$/;
const BLOCK_END_RE = /^\s*\.\.\.\s*$/;
const INLINE_FILE_RE = /\S+\.test\.[cm]?js/;
const BLOCK_SCALAR_RE = /^(\s*)[\w-]+: [|>][-+]?\s*$/;
const LOOKAHEAD = 40;
const SOLO_GRACE_MS = 60000;

const locationOf = (lines, i) => {
  assert(Array.isArray(lines) && Number.isInteger(i) && i >= 0, `locationOf scans ${typeof lines} from index ${i}; failingFiles hands it the shard's TAP split on newlines and the index of a "not ok" line, and anything else reads a neighbouring line as this failure's location`);
  for (let j = i + 1; j < Math.min(lines.length, i + LOOKAHEAD); j += 1) {
    const m = lines[j].match(LOCATION_RE);
    if (m) {
      assert(m[1] !== "", `locationOf found an empty location at ${JSON.stringify(lines[j])}; the path is what soloRerun re-runs, and an empty one resolves to no location at all, so the file that timed out is counted unattributed and the run is red instead of FLAKY`);
      return m[1];
    }
    if (BLOCK_END_RE.test(lines[j])) return null;
  }
  return null;
};

const scalarStep = (line, indent) => {
  assert(typeof line === "string" && Number.isInteger(indent) && indent >= -1, `scalarStep reads ${JSON.stringify(line)} against a block indent of ${indent}; failingFiles carries the indent from line to line and starts it at -1, and a value outside that makes the indent comparison NaN, so no nested block is ever skipped`);
  if (indent >= 0 && (!line.trim() || line.match(/^\s*/)[0].length > indent)) return { indent, skip: true };
  const scalar = line.match(BLOCK_SCALAR_RE);
  const step = { indent: scalar ? scalar[1].length : -1, skip: Boolean(scalar) };
  assert(Number.isInteger(step.indent), `scalarStep answered indent ${step.indent} for ${JSON.stringify(line)}; the caller stores that and compares the next line against it, and a value that is not a whole number skips no nested block, so a "not ok" quoted inside an error block is read as a shard result`);
  return step;
};

const attribute = (lines, i, { exists, resolvePath }) => {
  assert(typeof exists === "function" && typeof resolvePath === "function", `attribute asks ${typeof exists} whether a located file is on disk and ${typeof resolvePath} to make its path absolute; failingFiles passes existsSync and resolve, or the test's own pair, and a caller that hands over something else throws in the pass that classifies a shard's failures`);
  assert(Number.isInteger(i) && i >= 0 && i < lines.length, `attribute reads line ${i} of ${lines.length}; failingFiles passes the index of a "not ok" line, and an index outside it dereferences a line that is not there`);
  const located = locationOf(lines, i);
  const inline = lines[i].match(INLINE_FILE_RE);
  const raw = located || (inline ? inline[0] : null);
  if (!raw) return null;
  const file = resolvePath(isAbsolute(raw) ? raw : join(process.cwd(), raw));
  return { file, found: exists(file) };
};

export function failingFiles(tapText, { exists = existsSync, resolvePath = resolve } = {}) {
  assert(typeof tapText === "string", `failingFiles was handed ${typeof tapText} of shard output; test-parallel joins a shard's captured chunks before calling it, and anything else throws in the pass that decides which files are re-run alone`);
  const lines = tapText.split("\n");
  const files = [];
  const seen = new Set();
  let unattributed = 0;
  let scalarIndent = -1;
  for (let i = 0; i < lines.length; i += 1) {
    const step = scalarStep(lines[i], scalarIndent);
    scalarIndent = step.indent;
    if (step.skip || !NOT_OK_RE.test(lines[i])) continue;
    const hit = attribute(lines, i, { exists, resolvePath });
    if (hit && seen.has(hit.file)) continue;
    if (hit?.found) {
      seen.add(hit.file);
      files.push(hit.file);
    } else unattributed += 1;
  }
  assert(Array.isArray(files) && Number.isInteger(unattributed) && unattributed >= 0, `failingFiles answered ${typeof files} and ${unattributed} unattributed; test-parallel spreads files into the set it re-runs solo and adds unattributed across shards, and a total that is not a whole count reads failures it could not attribute as a clean run`);
  return { files, unattributed };
}

export function soloBudgetFits(files, { env = process.env, budgetMs } = {}) {
  assert(Array.isArray(files), `the re-run's budget is spread over ${typeof files} files; the caller hands it the files failingFiles located, and a non-array has no length, so the budget every file shares is NaN`);
  assert(budgetMs === undefined || (Number.isFinite(budgetMs) && budgetMs >= 0), `the re-run's whole-run budget is ${JSON.stringify(budgetMs)}ms; a bound that is not a finite non-negative number reaches setTimeout as NaN and either never fires or fires at once, killing every file's re-run`);
  if (budgetMs === undefined) return true;
  return files.length === 0 || budgetMs >= suiteTestTimeoutMs(env) + SOLO_GRACE_MS;
}

export function soloRerunBudget(files, { env = process.env, budgetMs } = {}) {
  assert(Array.isArray(files), `the re-run budget is spread over ${typeof files} files; the caller hands it the files failingFiles located, and a non-array has no length, so the budget every file shares is NaN`);
  const fits = soloBudgetFits(files, { env, budgetMs });
  assert(fits, `the caller asked for ${files.length} solo re-runs under a whole-run budget of ${budgetMs}ms, and one re-run alone needs ${suiteTestTimeoutMs(env) + SOLO_GRACE_MS}ms; a budget below that kills the first file before node's own --test-timeout fires, so it comes back a hard failure instead of the named timeout`);
  const endsAt = budgetMs === undefined ? Infinity : performance.now() + budgetMs;
  assert(Number.isFinite(endsAt) || endsAt === Infinity, `the re-run's deadline is ${endsAt}; a non-finite one makes every later comparison NaN, and the loop would neither re-run nor stop`);
  return { endsAt };
}

const soloBound = (env, { timeoutMs, budgetMs }) => {
  assert(Number.isInteger(timeoutMs) && timeoutMs > 0, `soloBound gives the re-run ${timeoutMs + SOLO_GRACE_MS}ms; spawnSync refuses a timeout that is not an unsigned integer with ERR_OUT_OF_RANGE, and that throw lands in the pass that classifies a shard's failures instead of reporting which file was flaky`);
  assert(budgetMs === undefined || (Number.isFinite(budgetMs) && budgetMs > 0), `the re-run's bound is ${JSON.stringify(budgetMs)}ms; a bound that is not a finite positive number reaches spawnSync as NaN, which reads as no bound at all, and a re-run of a stalling file then outlives the deadline that asked for it`);
  if (budgetMs === undefined) {
    assert(timeoutMs + SOLO_GRACE_MS > suiteTestTimeoutMs(env), `soloBound kills the child at ${timeoutMs + SOLO_GRACE_MS}ms but hands it a --test-timeout of ${suiteTestTimeoutMs(env)}ms: node's own deadline has to fire first, or a solo rerun that is merely slow is killed by the bound and comes back as a hard failure instead of the named timeout that says which file was slow`);
  }
  return budgetMs === undefined ? timeoutMs + SOLO_GRACE_MS : Math.min(timeoutMs + SOLO_GRACE_MS, budgetMs);
};

export const runSolo = (file, { env = process.env, timeoutMs = suiteTestTimeoutMs(env), budgetMs } = {}) => {
  assert(typeof file === "string" && file !== "", `runSolo spawns node --test on ${JSON.stringify(file)}; failingFiles only lists files it found on disk, and an empty path runs the working directory's tests instead, so one flaky file re-runs the whole suite`);
  const dir = mkdtempSync(join(tmpdir(), "suite-solo-"));
  try {
    const bound = soloBound(env, { timeoutMs, budgetMs });
    assert(bound > 0, `runSolo bounds the re-run of ${file} at ${bound}ms; a budget left over from the deadline that called it can be a millisecond, and a bound that low kills the child before node prints a single verdict, so a file that would have passed alone comes back a failure`);
    const childEnv = { ...withoutRepoLocation(env), TMPDIR: dir };
    delete childEnv.NODE_TEST_CONTEXT;
    delete childEnv.NODE_V8_COVERAGE;
    const child = spawnSync(process.execPath, ["--test", deadlineFlag(env), file], {
      cwd: process.cwd(),
      env: childEnv,
      timeout: bound,
      encoding: "utf8",
      stdio: "ignore",
      detached: true,
    });
    if (child.pid && (child.signal || child.error?.code === "ETIMEDOUT")) killGroupPid(child.pid, "SIGKILL");
    return child.status ?? 1;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
};

export const flakyLedger = (env = process.env) => {
  assert(typeof env === "object" && env !== null, `flakyLedger reads CEZAR_FLAKY_LEDGER off ${typeof env}; the runner passes process.env and the tests a fixture, and a caller that passes anything else reads no ledger path at all and writes every flaky record to the default`);
  const ledger = env.CEZAR_FLAKY_LEDGER || join("tmp", "flaky-ledger.ndjson");
  assert(typeof ledger === "string" && ledger.trim() !== "", `CEZAR_FLAKY_LEDGER is set to ${JSON.stringify(env.CEZAR_FLAKY_LEDGER)}, which is truthy and therefore wins over the default; a blank path fails every append, flakyRecord swallows it and returns null, and the flaky line then reports the ledger as unwritten for the rest of the run`);
  return ledger;
};

export function flakyRecord(file, { ledger = flakyLedger(), step = "npm-test", env = process.env } = {}) {
  assert(typeof file === "string" && file !== "", `flakyRecord writes ${JSON.stringify(file)} as the record's test field; that field is what the ledger is read back to name the file that passed alone, and a blank one records a flake no one can attribute`);
  assert(typeof ledger === "string" && ledger !== "", `flakyRecord appends to ${JSON.stringify(ledger)}; a blank path fails the append, the catch below turns it into a null the caller prints as "unwritten", and every flaky record of the run is dropped without a sound`);
  try {
    const entry = { type: "flaky-test", test: file, runId: env.CEZ_RUN_ID ?? "", step, loadavg: loadavg(), ts: new Date().toISOString() };
    mkdirSync(dirname(ledger), { recursive: true });
    appendFileSync(ledger, `${JSON.stringify(entry)}\n`);
  } catch {
    return null;
  }
  return ledger;
}

export function soloRerun(files, { env = process.env, ledger = flakyLedger(env), run = runSolo, write = (line) => process.stderr.write(`${line}\n`), label = "test-parallel", budgetMs } = {}) {
  assert(Array.isArray(files) && files.every((f) => typeof f === "string" && f !== ""), `soloRerun re-runs ${JSON.stringify(files)}; test-parallel passes the set of files failingFiles located on disk, and a blank entry re-runs the working directory rather than one test`);
  assert(typeof run === "function" && typeof write === "function", `soloRerun was given run=${typeof run} and write=${typeof write}; run is what sorts a file into flaky or real, and write is the stderr line that says a file was re-run alone — without it the run takes three times as long and says nothing`);
  assert(typeof label === "string" && label !== "", `soloRerun signs every line it writes with ${JSON.stringify(label)}; the gate's run and npm test both re-run these files and an empty label leaves a line no reader can tie to either`);
  const { endsAt } = soloRerunBudget(files, { env, budgetMs });
  const flaky = [];
  const real = [];
  for (const file of files) {
    const left = endsAt - performance.now();
    if (left <= 0) {
      write(`${label}: the re-run's budget ran out before ${file}; it stays a failure (#2155)`);
      real.push(file);
      continue;
    }
    write(`${label}: re-running ${file} alone (#1415)`);
    const code = run(file, { env, budgetMs: Math.min(left, suiteTestTimeoutMs(env) + SOLO_GRACE_MS) });
    if (code !== 0) {
      real.push(file);
      continue;
    }
    flaky.push(file);
    const path = flakyRecord(file, { ledger, env });
    write(`${label}: flaky: ${file} failed in the shards but passes alone; not counted (ledger ${path ?? "unwritten"})`);
  }
  return { flaky, real };
}

export const flakyVerdictLine = (flaky) => {
  assert(Array.isArray(flaky) && flaky.length > 0, `flakyVerdictLine was asked about ${flaky?.length} files; test-parallel returns before this line when nothing passed solo, and a zero-length call prints "# FLAKY: 0 test files" and exits 7 for a run that had no flaky file at all`);
  assert(flaky.every((f) => typeof f === "string" && f !== ""), `flakyVerdictLine names ${JSON.stringify(flaky)}; the line is the reader's only list of the files that failed in the shards and passed alone, and a blank entry leaves one of them unnamed`);
  return `# FLAKY: ${flaky.length} test file${flaky.length === 1 ? "" : "s"} failed in the shards but passed solo (${flaky.join(", ")}) — exit ${FLAKY_EXIT}, distinguishable from green (0) and red (1)`;
};
