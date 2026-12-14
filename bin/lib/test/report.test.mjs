/**
 * Seam: bin/report.sh with its bin/lib/reportlib topic modules (markers,
 * repowise, health, coverage, hostrender, summary) — the report family's
 * owner suite. This entry keeps the entrypoint's shape (executable, refuses
 * outside a worktree, sources its reportlib topics from its own dir), the
 * one-execution artifact contract and the missing-repowise skip; the topic
 * siblings continue the family (report-helpers.mjs is the one import
 * surface): finder, verdicts, ingest, init, scopes, churn, capture,
 * output, census, hostrender.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync, realpathSync, rmSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { ROOT, SCRIPT, fixture, green, run } from "./report-helpers.mjs";

test("#423 bin/report.sh is an executable entrypoint that refuses outside a worktree", () => {
  assert.ok(statSync(SCRIPT).mode & 0o111, "bin/report.sh must be executable");
  const f = fixture();
  try {
    const ceiling = realpathSync(dirname(f.dir));
    const r = run(["--out", join(f.dir, "reports")], green(f, { GIT_CEILING_DIRECTORIES: ceiling }), f.dir);
    assert.equal(r.status, 1, r.stdout + r.stderr);
    assert.match(r.stderr, /not inside a git worktree/);
  } finally {
    rmSync(f.dir, { recursive: true, force: true });
  }
});

test("#666 the entry sources its reportlib topic modules from its own dir", () => {
  const src = readFileSync(SCRIPT, "utf8");
  assert.ok(src.includes('REPORTLIB_DIR="$(cd "${BASH_SOURCE[0]%/*}/lib/reportlib" && pwd)"'), "the module dir resolves beside the entry with pure bash (no external dirname — the PATH-stripped probes must still source)");
  for (const m of ["markers", "repowise", "health", "coverage", "hostrender", "summary"]) {
    assert.match(src, new RegExp(`source "\\$REPORTLIB_DIR/${m}\\.sh"`), `report.sh must source reportlib/${m}.sh`);
  }
  assert.ok(existsSync(join(ROOT, "bin", "lib", "reportlib")), "the reportlib module dir must exist beside the entry's lib path");
});

test("#423 one execution writes every artifact the summary names", () => {
  const f = fixture();
  try {
    const out = join(f.dir, "reports");
    const r = run(["--trace", "--out", out], green(f));
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.match(
      readFileSync(join(f.dir, "bin", "bashcov-args.txt"), "utf8"),
      /^--out \S+ -- \S+ test$/m,
      "the traced run wraps the same suite command in the line tracer — the runner hardcodes the TAP reporter, so the report adds no reporter of its own",
    );
    for (const name of ["SUMMARY.md", "code-health.md", "health-gate.md", "complexity.txt", "tests.log", "coverage-summary.txt", "js-coverage-summary.txt"]) {
      assert.ok(existsSync(join(out, name)), `${name} must be written by the single run`);
    }
    assert.ok(existsSync(join(out, "coverage")), "the coverage tree lands beside its summary");
    assert.match(r.stdout, /SUMMARY\.md/, "the run prints where the report landed");
  } finally {
    rmSync(f.dir, { recursive: true, force: true });
  }
});

test("#423 the coverage capture is ingested in one call, and the scores name the measured basis", () => {
  const f = fixture();
  try {
    const out = join(f.dir, "reports");
    const r = run(["--trace", "--out", out], green(f));
    assert.equal(r.status, 0, r.stdout + r.stderr);
    const lcov = readFileSync(join(out, "coverage", "js-lcov.info"), "utf8");
    assert.match(lcov, /SF:afk-run\/src\/afkqueue\.mjs/, "the measured lines name the tracked source, not a temp copy");
    assert.match(lcov, /DA:1,1/, "the fixture's exercised lines are recorded as hit");
    assert.match(readFileSync(join(out, "code-health.md"), "utf8"), /# scores --recompute/, "the scores are recomputed over the working tree, so no prior index is needed");
    assert.match(readFileSync(join(out, "code-health.md"), "utf8"), /coverage basis: measured/, "the scores' header names the ingested coverage");
    const calls = readFileSync(join(f.dir, "bin", "repowise-calls.txt"), "utf8").trim().split("\n");
    const add = calls.find((c) => c.startsWith("coverage add "));
    assert.match(
      add,
      /^coverage add \S+\/coverage\/js-lcov\.info \S+\/coverage\/bashcov-lcov\.info$/,
      "the traced run ingests both captures in one call — every positional is a report file to the real CLI, so the PATH=<root> form (#510) matched no file and the capture was never ingested",
    );
    const initAt = calls.findIndex((c) => c.startsWith("init "));
    if (initAt !== -1) {
      assert.ok(initAt < calls.indexOf(add), "init (when the index marker is absent on this host) precedes the ingest");
    }
    assert.match(readFileSync(join(out, "health-gate.md"), "utf8"), /# gate — HEAD\.\.\.HEAD/, "the gate names the range it judged");
  } finally {
    rmSync(f.dir, { recursive: true, force: true });
  }
});

test("#423 the summary and the TAP log state what ran and which coverage basis the reader is looking at", () => {
  const f = fixture();
  try {
    const out = join(f.dir, "reports");
    const r = run(["--trace", "--out", out], green(f));
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.match(readFileSync(join(out, "tests.log"), "utf8"), /# pass 3/, "the TAP log is the suite's own output");
    const summary = readFileSync(join(out, "SUMMARY.md"), "utf8");
    assert.match(summary, /6 passed, 0 failed, 0 skipped/, "code health, health gate, complexity, tests, coverage and js coverage each report once");
    assert.match(summary, /- \*\*PASS\*\* `coverage` — measured · TOTAL 3\/4 75\.0% — coverage\/summary\.txt/, "the coverage step states the bash table's covered-line total");
    assert.match(summary, /## Coverage basis[\s\S]*coverage basis: measured/, "the summary says which coverage basis the reader is looking at");
    assert.match(summary, /## Artifacts[\s\S]*code-health\.md[\s\S]*js-coverage-summary\.txt[\s\S]*coverage\//, "the artifact list names what was written");
  } finally {
    rmSync(f.dir, { recursive: true, force: true });
  }
});

test("#423 a missing repowise SKIPS loudly with its install line and fails nothing", () => {
  const f = fixture();
  try {
    const out = join(f.dir, "reports");
    const r = run(["--trace", "--out", out], green(f, { REPORT_REPOWISE: join(f.dir, "no-such-repowise") }));
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.match(r.stdout, /SKIP code health/, "the skip is printed, not silenced");
    assert.match(r.stdout, /uv tool install repowise/, "the skip names its install line");
    assert.match(readFileSync(join(out, "code-health.md"), "utf8"), /uv tool install repowise/, "the report body carries the same install line");
    assert.match(readFileSync(join(out, "SUMMARY.md"), "utf8"), /4 passed, 0 failed, 2 skipped/);
    assert.match(readFileSync(join(out, "SUMMARY.md"), "utf8"), /coverage basis: measured capture, unconsumed/, "the captured lines are named as present but unconsumed when repowise is missing");
  } finally {
    rmSync(f.dir, { recursive: true, force: true });
  }
});
