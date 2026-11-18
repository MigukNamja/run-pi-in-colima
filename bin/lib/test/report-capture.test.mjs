/**
 * #478/#506: the tracer's absence — a failing suite with no bash table
 * names coverage empty without tainting the measured basis, the default
 * run never invokes the tracer, and the untraced failure still carries
 * TAP counts and a measured JS capture.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { fixture, green, run } from "./report-helpers.mjs";

test("#478 a failing suite whose tracer wrote no table names coverage empty and never prints an unqualified health PASS", () => {
  const f = fixture({ table: false, v8: false });
  try {
    const out = join(f.dir, "reports");
    const r = run(["--trace", "--out", out], green(f, { FAKE_SUITE_RC: "1" }));
    assert.equal(r.status, 1, r.stdout + r.stderr);
    const summary = readFileSync(join(out, "SUMMARY.md"), "utf8");
    assert.match(summary, /- \*\*FAIL\*\* `tests`/);
    assert.match(summary, /- \*\*SKIP\*\* `coverage` — empty — the tracer wrote no coverage table/, "the step list states the bash table's absence beside the test step");
    assert.match(summary, /- \*\*PASS\*\* `code health` — estimated: no coverage input — code-health\.md/, "the health verdict is labelled estimated, not an unqualified PASS");
    assert.match(summary, /3 passed, 1 failed, 2 skipped/);
    assert.doesNotMatch(summary, /summary\.txt is the bash table/, "no artifact is advertised that was not written");
    assert.match(summary, /not produced: summary\.txt \(the bash table — the tracer wrote none\)/, "the artifact entry says what was not produced");
    assert.doesNotMatch(summary, /coverage-summary\.txt/, "the artifact list omits the unwritten table copy");
    assert.ok(!existsSync(join(out, "coverage-summary.txt")), "no table copy is fabricated from a missing table");
  } finally {
    rmSync(f.dir, { recursive: true, force: true });
  }
});

test("#478 a failing suite can still measure the .mjs lines — the missing bash table is named without tainting the measured basis", () => {
  const f = fixture({ table: false });
  try {
    const out = join(f.dir, "reports");
    const r = run(["--trace", "--out", out], green(f, { FAKE_SUITE_RC: "1" }));
    assert.equal(r.status, 1, r.stdout + r.stderr);
    const summary = readFileSync(join(out, "SUMMARY.md"), "utf8");
    assert.match(summary, /- \*\*SKIP\*\* `coverage` — empty — the tracer wrote no coverage table/);
    assert.match(summary, /- \*\*PASS\*\* `js coverage`/, "the V8 capture survives the suite's failure");
    assert.match(summary, /coverage basis: measured — coverage\/js-lcov\.info/);
    assert.match(summary, /- \*\*PASS\*\* `code health` — code-health\.md/, "the verdict stays unqualified when the health scores' own input was measured");
    assert.match(summary, /- `coverage\/` — per-file coverage tree; not produced: summary\.txt \(the bash table — the tracer wrote none\)/, "the artifact line names the missing bash table while js-lcov.info stands listed");
  } finally {
    rmSync(f.dir, { recursive: true, force: true });
  }
});

test("#506 a default run never invokes the tracer: js coverage measures, coverage is not requested, the bash table is not produced", () => {
  const f = fixture();
  try {
    const out = join(f.dir, "reports");
    const r = run(["--out", out], green(f));
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.ok(!existsSync(join(f.dir, "bin", "bashcov-args.txt")), "the default run never invoked the tracer stub — no BASH_ENV, no shim PATH");
    assert.match(r.stdout, /PASS tests/);
    assert.match(r.stdout, /PASS js coverage/, "the measured .mjs capture survives the untraced default");
    assert.match(
      r.stdout,
      /SKIP coverage — the bash line tracer was not requested \(pass --trace\) — js-coverage is unaffected/,
      "the skip names its own state, never the bash-4.2 captured-nothing reason",
    );
    const summary = readFileSync(join(out, "SUMMARY.md"), "utf8");
    assert.match(summary, /- `coverage\/` — per-file coverage tree; not produced: summary\.txt \(the bash table — pass --trace to measure it\)/);
    assert.doesNotMatch(summary, /^- `coverage-summary\.txt`$/m, "the artifact list omits the table copy that was not written");
    assert.ok(!existsSync(join(out, "coverage-summary.txt")), "no table copy is fabricated on an untraced run");
    assert.match(summary, /coverage basis: measured — coverage\/js-lcov\.info/, "the health basis stays measured on the same run");
    assert.ok(!existsSync(join(out, "coverage", "lines")), "no trace tree exists beside the V8 capture");
  } finally {
    rmSync(f.dir, { recursive: true, force: true });
  }
});

test("#506 an untraced failing suite still FAILs tests with the TAP counts and still measures the JS capture", () => {
  const f = fixture();
  try {
    const out = join(f.dir, "reports");
    const r = run(["--out", out], green(f, { FAKE_SUITE_RC: "1" }));
    assert.equal(r.status, 1, r.stdout + r.stderr);
    assert.match(r.stdout, /FAIL tests/);
    const summary = readFileSync(join(out, "SUMMARY.md"), "utf8");
    assert.match(summary, /FAIL.*`tests`.*# tests 3/, "the TAP counts name the failure");
    assert.match(summary, /- \*\*SKIP\*\* `coverage` — the bash line tracer was not requested/, "the failed run's coverage state is not requested, never empty");
    assert.match(summary, /- \*\*PASS\*\* `js coverage`/, "the V8 capture survives the untraced suite's failure");
    assert.match(summary, /coverage basis: measured — coverage\/js-lcov\.info/);
    assert.ok(!existsSync(join(out, "coverage-summary.txt")), "the untraced run copies no bash table");
  } finally {
    rmSync(f.dir, { recursive: true, force: true });
  }
});

test("#506 --trace with a selection that runs no tests is an accepted no-op", () => {
  const f = fixture();
  try {
    const out = join(f.dir, "reports");
    const r = run(["--only", "health", "--trace", "--out", out], green(f));
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.ok(!existsSync(join(out, "tests.log")), "--only health runs no suite, traced or not");
    assert.ok(!existsSync(join(out, "coverage")), "--only health writes no coverage tree");
    assert.ok(!existsSync(join(f.dir, "bin", "bashcov-args.txt")), "the tracer stub was never invoked — there was nothing to trace");
  } finally {
    rmSync(f.dir, { recursive: true, force: true });
  }
});
