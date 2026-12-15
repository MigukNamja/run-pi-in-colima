import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { awaitCond } from "../harness/lib/awaitcond.mjs";

const records = (dir) => readdirSync(dir).filter((f) => f.startsWith("waits.")).flatMap((f) => readFileSync(join(dir, f), "utf8").trim().split("\n").map((l) => JSON.parse(l)));

test("a timed-out wait throws what it waited for and leaves a record", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "awaitcond-"));
  t.mock.property(process, "env", { ...process.env, SUITE_TELEMETRY_DIR: dir });
  await assert.rejects(awaitCond("the widget", () => false, { budgetMs: 30, intervalMs: 5, observe: () => "state-x" }), /the widget.*state-x/);
  const [rec] = records(dir);
  assert.equal(rec.what, "the widget");
  assert.equal(rec.outcome, "timeout");
  assert.equal(rec.budgetMs, 30);
  assert.ok(rec.polls >= 2);
  assert.equal(rec.lastObserved, "state-x");
  assert.equal(typeof rec.loadavg1, "number");
  rmSync(dir, { recursive: true, force: true });
});

test("a near-miss success is recorded", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "awaitcond-"));
  t.mock.property(process, "env", { ...process.env, SUITE_TELEMETRY_DIR: dir });
  let clock = 0;
  t.mock.method(performance, "now", () => clock);
  await awaitCond("slow", () => (clock += 20) >= 60, { budgetMs: 200, intervalMs: 5 });
  const rec = records(dir).at(-1);
  assert.equal(rec.outcome, "ok");
  assert.equal(rec.waitedMs, 60, "the row carries the waited time the fake clock reached");
  rmSync(dir, { recursive: true, force: true });
});

test("telemetry unset writes nothing", async () => {
  delete process.env.SUITE_TELEMETRY_DIR;
  assert.equal(await awaitCond("x", () => true, { budgetMs: 10, intervalMs: 1 }), true);
  assert.deepEqual(readdirSync(tmpdir()).filter((f) => f.startsWith("waits.")), []);
});

test("without intervalMs the poll backs off from 5 ms and caps at 200 ms", async () => {
  let polls = 0;
  await assert.rejects(awaitCond("never", () => { polls += 1; return false; }, { budgetMs: 700 }), /never/);
  assert.ok(polls >= 6 && polls <= 16, `polls ${polls}`);
});

test("without budgetMs the wait is bounded by the per-test backstop", async (t) => {
  t.mock.property(process, "env", { ...process.env, SUITE_TEST_TIMEOUT_MS: "60" });
  await assert.rejects(awaitCond("never", () => false, {}), /of 60ms waiting for never/);
});

test("an async check is awaited", async () => {
  let n = 0;
  assert.equal(await awaitCond("async", async () => (n += 1) >= 3, { budgetMs: 1000, intervalMs: 1 }), true);
  assert.equal(n, 3);
});