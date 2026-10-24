// #194 — the vendored bash line-coverage tracer (test/lib/bashcov.sh) under
// its own tests. The tool's contract, independent of the implementation:
//
//   1. it runs a command and reports per-file line coverage for bin/ bash
//      files into --out (summary.txt + lines/*.lines), aggregating the trace
//      logs its BASH_ENV tracerc produces;
//   2. it is OBSERVATIONALLY INERT: xtrace goes to a private fd
//      (BASH_XTRACEFD), so a traced process's stdout/stderr are byte-identical
//      to an untraced run — the suite's assertions must never see trace noise;
//   3. it is `set -u`-safe even for `bash -c` bodies (where BASH_SOURCE is
//      genuinely unset — the tracerc uses dash-guards; an unguarded PS4
//      expansion would kill traced commands under `bash -u`);
//   4. exit-status contract: the command's own status when it fails, 3 on a
//      green command with zero trace data (a silent 0% would be a lie), 2 on
//      harness usage errors;
//   5. the candidate-line metric counts non-blank, non-comment,
//      non-bare-token lines — comment lines never appear as executed.
//
// Offline by construction: the only things executed are bash, the repo's own
// bin/lib modules, and this script.

import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const ROOT = resolve(import.meta.dirname, "..");
const TOOL = resolve(ROOT, "test", "lib", "bashcov.sh");
const SENTENCES = resolve(ROOT, "bin", "lib", "sentences.sh");

function run(outDir, cmd, { status = 0 } = {}) {
  const r = spawnSync("bash", [TOOL, "--out", outDir, "--", ...cmd], {
    encoding: "utf8",
    cwd: ROOT,
  });
  assert.equal(r.status, status, `bashcov must exit ${status}; stderr: ${r.stderr}`);
  return r;
}

test("#194 the tracer measures sourcing a bin/lib module end-to-end", () => {
  const out = mkdtempSync(join(tmpdir(), "bashcov-"));
  try {
    const r = run(out, ["bash", "-c", `source ${JSON.stringify(SENTENCES)}`]);
    // The table is CI-visible output: the measured file and a TOTAL row.
    assert.match(r.stdout, /bin\/lib\/sentences\.sh\s+\d+\/\d+\s+\d/, "per-file row in the summary");
    assert.match(r.stdout, /TOTAL\s+\d+\/\d+/, "TOTAL row in the summary");
    assert.ok(existsSync(join(out, "summary.txt")), "summary.txt artifact");
    // Every value assignment in sentences.sh traces when the module is
    // sourced (8 SENT_* assignments + the SENTENCE_ARGS array entries) —
    // the exact number is the module's own shape; floor it.
    const row = r.stdout.split("\n").find((l) => l.includes("bin/lib/sentences.sh"));
    const cov = Number(row.trim().split(/\s+/)[1].split("/")[0]);
    assert.ok(cov >= 9, `sourcing must cover the assignments (got ${cov})`);
    // executed-line set artifact: within file bounds, and line 1 (a comment)
    // is never in it — comments cannot trace.
    const lines = readFileSync(join(out, "lines", "bin_lib_sentences.sh.lines"), "utf8")
      .split("\n")
      .filter(Boolean)
      .map(Number);
    const physical = readFileSync(SENTENCES, "utf8").split("\n").length;
    assert.ok(lines.length > 0, "lines artifact is populated");
    assert.ok(lines.every((n) => n >= 1 && n <= physical), "line numbers within file bounds");
    assert.ok(!lines.includes(1), "line 1 (comment) must not count as executed");
    // candidates never exceed physical lines
    const total = Number(row.trim().split(/\s+/)[1].split("/")[1]);
    assert.ok(total <= physical, `candidates (${total}) must not exceed physical lines (${physical})`);
  } finally {
    rmSync(out, { recursive: true, force: true });
  }
});

test("#194 the tracer is observationally inert: traced stdout/stderr are byte-identical", () => {
  const out = mkdtempSync(join(tmpdir(), "bashcov-"));
  try {
    const r = run(out, [
      "bash", "-c", `source ${JSON.stringify(SENTENCES)}; echo OUT-LINE; echo ERR-LINE >&2`,
    ]);
    assert.match(r.stdout, /OUT-LINE/, "stdout passes through");
    assert.match(r.stdout, /bashcov/, "the coverage table is on stdout");
    assert.equal(r.stderr, "ERR-LINE\n", `stderr must carry NO trace noise; got: ${JSON.stringify(r.stderr)}`);
  } finally {
    rmSync(out, { recursive: true, force: true });
  }
});

test("#194 set -u safety: a bash -u -c body traces without unbound-variable deaths", () => {
  const out = mkdtempSync(join(tmpdir(), "bashcov-"));
  try {
    const r = spawnSync(
      "bash",
      [TOOL, "--out", out, "--", "bash", "-u", "-c", `source ${JSON.stringify(SENTENCES)}; echo U-OK`],
      { encoding: "utf8", cwd: ROOT },
    );
    assert.equal(r.status, 0, `stderr: ${r.stderr}`);
    assert.ok(!r.stderr.includes("unbound variable"), "no unbound-variable leakage from the tracerc");
    assert.match(r.stdout, /U-OK/, "the traced command ran");
  } finally {
    rmSync(out, { recursive: true, force: true });
  }
});

test("#194 exit contract: a failing command's status propagates; a green command with zero traces exits 3", () => {
  const out1 = mkdtempSync(join(tmpdir(), "bashcov-"));
  try {
    run(out1, ["bash", "-c", "exit 7"], { status: 7 });
  } finally {
    rmSync(out1, { recursive: true, force: true });
  }
  const out2 = mkdtempSync(join(tmpdir(), "bashcov-"));
  try {
    // `true` spawns no bash → zero trace data → a green run must exit 3
    // loudly rather than report a silent 0%.
    run(out2, ["true"], { status: 3 });
  } finally {
    rmSync(out2, { recursive: true, force: true });
  }
});

test("#194 usage errors exit 2", () => {
  const out = mkdtempSync(join(tmpdir(), "bashcov-"));
  try {
    for (const args of [["--out", out], ["--bogus", "--", "true"]]) {
      const r = spawnSync("bash", [TOOL, ...args], { encoding: "utf8", cwd: ROOT });
      assert.equal(r.status, 2, `args ${JSON.stringify(args)} must be a usage error`);
      assert.match(r.stderr, /bashcov:/, "usage errors explain themselves on stderr");
    }
  } finally {
    rmSync(out, { recursive: true, force: true });
  }
});
