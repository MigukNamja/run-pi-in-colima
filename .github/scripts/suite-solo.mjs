import { spawnSync } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { loadavg, tmpdir } from "node:os";
import { dirname, isAbsolute, join, resolve } from "node:path";

import { deadlineFlag } from "./suite-guard.mjs";

export const FLAKY_EXIT = 7;

const NOT_OK_RE = /^\s*not ok \d/;
const LOCATION_RE = /^\s*location: '([^']+):\d+:\d+'\s*$/;
const BLOCK_END_RE = /^\s*\.\.\.\s*$/;
const INLINE_FILE_RE = /\S+\.test\.[cm]?js/;
const LOOKAHEAD = 40;
const SOLO_GRACE_MS = 60000;

const locationOf = (lines, i) => {
  for (let j = i + 1; j < Math.min(lines.length, i + LOOKAHEAD); j += 1) {
    const m = lines[j].match(LOCATION_RE);
    if (m) return m[1];
    if (BLOCK_END_RE.test(lines[j])) return null;
  }
  return null;
};

export function failingFiles(tapText, { exists = existsSync, resolvePath = resolve } = {}) {
  const lines = tapText.split("\n");
  const files = [];
  const seen = new Set();
  let unattributed = 0;
  for (let i = 0; i < lines.length; i += 1) {
    if (!NOT_OK_RE.test(lines[i])) continue;
    const located = locationOf(lines, i);
    const inline = lines[i].match(INLINE_FILE_RE);
    const raw = located || (inline ? inline[0] : null);
    if (raw) {
      const file = resolvePath(isAbsolute(raw) ? raw : join(process.cwd(), raw));
      if (seen.has(file)) continue;
      if (exists(file)) {
        seen.add(file);
        files.push(file);
        continue;
      }
    }
    unattributed += 1;
  }
  return { files, unattributed };
}

export function runSolo(file, { env = process.env, timeoutMs = 120000 } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "suite-solo-"));
  const childEnv = { ...env, TMPDIR: dir };
  delete childEnv.NODE_TEST_CONTEXT;
  delete childEnv.NODE_V8_COVERAGE;
  try {
    const child = spawnSync(process.execPath, ["--test", deadlineFlag(env), file], {
      cwd: process.cwd(),
      env: childEnv,
      timeout: timeoutMs + SOLO_GRACE_MS,
      encoding: "utf8",
    });
    return child.status ?? 1;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

export const flakyLedger = (env = process.env) => env.CEZAR_FLAKY_LEDGER || join("tmp", "flaky-ledger.ndjson");

export function flakyRecord(file, { ledger = flakyLedger(), step = "npm-test", env = process.env } = {}) {
  const entry = { type: "flaky-test", test: file, runId: env.CEZ_RUN_ID ?? "", step, loadavg: loadavg(), ts: new Date().toISOString() };
  try {
    mkdirSync(dirname(ledger), { recursive: true });
    appendFileSync(ledger, `${JSON.stringify(entry)}\n`);
  } catch {
    return null;
  }
  return ledger;
}

export function soloRerun(files, { env = process.env, ledger = flakyLedger(env), run = runSolo, write = (line) => process.stderr.write(`${line}\n`) } = {}) {
  const flaky = [];
  const real = [];
  for (const file of files) {
    write(`test-parallel: re-running ${file} alone (#1415)`);
    const code = run(file, { env });
    if (code !== 0) {
      real.push(file);
      continue;
    }
    flaky.push(file);
    const path = flakyRecord(file, { ledger, env });
    write(`test-parallel: flaky: ${file} failed in the shards but passes alone; not counted (ledger ${path ?? "unwritten"})`);
  }
  return { flaky, real };
}

export const flakyVerdictLine = (flaky) =>
  `# FLAKY: ${flaky.length} test file${flaky.length === 1 ? "" : "s"} failed in the shards but passed solo (${flaky.join(", ")}) — exit ${FLAKY_EXIT}, distinguishable from green (0) and red (1)`;
