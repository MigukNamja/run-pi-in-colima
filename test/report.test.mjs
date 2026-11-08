import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const ROOT = resolve(import.meta.dirname, "..");
const SCRIPT = join(ROOT, "bin", "report.sh");

function stub(dir, name, body) {
  const p = join(dir, name);
  writeFileSync(p, `#!/usr/bin/env bash\n${body}\n`);
  chmodSync(p, 0o755);
  return p;
}

function fixture(opts = {}) {
  const dir = mkdtempSync(join(tmpdir(), "report-"));
  const bin = join(dir, "bin");
  mkdirSync(bin);
  const repowise = stub(
    bin,
    "repowise",
    [
      'if [ "${1:-}" = "coverage" ]; then',
      '  exit "${FAKE_COVERAGE_RC:-0}"',
      "fi",
      'if [ "${1:-}" = "health" ] && [ "${2:-}" = "check" ]; then',
      '  printf "%s\\n" "# gate — ${3:-}"',
      '  exit "${FAKE_GATE_RC:-0}"',
      "fi",
      'if [ "${1:-}" = "health" ]; then',
      '  printf "%s\\n" "# scores ${2:-}"',
      '  exit "${FAKE_HEALTH_RC:-0}"',
      "fi",
      "exit 0",
    ].join("\n"),
  );
  const npm = stub(
    bin,
    "npm",
    [
      'case "${1:-}" in',
      '  run) printf "%s\\n" "complexity ok"; exit "${FAKE_COMPLEXITY_RC:-0}" ;;',
      "  test)",
      '    printf "%s\\n" "# tests 3" "# pass 3" "# fail 0" "# skipped 0"',
      '    exit "${FAKE_SUITE_RC:-0}"',
      "    ;;",
      "esac",
      "exit 0",
    ].join("\n"),
  );
  const v8emit = opts.v8 === false
    ? []
    : [
        'if [ -n "${NODE_V8_COVERAGE:-}" ] && [ -f "$PWD/afk-run/src/afkqueue.mjs" ]; then',
        '  f="$PWD/afk-run/src/afkqueue.mjs"',
        '  sz=$(wc -c <"$f")',
        '  mkdir -p "$NODE_V8_COVERAGE"',
        '  printf \'{"result":[{"url":"file://%s","functions":[{"functionName":"","ranges":[{"startOffset":0,"endOffset":%s,"count":1}],"isBlockCoverage":false}]}]}\' "$f" "$sz" >"$NODE_V8_COVERAGE/coverage-fixture.json"',
        "fi",
      ];
  const bashcov = stub(
    bin,
    "bashcov.sh",
    [
      'out=""',
      'while [ "$#" -gt 0 ]; do',
      '  case "$1" in',
      '    --out) out="$2"; shift ;;',
      "    --) shift; break ;;",
      "  esac",
      "  shift",
      "done",
      'mkdir -p "$out/lines"',
      ...(opts.table === false
        ? []
        : ['printf "%s\\n" "TOTAL 3/4 75.0%" >"$out/summary.txt"', 'printf "%s\\n" "1" >"$out/lines/bin_report.sh.lines"']),
      ...v8emit,
      '"$@"',
    ].join("\n"),
  );
  return { dir, repowise, npm, bashcov };
}

function run(args, env = {}, cwd = ROOT) {
  return spawnSync("bash", [SCRIPT, ...args], {
    cwd,
    encoding: "utf8",
    env: { ...process.env, ...env },
  });
}

function green(f, extra = {}) {
  return {
    REPORT_REPOWISE: f.repowise,
    REPORT_NPM: f.npm,
    REPORT_BASHCOV: f.bashcov,
    REPORT_BASE: "HEAD",
    ...extra,
  };
}

test("#423 bin/report.sh is an executable entrypoint that refuses outside a worktree", () => {
  assert.ok(statSync(SCRIPT).mode & 0o111, "bin/report.sh must be executable");
  const f = fixture();
  try {
    const r = run(["--out", join(f.dir, "reports")], {}, f.dir);
    assert.equal(r.status, 1, r.stdout + r.stderr);
    assert.match(r.stderr, /not inside a git worktree/);
  } finally {
    rmSync(f.dir, { recursive: true, force: true });
  }
});

test("#423 one execution writes both reports and every artifact the summary names", () => {
  const f = fixture();
  try {
    const out = join(f.dir, "reports");
    const r = run(["--out", out], green(f));
    assert.equal(r.status, 0, r.stdout + r.stderr);
    for (const name of ["SUMMARY.md", "code-health.md", "health-gate.md", "complexity.txt", "tests.log", "coverage-summary.txt", "js-coverage-summary.txt"]) {
      assert.ok(existsSync(join(out, name)), `${name} must be written by the single run`);
    }
    assert.ok(existsSync(join(out, "coverage")), "the coverage tree lands beside its summary");
    const lcov = readFileSync(join(out, "coverage", "js-lcov.info"), "utf8");
    assert.match(lcov, /SF:afk-run\/src\/afkqueue\.mjs/, "the measured lines name the tracked source, not a temp copy");
    assert.match(lcov, /DA:1,1/, "the fixture's exercised lines are recorded as hit");
    assert.match(readFileSync(join(out, "code-health.md"), "utf8"), /# scores --recompute/, "the scores are recomputed over the working tree, so no prior index is needed");
    assert.match(readFileSync(join(out, "code-health.md"), "utf8"), /coverage basis: measured/, "the scores' header names the ingested coverage");
    assert.match(readFileSync(join(out, "health-gate.md"), "utf8"), /# gate — HEAD\.\.\.HEAD/, "the gate names the range it judged");
    assert.match(readFileSync(join(out, "tests.log"), "utf8"), /# pass 3/, "the TAP log is the suite's own output");
    const summary = readFileSync(join(out, "SUMMARY.md"), "utf8");
    assert.match(summary, /6 passed, 0 failed, 0 skipped/, "code health, health gate, complexity, tests, coverage and js coverage each report once");
    assert.match(summary, /- \*\*PASS\*\* `coverage` — measured · TOTAL 3\/4 75\.0% — coverage\/summary\.txt/, "the coverage step states the bash table's covered-line total");
    assert.match(summary, /## Coverage basis[\s\S]*coverage basis: measured/, "the summary says which coverage basis the reader is looking at");
    assert.match(summary, /## Artifacts[\s\S]*code-health\.md[\s\S]*js-coverage-summary\.txt[\s\S]*coverage\//, "the artifact list names what was written");
    assert.match(r.stdout, /SUMMARY\.md/, "the run prints where the report landed");
  } finally {
    rmSync(f.dir, { recursive: true, force: true });
  }
});

test("#423 a missing repowise SKIPS loudly with its install line and fails nothing", () => {
  const f = fixture();
  try {
    const out = join(f.dir, "reports");
    const r = run(["--out", out], green(f, { REPORT_REPOWISE: join(f.dir, "no-such-repowise") }));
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

test("#476 a run whose tracer captures no V8 data skips js coverage and labels the health basis estimated", () => {
  const f = fixture({ v8: false });
  try {
    const out = join(f.dir, "reports");
    const r = run(["--out", out], green(f));
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.match(r.stdout, /SKIP js coverage — no V8 coverage was captured/);
    const summary = readFileSync(join(out, "SUMMARY.md"), "utf8");
    assert.match(summary, /5 passed, 0 failed, 1 skipped/);
    assert.match(summary, /coverage basis: estimated — no JS\/TS line coverage was ingested/, "the health report is named as pairing-based reach, not a measurement");
    assert.match(summary, /- \*\*PASS\*\* `code health` — estimated: no coverage input — code-health\.md/, "the verdict line carries the estimated marker, never an unqualified PASS");
    assert.ok(!existsSync(join(out, "coverage", "js-lcov.info")), "no lcov is fabricated without a capture");
  } finally {
    rmSync(f.dir, { recursive: true, force: true });
  }
});

test("#476 a failed ingest falls back to the estimated basis and names the log", () => {
  const f = fixture();
  try {
    const out = join(f.dir, "reports");
    const r = run(["--out", out], green(f, { FAKE_COVERAGE_RC: "1" }));
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.match(r.stdout, /PASS js coverage/, "the conversion itself still passed");
    const summary = readFileSync(join(out, "SUMMARY.md"), "utf8");
    assert.match(summary, /coverage basis: estimated — the measured capture \(coverage\/js-lcov\.info\) could not be ingested/);
    assert.match(summary, /coverage-ingest\.log/);
    assert.match(summary, /- \*\*PASS\*\* `code health` — estimated: the coverage capture was not ingested — code-health\.md/, "the ingest failure is named on the verdict line, not only in the basis section");
  } finally {
    rmSync(f.dir, { recursive: true, force: true });
  }
});

test("#476 --only health on a report without a capture keeps the estimated basis", () => {
  const f = fixture();
  try {
    const out = join(f.dir, "health-only");
    const r = run(["--only", "health", "--out", out], green(f));
    assert.equal(r.status, 0, r.stdout + r.stderr);
    const summary = readFileSync(join(out, "SUMMARY.md"), "utf8");
    assert.match(summary, /coverage basis: estimated — no JS\/TS line coverage was ingested/);
    assert.match(summary, /- \*\*PASS\*\* `code health` — estimated: no coverage input/, "the health-only run carries the same estimated marker");
    assert.match(readFileSync(join(out, "code-health.md"), "utf8"), /coverage basis: estimated/);
    assert.ok(!existsSync(join(out, "coverage-ingest.log")), "nothing was ingested — there was nothing to ingest");
  } finally {
    rmSync(f.dir, { recursive: true, force: true });
  }
});

test("#478 a failing suite whose tracer wrote no table names coverage empty and never prints an unqualified health PASS", () => {
  const f = fixture({ table: false, v8: false });
  try {
    const out = join(f.dir, "reports");
    const r = run(["--out", out], green(f, { FAKE_SUITE_RC: "1" }));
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
    const r = run(["--out", out], green(f, { FAKE_SUITE_RC: "1" }));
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

test("#423 an explicit output directory is used as given, and a rerun suffixes instead of clobbering", () => {
  const f = fixture();
  try {
    const base = join(f.dir, "reports");
    const env = green(f);
    const first = run(["--out", base], env);
    assert.equal(first.status, 0, first.stdout + first.stderr);
    const second = run(["--out", base], env);
    assert.equal(second.status, 0, second.stdout + second.stderr);
    assert.ok(existsSync(join(base, "SUMMARY.md")), "the first run writes the directory the flag names");
    assert.ok(existsSync(join(base + "-2", "SUMMARY.md")), "a collision suffixes the second run, never clobbers");
  } finally {
    rmSync(f.dir, { recursive: true, force: true });
  }
});

test("#423 the default output directory is .scratch/reports/<UTC stamp>", () => {
  const f = fixture();
  const stamp = `20260101T${String(Date.now() % 100000).padStart(6, "0")}Z`;
  const target = join(ROOT, ".scratch", "reports", stamp);
  try {
    const r = run([], green(f, { REPORT_STAMP: stamp }));
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.ok(existsSync(join(target, "SUMMARY.md")), "with no --out the run lands under .scratch/reports/<stamp>/");
    assert.match(r.stdout, new RegExp(stamp), "the printed path names the stamp");
  } finally {
    rmSync(target, { recursive: true, force: true });
    rmSync(f.dir, { recursive: true, force: true });
  }
});

test("#423 bad arguments refuse with exit 2 before any report work", () => {
  const unknown = run(["--nope"]);
  assert.equal(unknown.status, 2, unknown.stdout + unknown.stderr);
  assert.match(unknown.stderr, /unknown argument --nope/);

  const badStep = run(["--only", "architecture"]);
  assert.equal(badStep.status, 2, badStep.stdout + badStep.stderr);
  assert.match(badStep.stderr, /unknown step architecture/);

  const emptyStep = run(["--only="]);
  assert.equal(emptyStep.status, 2, emptyStep.stdout + emptyStep.stderr);

  const noValue = run(["--out"]);
  assert.equal(noValue.status, 2, noValue.stdout + noValue.stderr);
  assert.match(noValue.stderr, /--out needs a directory/);

  const help = run(["--help"]);
  assert.equal(help.status, 0);
  assert.match(help.stdout, /usage: bin\/report\.sh/);
});
