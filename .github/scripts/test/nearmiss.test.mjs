import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const SCRIPT = resolve(import.meta.dirname, "..", "near-miss-report.mjs");
const nd = (rows) => `${rows.map((r) => JSON.stringify(r)).join("\n")}\n`;

const fixture = () => {
  const dir = mkdtempSync(join(tmpdir(), "nearmiss-"));
  writeFileSync(join(dir, "run.ndjson"), nd([{ ev: "run", deadline: "--test-timeout=120000" }, { ev: "watchdog", afterMs: 1 }]));
  writeFileSync(
    join(dir, "A.1.tests.ndjson"),
    nd([
      { ev: "fail", file: "t/assert.test.mjs", name: "asserts", durationMs: 5, failureType: "testCodeFailure", code: "ERR_ASSERTION" },
      { ev: "fail", file: "t/slow.test.mjs", name: "hits deadline", durationMs: 120000, failureType: "testTimeoutFailure" },
      { ev: "fail", file: "t/crash.test.mjs", name: "crashes", durationMs: 9, failureType: "testCodeFailure", signal: "SIGSEGV" },
      { ev: "fail", file: "t/cancel.test.mjs", name: "cancelled", durationMs: 1, failureType: "cancelledByParent" },
      { ev: "fail", file: "t/exit.test.mjs", name: "exits", durationMs: 1, failureType: "testCodeFailure", code: "ERR_TEST_FAILURE", exitCode: 1 },
      { ev: "pass", file: "t/ok.test.mjs", name: "slowish", durationMs: 70000 },
    ]),
  );
  writeFileSync(
    join(dir, "files.ndjson"),
    nd([
      { ev: "file-start", file: "t/ok.test.mjs", t: "2025-01-01T00:00:00.000Z" },
      { ev: "file-start", file: "t/assert.test.mjs", t: "2025-01-01T00:00:01.000Z" },
      { ev: "file-end", file: "t/assert.test.mjs", t: "2025-01-01T00:00:02.000Z" },
      { ev: "file-end", file: "t/ok.test.mjs", t: "2025-01-01T00:00:03.000Z" },
      { ev: "file-start", file: "t/hung.test.mjs", t: "2025-01-01T00:00:04.000Z" },
    ]),
  );
  return dir;
};

const report = (dir, extra = {}) => spawnSync(process.execPath, [SCRIPT], { env: { ...process.env, SUITE_TELEMETRY_DIR: dir, ...extra }, encoding: "utf8" });

test("near-miss report: one classification line per red class", () => {
  const out = report(fixture());
  assert.equal(out.status, 0);
  for (const line of ["- assertion: t/assert.test.mjs", "- deadline-hit: t/slow.test.mjs", "- crash/signal: t/crash.test.mjs", "- watchdog-kill: t/hung.test.mjs", "- watchdog-kill: t/cancel.test.mjs", "- crash/signal: t/exit.test.mjs"]) assert.ok(out.stdout.includes(line), line);
  assert.match(out.stdout, /slowish \| t\/ok.test.mjs \| 70000/);
  assert.match(out.stdout, /A \| 2/);
});

test("near-miss report: the wait section appears only with wait records and flags over-25% waits", () => {
  const dir = fixture();
  assert.doesNotMatch(report(dir).stdout, /Waits over/);
  writeFileSync(join(dir, "waits.1.ndjson"), nd([{ what: "widget", budgetMs: 1000, waitedMs: 300, outcome: "ok" }, { what: "quick", budgetMs: 1000, waitedMs: 100, outcome: "ok" }]));
  const out = report(dir).stdout;
  assert.match(out, /widget \| ok \| 300 \| 1000 \| 30/);
  assert.doesNotMatch(out, /quick/);
});

test("near-miss report: writes the job summary, tolerates a missing directory, exits 0", () => {
  const dir = fixture();
  const summary = join(dir, "summary.md");
  assert.equal(report(dir, { GITHUB_STEP_SUMMARY: summary }).status, 0);
  assert.match(readFileSync(summary, "utf8"), /## Near-miss report/);
  assert.equal(report(join(dir, "absent")).status, 0);
  assert.equal(report("").status, 0);
});

test("near-miss report: malformed NDJSON lines are skipped and the exit stays 0", () => {
  const dir = fixture();
  writeFileSync(join(dir, "B.2.tests.ndjson"), "{not json\n");
  const out = report(dir);
  assert.equal(out.status, 0);
  assert.match(out.stdout, /- assertion: t\/assert.test.mjs/);
});
