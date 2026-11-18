/**
 * #512/#526: the report owns repowise init — absent config inits first,
 * a present config never re-inits, and a refused ingest re-inits once and
 * retries the identical argv before landing measured.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { gitFixture, green, run } from "./report-helpers.mjs";

test("#512 the report initializes the index itself when .repowise/config.yaml is absent — init first, then one ingest with both captures", () => {
  const f = gitFixture();
  try {
    const out = join(f.dir, "reports");
    const r = run(["--trace", "--out", out], { ...green(f), REPORT_V8TOLCOV: f.v8tolcov }, f.dir);
    assert.equal(r.status, 0, r.stdout + r.stderr);
    const calls = readFileSync(join(f.dir, "bin", "repowise-calls.txt"), "utf8").trim().split("\n");
    assert.equal(calls[0], "init --no-editor-setup", "init runs first — ingest needs an index, and the report owns the prerequisite (no editor files: --no-editor-setup)");
    assert.equal(
      calls[1],
      calls[1].match(/^coverage add \S+coverage\/js-lcov\.info \S+coverage\/bashcov-lcov\.info$/)?.[0],
      "then one ingest carrying both captures",
    );
    const summary = readFileSync(join(out, "SUMMARY.md"), "utf8");
    assert.match(summary, /coverage basis: measured — coverage\/js-lcov\.info \(V8 line coverage including spawned child processes\) and coverage\/bashcov-lcov\.info \(the bash tracer's candidate lines\) were ingested before scoring/);
    assert.match(summary, /for \.mjs and shell \(bin\/\*\.sh\) files the untested column is a coverage measurement/, "the basis names both measured languages — the wording this ticket exists to land");
  } finally {
    rmSync(f.dir, { recursive: true, force: true });
  }
});

test("#512 a report on an already-initialized index never calls init", () => {
  const f = gitFixture();
  mkdirSync(join(f.dir, ".repowise"));
  writeFileSync(join(f.dir, ".repowise", "config.yaml"), "present: true\n");
  try {
    const out = join(f.dir, "reports");
    const r = run(["--trace", "--out", out], { ...green(f), REPORT_V8TOLCOV: f.v8tolcov }, f.dir);
    assert.equal(r.status, 0, r.stdout + r.stderr);
    const calls = readFileSync(join(f.dir, "bin", "repowise-calls.txt"), "utf8").trim().split("\n");
    assert.ok(!calls.some((c) => c.startsWith("init ")), "the marker short-circuits init — no redundant index build per run");
    assert.ok(calls.some((c) => c.startsWith("coverage add ")), "the ingest still runs");
  } finally {
    rmSync(f.dir, { recursive: true, force: true });
  }
});

test("#526 a present .repowise/config.yaml does not keep a refused ingest down: the run re-inits once, retries the identical argv and lands measured", () => {
  const f = gitFixture();
  mkdirSync(join(f.dir, ".repowise"));
  writeFileSync(join(f.dir, ".repowise", "config.yaml"), "present: true\n");
  try {
    const out = join(f.dir, "reports");
    const r = run(["--trace", "--out", out], { ...green(f), REPORT_V8TOLCOV: f.v8tolcov, FAKE_COVERAGE_REFUSES_ONCE: "1" }, f.dir);
    assert.equal(r.status, 0, r.stdout + r.stderr);
    const calls = readFileSync(join(f.dir, "bin", "repowise-calls.txt"), "utf8").trim().split("\n");
    const adds = calls.map((c, i) => (c.startsWith("coverage add ") ? i : -1)).filter((i) => i !== -1);
    const initAt = calls.findIndex((c) => c.startsWith("init "));
    assert.equal(adds.length, 2, "the ingest ran twice — the original and the post-re-init retry");
    assert.ok(initAt > adds[0] && initAt < adds[1], "init sits between the two ingests — the config.yaml marker still keeps it off the happy path");
    assert.equal(calls[initAt], "init --no-editor-setup", "the repair is the same no-editor-setup init the absent-config path runs");
    assert.equal(calls[adds[1]], calls[adds[0]], "the retry carries the identical argv — the refusal was the index, never the capture");
    const summary = readFileSync(join(out, "SUMMARY.md"), "utf8");
    assert.match(summary, /coverage basis: measured — coverage\/js-lcov\.info \(V8 line coverage including spawned child processes\) and coverage\/bashcov-lcov\.info/, "one run on an index that refused the first ingest still lands measured");
    const log = readFileSync(join(out, "coverage-ingest.log"), "utf8");
    assert.match(log, /coverage add exited 1/, "the log names the refusal and its exit");
    assert.match(log, /running 'repowise init --no-editor-setup' once and retrying the same ingest/, "the log says a re-init happened and why — a reader can still tell a broken ingest from an absent capture");
  } finally {
    rmSync(f.dir, { recursive: true, force: true });
  }
});
