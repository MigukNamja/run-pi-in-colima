/**
 * The run's verdict mapping (#423): the failing suite's TAP counts, the
 * health gate's pass/fail/skip exits, the unresolvable-base skip, repowise
 * health and the complexity gate failing the run on their own, and --only
 * narrowing.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { fixture, green, run } from "./report-helpers.mjs";

test("#423 a failing suite fails the run and names the TAP counts", () => {
  const f = fixture();
  try {
    const out = join(f.dir, "reports");
    const r = run(["--out", out], green(f, { FAKE_SUITE_RC: "1" }));
    assert.equal(r.status, 1, r.stdout + r.stderr);
    assert.match(r.stdout, /FAIL tests/);
    assert.match(r.stdout, /failed: tests/);
    assert.match(readFileSync(join(out, "SUMMARY.md"), "utf8"), /FAIL.*`tests`.*# tests 3/);
  } finally {
    rmSync(f.dir, { recursive: true, force: true });
  }
});

test("#423 the health gate's three exits map to pass, fail and skip", () => {
  const f = fixture();
  try {
    const failOut = join(f.dir, "gate-fail");
    const failed = run(["--only", "health", "--out", failOut], green(f, { FAKE_GATE_RC: "1" }));
    assert.equal(failed.status, 1, failed.stdout + failed.stderr);
    assert.match(failed.stdout, /FAIL health gate/);

    const skipOut = join(f.dir, "gate-skip");
    const skipped = run(["--only", "health", "--out", skipOut], green(f, { FAKE_GATE_RC: "2" }));
    assert.equal(skipped.status, 0, skipped.stdout + skipped.stderr);
    assert.match(skipped.stdout, /SKIP health gate — not evaluable \(repowise exit 2\)/);
  } finally {
    rmSync(f.dir, { recursive: true, force: true });
  }
});

test("#423 an unresolvable base SKIPS the gate instead of failing the report", () => {
  const f = fixture();
  try {
    const out = join(f.dir, "reports");
    const r = run(["--out", out], green(f, { REPORT_BASE: "no-such-base-ref" }));
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.match(r.stdout, /SKIP health gate — base no-such-base-ref does not resolve/);
  } finally {
    rmSync(f.dir, { recursive: true, force: true });
  }
});

test("#423 repowise health and the complexity gate each fail the run on their own", () => {
  const f = fixture();
  try {
    const healthOut = join(f.dir, "health-fail");
    const h = run(["--only", "health", "--out", healthOut], green(f, { FAKE_HEALTH_RC: "1" }));
    assert.equal(h.status, 1, h.stdout + h.stderr);
    assert.match(h.stdout, /FAIL code health — repowise health exited 1/);

    const complexityOut = join(f.dir, "complexity-fail");
    const c = run(["--only", "health", "--out", complexityOut], green(f, { FAKE_COMPLEXITY_RC: "1" }));
    assert.equal(c.status, 1, c.stdout + c.stderr);
    assert.match(c.stdout, /FAIL complexity/);
  } finally {
    rmSync(f.dir, { recursive: true, force: true });
  }
});

test("#423 --only narrows the run to the named report", () => {
  const f = fixture();
  try {
    const healthOnly = join(f.dir, "health-only");
    const h = run(["--only", "health", "--out", healthOnly], green(f));
    assert.equal(h.status, 0, h.stdout + h.stderr);
    assert.ok(!existsSync(join(healthOnly, "tests.log")), "--only health runs no suite");
    assert.ok(!existsSync(join(healthOnly, "coverage")), "--only health writes no coverage tree");

    const testsOnly = join(f.dir, "tests-only");
    const t = run(["--only", "tests", "--out", testsOnly], green(f));
    assert.equal(t.status, 0, t.stdout + t.stderr);
    assert.ok(!existsSync(join(testsOnly, "complexity.txt")), "--only tests runs no complexity gate");
    assert.ok(!existsSync(join(testsOnly, "code-health.md")), "--only tests skips the health pass");
    assert.ok(existsSync(join(testsOnly, "js-coverage-summary.txt")), "--only tests still converts the V8 capture");
    assert.ok(!existsSync(join(testsOnly, "coverage-ingest.log")), "--only tests runs no ingest — the health pass owns it");
  } finally {
    rmSync(f.dir, { recursive: true, force: true });
  }
});

test("#512 a traced run with no V8 data still measures the shell — the basis is measured for shell, and js coverage skips", () => {
  const f = fixture({ v8: false });
  try {
    const out = join(f.dir, "reports");
    const r = run(["--trace", "--out", out], green(f));
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.match(r.stdout, /SKIP js coverage — no V8 coverage was captured/);
    const summary = readFileSync(join(out, "SUMMARY.md"), "utf8");
    assert.match(summary, /5 passed, 0 failed, 1 skipped/);
    assert.match(summary, /coverage basis: measured — coverage\/bashcov-lcov\.info \(the bash tracer's candidate lines\) was ingested before scoring; for shell \(bin\/\*\.sh\) files the untested column is a coverage measurement/, "the shell capture alone makes the basis measured for shell — the ticket's reason to ingest it");
    assert.match(summary, /- \*\*PASS\*\* `code health` — code-health\.md/, "the verdict stays unqualified on a measured input");
    assert.ok(!existsSync(join(out, "coverage", "js-lcov.info")), "no lcov is fabricated without a capture");
  } finally {
    rmSync(f.dir, { recursive: true, force: true });
  }
});
