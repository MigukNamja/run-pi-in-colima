import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ROOT, TOOL, SAMPLE, BASH, BASH_RUNNER, TRACED, NO_TRACER, runBashcov, parseLcovRecord, lineSet } from "./bashcov-fixture.mjs";

test("#194 the tracer measures sourcing a bin/lib module end-to-end", NO_TRACER, () => {
  const out = mkdtempSync(join(tmpdir(), "bashcov-"));
  try {
    const r = runBashcov(out, ["bash", "-c", `source ${JSON.stringify(SAMPLE)}`]);
    assert.match(r.stdout, /bin\/lib\/errtrap\.sh\s+\d+\/\d+\s+\d/, "per-file row in the summary");
    assert.match(r.stdout, /TOTAL\s+\d+\/\d+/, "TOTAL row in the summary");
    assert.ok(existsSync(join(out, "summary.txt")), "summary.txt artifact");
    const row = r.stdout.split("\n").find((l) => l.includes("bin/lib/errtrap.sh"));
    const cov = Number(row.trim().split(/\s+/)[1].split("/")[0]);
    assert.ok(cov >= 2, `sourcing must cover the assignments (got ${cov})`);
    const lines = readFileSync(join(out, "lines", "bin_lib_errtrap.sh.lines"), "utf8")
      .split("\n")
      .filter(Boolean)
      .map(Number);
    const physical = readFileSync(SAMPLE, "utf8").split("\n").length;
    assert.ok(lines.length > 0, "lines artifact is populated");
    assert.ok(lines.every((n) => n >= 1 && n <= physical), "line numbers within file bounds");
    assert.ok(!lines.includes(1), "line 1 (blank) must not count as executed");
    const total = Number(row.trim().split(/\s+/)[1].split("/")[1]);
    assert.ok(total <= physical, `candidates (${total}) must not exceed physical lines (${physical})`);
  } finally {
    rmSync(out, { recursive: true, force: true });
  }
});

test("#512 the tracer writes an lcov artifact: repo-relative SF, per-candidate DA, LF == the table's total", NO_TRACER, () => {
  const out = mkdtempSync(join(tmpdir(), "bashcov-"));
  try {
    runBashcov(out, ["bash", "-c", `source ${JSON.stringify(SAMPLE)}`]);
    const lcovPath = join(out, "bashcov-lcov.info");
    assert.ok(existsSync(lcovPath), "bashcov-lcov.info artifact beside the table");
    const lcov = readFileSync(lcovPath, "utf8");
    assert.ok(!lcov.includes("/tmp/") && !lcov.includes("$ROOT"), "SF paths are repo-relative");
    const records = lcov.split("end_of_record").filter((r) => r.includes("SF:"));
    assert.ok(records.length > 0, "at least one SF record");
    const table = readFileSync(join(out, "trace", "table.tmp"), "utf8").split("\n").filter(Boolean);
    const tableTotal = (rel) => {
      const row = table.find((l) => l.startsWith(rel));
      return Number(row.trim().split(/\s+/)[1].split("/")[1]);
    };
    const parsedRecords = records.map(parseLcovRecord);
    const executedByRel = new Map(
      parsedRecords.filter((p) => p.hitLines.length > 0).map((p) => [p.rel, lineSet(out, p.rel)]),
    );
    let sawZeroHitRecord = false;
    parsedRecords.forEach((p) => {
      assert.ok(p.da.length > 0, `${p.rel}: a record with candidates carries DA lines`);
      assert.equal(p.lf, p.da.length, `${p.rel}: LF must equal the DA line count`);
      assert.equal(p.lf, tableTotal(p.rel), `${p.rel}: LF must equal the table's total (one candidate model)`);
      assert.ok(p.da.every((m) => Number(m[1]) >= 1), `${p.rel}: DA lines are physical line numbers`);
      assert.equal(p.lh, p.hitLines.length, `${p.rel}: LH must equal the hit count`);
      if (p.hitLines.length === 0) sawZeroHitRecord = true;
      else {
        assert.ok(p.hitLines.every((n) => executedByRel.get(p.rel).has(n)), `${p.rel}: a hit DA line must be an executed line`);
      }
    });
    assert.ok(records.some((r) => r.includes("SF:bin/lib/errtrap.sh")), "the sourced module has a record");
    assert.ok(sawZeroHitRecord, "at least one measured bin/ file is unhit in this run — its 0% must be measured (all DA:0), not absent");
    const sampleRec = records.find((r) => r.includes("SF:bin/lib/errtrap.sh"));
    const sampleExecuted = new Set(readFileSync(join(out, "lines", "bin_lib_errtrap.sh.lines"), "utf8")
      .split("\n").filter(Boolean).map(Number));
    const sampleHits = [...sampleRec.matchAll(/^DA:(\d+),1$/gm)].map((m) => Number(m[1]));
    assert.ok(sampleHits.length >= 2, `sourcing covers the assignments (got ${sampleHits.length})`);
    assert.ok(sampleHits.every((n) => sampleExecuted.has(n)), "hit DA lines match the executed set");
  } finally {
    rmSync(out, { recursive: true, force: true });
  }
});

test("#512 a captured-nothing run leaves no lcov behind (exit 3, no artifact to ingest)", () => {
  const out = mkdtempSync(join(tmpdir(), "bashcov-"));
  try {
    runBashcov(out, ["true"], { status: 3 });
    assert.ok(!existsSync(join(out, "bashcov-lcov.info")), "no lcov when no trace data was captured");
  } finally {
    rmSync(out, { recursive: true, force: true });
  }
});

test("#194 the tracer is observationally inert: traced stdout/stderr are byte-identical", NO_TRACER, () => {
  const out = mkdtempSync(join(tmpdir(), "bashcov-"));
  try {
    const r = runBashcov(out, [
      "bash", "-c", `source ${JSON.stringify(SAMPLE)}; echo OUT-LINE; echo ERR-LINE >&2`,
    ]);
    assert.match(r.stdout, /OUT-LINE/, "stdout passes through");
    assert.match(r.stdout, /bashcov/, "the coverage table is on stdout");
    assert.equal(r.stderr, "ERR-LINE\n", `stderr must carry NO trace noise; got: ${JSON.stringify(r.stderr)}`);
  } finally {
    rmSync(out, { recursive: true, force: true });
  }
});

test("#194 set -u safety: a bash -u -c body traces without unbound-variable deaths", NO_TRACER, () => {
  const out = mkdtempSync(join(tmpdir(), "bashcov-"));
  try {
    const r = spawnSync(
      BASH,
      [TOOL, "--out", out, "--", "bash", "-u", "-c", `source ${JSON.stringify(SAMPLE)}; echo U-OK`],
      { encoding: "utf8", cwd: ROOT, env: { ...process.env, ...TRACED } },
    );
    assert.equal(r.status, 0, `stderr: ${r.stderr}`);
    assert.ok(!r.stderr.includes("unbound variable"), "no unbound-variable leakage from the tracerc");
    assert.match(r.stdout, /U-OK/, "the traced command ran");
  } finally {
    rmSync(out, { recursive: true, force: true });
  }
});
