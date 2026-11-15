import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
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

function repowiseStubLines() {
  return [
    'printf "%s\\n" "$*" >> "$(dirname "$0")/repowise-calls.txt"',
    'if [ "${1:-}" = "coverage" ]; then',
    '  if [ "${2:-}" = "add" ] && [ "$#" -ge 3 ]; then',
    '    ok=1',
    '    for p in "${@:3}"; do',
    '      case "$p" in */coverage/js-lcov.info|*/coverage/bashcov-lcov.info) [ -f "$p" ] || ok=0 ;; *) ok=0 ;; esac',
    '    done',
    '    if [ "$ok" -eq 1 ]; then',
    '      n="$(cat "$(dirname "$0")/add-count.txt" 2>/dev/null || printf 0)"',
    '      n=$((n + 1))',
    '      printf "%s\\n" "$n" > "$(dirname "$0")/add-count.txt"',
    '      if [ "${FAKE_COVERAGE_REFUSES_ONCE:-0}" = "1" ] && [ "$n" -eq 1 ]; then',
    '        printf "No index yet. Run repowise init once before adding coverage.\\n" >&2',
    '        exit 1',
    '      fi',
    '      exit "${FAKE_COVERAGE_RC:-0}"',
    '    fi',
    '  fi',
    '  printf "coverage add refused argv (%s): only existing coverage/js-lcov.info and coverage/bashcov-lcov.info paths, nothing else\\n" "$*" >&2',
    '  exit 64',
    "fi",
    'if [ "${1:-}" = "init" ]; then',
    '  exit "${FAKE_INIT_RC:-0}"',
    "fi",
    'if [ "${1:-}" = "health" ] && [ "${2:-}" = "check" ]; then',
    '  printf "%s\\n" "# gate — ${3:-}"',
    '  exit "${FAKE_GATE_RC:-0}"',
    "fi",
    'if [ "${1:-}" = "health" ]; then',
    '  if [ -f "$(dirname "$0")/health.json" ]; then',
    '    cat "$(dirname "$0")/health.json"',
    '  else',
    '    printf "%s\\n" "# scores ${2:-}"',
    '  fi',
    '  exit "${FAKE_HEALTH_RC:-0}"',
    "fi",
    "exit 0",
  ];
}

function v8EmitLines(enabled) {
  return enabled
    ? [
        'if [ -n "${NODE_V8_COVERAGE:-}" ] && [ -f "$PWD/afk-run/src/afkqueue.mjs" ]; then',
        '  f="$PWD/afk-run/src/afkqueue.mjs"',
        '  sz=$(wc -c <"$f")',
        '  mkdir -p "$NODE_V8_COVERAGE"',
        '  printf \'{"result":[{"url":"file://%s","functions":[{"functionName":"","ranges":[{"startOffset":0,"endOffset":%s,"count":1}],"isBlockCoverage":false}]}]}\' "$f" "$sz" >"$NODE_V8_COVERAGE/coverage-fixture.json"',
        "fi",
      ]
    : [];
}

function npmStubLines(v8emit) {
  return [
    'case "${1:-}" in',
    '  run) printf "%s\\n" "complexity ok"; exit "${FAKE_COMPLEXITY_RC:-0}" ;;',
    "  test)",
    '    probe="$(dirname "$0")/skip-probe.test.mjs"',
    '    if [ -f "$probe" ]; then',
    '      printf "%s\\n" "$*" > "$(dirname "$0")/npm-args.txt"',
    '      printf "%s\\n" "${NODE_OPTIONS-}" > "$(dirname "$0")/node-options.txt"',
    '      pat=""',
    '      for a in "$@"; do',
    '        case "$a" in --test-skip-pattern=*) pat="${a#--test-skip-pattern=}" ;; esac',
    '      done',
    '      unset NODE_TEST_CONTEXT',
    '      if [ -n "$pat" ]; then',
    '        node --test --test-reporter=tap "--test-skip-pattern=$pat" "$probe"',
    '      else',
    '        node --test --test-reporter=tap "$probe"',
    '      fi',
    '      rc=$?',
    ...v8emit,
    '      exit $rc',
    '    fi',
    ...v8emit,
    '    printf "%s\\n" "# tests 3" "# pass 3" "# fail 0" "# skipped 0"',
    '    exit "${FAKE_SUITE_RC:-0}"',
    "    ;;",
    "esac",
    "exit 0",
  ];
}

function skipProbeSource() {
  return [
    'import { test } from "node:test";',
    'test("probe pin tracks the live copy (freshness)", () => {});',
    'test("probe pin tracks the live copy", () => {});',
    "",
  ].join("\n");
}

function bashcovStubLines(withTable) {
  return [
    'printf "%s\\n" "$*" > "$(dirname "$0")/bashcov-args.txt"',
    'out=""',
    'while [ "$#" -gt 0 ]; do',
    '  case "$1" in',
    '    --out) out="$2"; shift ;;',
    "    --) shift; break ;;",
    "  esac",
    "  shift",
    "done",
    'mkdir -p "$out/lines"',
    ...(withTable
      ? ['printf "%s\\n" "TOTAL 3/4 75.0%" >"$out/summary.txt"', 'printf "%s\\n" "1" >"$out/lines/bin_report.sh.lines"', 'printf "SF:bin/report.sh\\nDA:1,1\\nLF:1\\nLH:1\\nend_of_record\\n" >"$out/bashcov-lcov.info"']
      : []),
    '"$@"',
  ];
}

function fixture(opts = {}) {
  const dir = mkdtempSync(join(tmpdir(), "report-"));
  const bin = join(dir, "bin");
  mkdirSync(bin);
  const repowise = stub(bin, "repowise", repowiseStubLines().join("\n"));
  const npm = stub(bin, "npm", npmStubLines(v8EmitLines(opts.v8 !== false)).join("\n"));
  if (opts.probe) writeFileSync(join(bin, "skip-probe.test.mjs"), skipProbeSource());
  const bashcov = stub(bin, "bashcov.sh", bashcovStubLines(opts.table !== false).join("\n"));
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

function repowiseFreePath(extra = "") {
  const free = process.env.PATH.split(":").filter((d) => d !== "" && !existsSync(join(d, "repowise")));
  return [extra, ...free].filter((d) => d !== "").join(":");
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

test("#666 the entry sources its reportlib topic modules from its own dir", () => {
  const src = readFileSync(SCRIPT, "utf8");
  assert.ok(src.includes('REPORTLIB_DIR="$(cd "${BASH_SOURCE[0]%/*}/lib/reportlib" && pwd)"'), "the module dir resolves beside the entry with pure bash (no external dirname — the PATH-stripped probes must still source)");
  for (const m of ["markers", "repowise", "health", "coverage", "hostrender", "summary"]) {
    assert.match(src, new RegExp(`source "\\$REPORTLIB_DIR/${m}\\.sh"`), `report.sh must source reportlib/${m}.sh`);
  }
  assert.ok(existsSync(join(ROOT, "bin", "lib", "reportlib")), "the reportlib module dir must exist beside the entry's lib path");
});

test("#423 one execution writes both reports and every artifact the summary names", () => {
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

test("#527 the finder's PATH branch resolves repowise when REPORT_REPOWISE is empty", () => {
  const f = fixture();
  try {
    const out = join(f.dir, "reports");
    const r = run(["--only", "health", "--out", out], green(f, { REPORT_REPOWISE: "", PATH: repowiseFreePath(join(f.dir, "bin")) }));
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.match(r.stdout, /PASS code health/, "a resolved program runs the health pass — no skip and no install line");
    assert.match(
      readFileSync(join(f.dir, "bin", "repowise-calls.txt"), "utf8"),
      /^health --recompute --format json$/m,
      "the PATH stub answered the scores call — with the override empty, only `command -v repowise` could have resolved it",
    );
  } finally {
    rmSync(f.dir, { recursive: true, force: true });
  }
});

test("#527 the finder's venv branch resolves the pinned copy when neither the override nor PATH carries repowise", () => {
  const f = fixture();
  const venvBin = join(f.dir, ".local", "repowise-venv", "bin");
  mkdirSync(venvBin, { recursive: true });
  copyFileSync(f.repowise, join(venvBin, "repowise"));
  try {
    const out = join(f.dir, "reports");
    const r = run(["--only", "health", "--out", out], green(f, { REPORT_REPOWISE: "", HOME: f.dir, PATH: repowiseFreePath() }));
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.match(r.stdout, /PASS code health/, "the venv copy resolved a program, so the health pass ran instead of skipping");
    assert.match(
      readFileSync(join(venvBin, "repowise-calls.txt"), "utf8"),
      /^health --recompute --format json$/m,
      "the pinned venv copy answered the scores call — no override, no PATH hit, so the $HOME/.local/repowise-venv branch is the only way the run found a program",
    );
    assert.ok(!existsSync(join(f.dir, "bin", "repowise-calls.txt")), "the fixture's own stub stayed unused — it is on no PATH this run searched");
  } finally {
    rmSync(f.dir, { recursive: true, force: true });
  }
});

test("#527 with no override, no PATH hit and no venv copy the finder comes back empty and the health steps skip loudly", () => {
  const f = fixture();
  try {
    const out = join(f.dir, "reports");
    const r = run(["--only", "health", "--out", out], green(f, { REPORT_REPOWISE: "", HOME: f.dir, PATH: repowiseFreePath() }));
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.match(r.stdout, /SKIP code health — repowise missing/, "the empty finder return lands the loud skip, install line named");
    assert.match(r.stdout, /uv tool install repowise==0\.60\.1/);
    assert.match(r.stdout, /SKIP health gate — repowise missing/);
    assert.ok(!existsSync(join(f.dir, "bin", "repowise-calls.txt")), "nothing resolved, so no program was invoked anywhere");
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

test("#476 a failed ingest falls back to the estimated basis and names the log", () => {
  const f = fixture();
  try {
    const out = join(f.dir, "reports");
    const r = run(["--out", out], green(f, { FAKE_COVERAGE_RC: "1" }));
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.match(r.stdout, /PASS js coverage/, "the conversion itself still passed");
    const summary = readFileSync(join(out, "SUMMARY.md"), "utf8");
    assert.match(summary, /coverage basis: estimated — the measured capture \(coverage\/\) could not be ingested/);
    assert.match(summary, /coverage-ingest\.log/);
    assert.match(summary, /repowise coverage add exited 1/, "the fallback names the failing command and its exit, never '(may not have run)'");
    assert.match(summary, /even after one 'repowise init --no-editor-setup' re-init and retry/, "the fallback says the report already re-inited and retried — a persisting failure is a broken ingest, not a missing prerequisite a rerun would fix");
    assert.match(summary, /- \*\*PASS\*\* `code health` — estimated: the coverage capture was not ingested — code-health\.md/, "the ingest failure is named on the verdict line, not only in the basis section");
    assert.match(readFileSync(join(out, "coverage-ingest.log"), "utf8"), /coverage add exited 1 — .*running 'repowise init --no-editor-setup' once and retrying/, "the log records the refusal, the re-init it triggered and why");
  } finally {
    rmSync(f.dir, { recursive: true, force: true });
  }
});

test("#512 the repowise stub is an argv contract: it refuses anything but the existing report paths, one or both", () => {
  const f = fixture();
  try {
    const lcov = join(f.dir, "coverage", "js-lcov.info");
    const blcov = join(f.dir, "coverage", "bashcov-lcov.info");
    mkdirSync(join(f.dir, "coverage"));
    writeFileSync(lcov, "TN:js\nSF:afk-run/src/afkqueue.mjs\nDA:1,1\nLF:1\nLH:1\nend_of_record\n");
    writeFileSync(blcov, "TN:bash\nSF:bin/report.sh\nDA:1,1\nLF:1\nLH:1\nend_of_record\n");
    const refused = spawnSync(f.repowise, ["coverage", "add", lcov, `PATH=${f.dir}`], { encoding: "utf8" });
    assert.equal(refused.status, 64, "the PATH=<root> positional is a report path to repowise 0.60.1 and matches no file — the stub must refuse it, never exit 0 on argv shape");
    assert.match(refused.stderr, /coverage add refused argv/, "the refusal says what it refused, so a fallback basis is diagnosable from the log");
    assert.match(readFileSync(join(f.dir, "bin", "repowise-calls.txt"), "utf8"), /PATH=/, "the refused argv is recorded before the refusal");
    const accepted = spawnSync(f.repowise, ["coverage", "add", lcov], { encoding: "utf8" });
    assert.equal(accepted.status, 0, accepted.stderr);
    const acceptedBoth = spawnSync(f.repowise, ["coverage", "add", blcov, lcov], { encoding: "utf8" });
    assert.equal(acceptedBoth.status, 0, acceptedBoth.stderr);
    assert.match(
      readFileSync(join(f.dir, "bin", "repowise-calls.txt"), "utf8"),
      /^coverage add \S+coverage\/bashcov-lcov\.info \S+coverage\/js-lcov\.info\n$/m,
      "both captures ride one call in either order — that is the form report.sh issues on a traced run",
    );
    const missing = spawnSync(f.repowise, ["coverage", "add", join(f.dir, "coverage", "absent.info")], { encoding: "utf8" });
    assert.equal(missing.status, 64, "a path matching no file is refused (#510: the missing-file case must stay loud)");
  } finally {
    rmSync(f.dir, { recursive: true, force: true });
  }
});

function gitFixture(opts = {}) {
  const f = fixture(opts);
  const id = { GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t" };
  spawnSync("git", ["init", "-q", f.dir], { encoding: "utf8" });
  mkdirSync(join(f.dir, "afk-run", "src"), { recursive: true });
  writeFileSync(join(f.dir, "afk-run", "src", "afkqueue.mjs"), "export const q = 1;\n");
  f.v8tolcov = join(f.dir, "bin", "v8tolcov.mjs");
  writeFileSync(
    f.v8tolcov,
    [
      'import { mkdirSync, writeFileSync } from "node:fs";',
      'const i = process.argv.indexOf("--out");',
      'const out = i !== -1 ? process.argv[i + 1] : ".";',
      'mkdirSync(out, { recursive: true });',
      'writeFileSync(out + "/js-lcov.info", "TN:js\\nSF:afk-run/src/afkqueue.mjs\\nDA:1,1\\nLF:1\\nLH:1\\nend_of_record\\n");',
      'writeFileSync(out + "/js-summary.txt", "1 file, 1 line, 100%\\n");',
    ].join("\n") + "\n",
  );
  spawnSync("git", ["-C", f.dir, "commit", "--allow-empty", "-q", "-m", "fixture"], { env: { ...process.env, ...id } });
  return f;
}

function scopingFixture(opts = {}) {
  const f = gitFixture(opts);
  mkdirSync(join(f.dir, "bin", "lib"), { recursive: true });
  copyFileSync(join(ROOT, "bin", "lib", "shipmanifest.sh"), join(f.dir, "bin", "lib", "shipmanifest.sh"));
  if (opts.renderedModule) {
    const manifest = join(f.dir, "bin", "lib", "shipmanifest.sh");
    writeFileSync(manifest, readFileSync(manifest, "utf8").replace('"vmguard-docker.mjs"\n)', `"vmguard-docker.mjs"\n  "${opts.renderedModule}"\n)`));
  }
  if (opts.health) writeFileSync(join(f.dir, "bin", "health.json"), JSON.stringify(opts.health) + "\n");
  return f;
}

function realHealthTools() {
  return {
    REPORT_HEALTHSCOPE: join(ROOT, "test", "lib", "healthscope.mjs"),
    REPORT_HEALTHPAIRS: join(ROOT, "test", "lib", "healthpairs.sh"),
  };
}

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

test("#513 the scopes: authored equals the authored-only truth, vendored is ownership, the rendered pair appears once", () => {
  const f = scopingFixture({
    health: {
      kpis: { file_count: 4, average_health: 4.5, hotspot_health: 2, worst_performer_path: "vito/front-end/src/widget.tsx", worst_performer_score: 2 },
      metrics: [
        { file_path: "afk-run/src/authored.mjs", score: 8 },
        { file_path: "afk-run/src/afkqueue.mjs", score: 6 },
        { file_path: ".sandcastle/afkqueue.mjs", score: 2 },
        { file_path: "vito/front-end/src/widget.tsx", score: 2 },
      ],
      findings: [
        { severity: "critical", file_path: "vito/front-end/src/widget.tsx", function_name: "render", reason: "render has cyclomatic complexity 30", health_impact: 1.2 },
        { severity: "high", file_path: ".sandcastle/afkqueue.mjs", function_name: "enqueue", reason: "enqueue has CRAP 30", health_impact: 0.9 },
        { severity: "medium", file_path: "afk-run/src/afkqueue.mjs", function_name: "enqueue", reason: "enqueue has cyclomatic complexity 10", health_impact: 0.5 },
      ],
    },
  });
  try {
    const out = join(f.dir, "reports");
    const r = run(["--only", "health", "--out", out], { ...green(f), ...realHealthTools() }, f.dir);
    assert.equal(r.status, 0, r.stdout + r.stderr);
    const md = readFileSync(join(out, "code-health.md"), "utf8");
    assert.match(md, /## Whole tree[\s\S]*?\*\*file_count\*\*: 4/, "the headline keeps repowise's own numbers verbatim");
    assert.match(md, /\*\*average_health\*\*: 4\.5\n/, "the whole-tree average is every analysed file, vendored and rendered included");
    const authored = md.slice(md.indexOf("## Authored"), md.indexOf("## Vendored"));
    const vendored = md.slice(md.indexOf("## Vendored"), md.indexOf("## Rendered mirrors"));
    const mirrors = md.slice(md.indexOf("## Rendered mirrors"), md.indexOf("## Findings"));
    assert.match(authored, /## Authored — 2 files, code this repo writes and improves/);
    assert.match(authored, /\*\*average_health\*\*: 7\.00/, "the authored scope is the authored-only truth — the rendered copy neither drags nor lifts it");
    assert.match(authored, /\*\*hotspot_health\*\*: 6\.00 \(`afk-run\/src\/afkqueue\.mjs`\)/);
    assert.match(authored, /\*\*critical\*\*: 0 · \*\*high\*\*: 0/);
    assert.ok(!authored.includes(".sandcastle"), "a .sandcastle copy scored as an authored file fails here — the pair is counted once, under its canonical source");
    assert.match(vendored, /## Vendored — 1 file, code vendored under `vito\/front-end\/`/);
    assert.match(vendored, /\*\*average_health\*\*: 2\.00/);
    assert.match(vendored, /\*\*critical\*\*: 1 · \*\*high\*\*: 0/, "vendored is ownership, not mirroring — its counts are its own");
    assert.match(mirrors, /## Rendered mirrors — 1 file/);
    assert.match(mirrors, /\*\*average_health\*\*: 2\.00/);
    assert.match(mirrors, /\*\*high\*\*: 1/, "the pair's findings ride the copy where they were found");
    assert.match(mirrors, /- `\.sandcastle\/afkqueue\.mjs` ← `afk-run\/src\/afkqueue\.mjs`/);
    assert.match(md, /reconciliation: authored 2 \+ vendored 1 \+ rendered mirrors 1 = 4 analysed files/, "the scoping arithmetic is printed, not implied");
    const summary = readFileSync(join(out, "SUMMARY.md"), "utf8");
    assert.match(
      summary,
      /scoping: 2 authored · 1 vendored \(vito\/front-end\/\) · 1 rendered mirrors — 2\+1\+1 = 4 analysed files; the whole-tree headline keeps today's meaning, the authored scope is the progress view/,
      "the SUMMARY line is printed by the run in the coverage-basis voice",
    );
    const calls = readFileSync(join(f.dir, "bin", "repowise-calls.txt"), "utf8").trim().split("\n");
    assert.ok(calls.includes("health --recompute --format json"), "the scoping layer reads the per-file JSON");
  } finally {
    rmSync(f.dir, { recursive: true, force: true });
  }
});

test("#513 a new module in RENDERED_SERVICE_MODULES joins the de-duplication with no edit to the report", () => {
  const f = scopingFixture({
    renderedModule: "herdr-broker-newgate.mjs",
    health: {
      kpis: { file_count: 6 },
      metrics: [
        { file_path: "afk-run/src/authored.mjs", score: 8 },
        { file_path: "afk-run/src/afkqueue.mjs", score: 6 },
        { file_path: "herdr/src/herdr-broker-newgate.mjs", score: 4 },
        { file_path: ".sandcastle/afkqueue.mjs", score: 2 },
        { file_path: ".sandcastle/herdr-broker-newgate.mjs", score: 5 },
        { file_path: "vito/front-end/src/widget.tsx", score: 3 },
      ],
      findings: [],
    },
  });
  try {
    const out = join(f.dir, "reports");
    const r = run(["--only", "health", "--out", out], { ...green(f), ...realHealthTools() }, f.dir);
    assert.equal(r.status, 0, r.stdout + r.stderr);
    const md = readFileSync(join(out, "code-health.md"), "utf8");
    const authored = md.slice(md.indexOf("## Authored"), md.indexOf("## Vendored"));
    const mirrors = md.slice(md.indexOf("## Rendered mirrors"), md.indexOf("## Findings"));
    assert.match(authored, /## Authored — 3 files/, "the canonical source stays authored");
    assert.match(authored, /\*\*hotspot_health\*\*: 4\.00 \(`herdr\/src\/herdr-broker-newgate\.mjs`\)/, "the new canonical is classified from the manifest, not a hand-copied list");
    assert.match(mirrors, /## Rendered mirrors — 2 files/);
    assert.match(mirrors, /- `\.sandcastle\/herdr-broker-newgate\.mjs` ← `herdr\/src\/herdr-broker-newgate\.mjs`/, "the new rendered copy collapsed onto its canonical with no edit to any report code");
    assert.match(md, /reconciliation: authored 3 \+ vendored 1 \+ rendered mirrors 2 = 6 analysed files/);
  } finally {
    rmSync(f.dir, { recursive: true, force: true });
  }
});

test("#513 the health ratchet's argument is byte-identical while the scores read JSON", () => {
  const f = scopingFixture({});
  try {
    const out = join(f.dir, "reports");
    const r = run(["--only", "health", "--out", out], { ...green(f), ...realHealthTools() }, f.dir);
    assert.equal(r.status, 0, r.stdout + r.stderr);
    const calls = readFileSync(join(f.dir, "bin", "repowise-calls.txt"), "utf8").trim().split("\n");
    assert.ok(calls.includes("health check HEAD...HEAD --format markdown"), "the gate's argv is untouched — ADR-0032's ratchet reads the same bytes");
    assert.ok(calls.includes("health --recompute --format json"), "the scores step reads JSON for the scoping layer");
    assert.ok(!calls.some((c) => c.startsWith("health --recompute --format md")), "no md-format scores call remains");
    const md = readFileSync(join(out, "code-health.md"), "utf8");
    assert.match(md, /scoping unavailable — the scoping layer could not read this repowise output \(healthscope\.err\)/, "an output the scoping layer cannot read degrades to the labelled raw scores");
    assert.match(md, /# scores --recompute/, "the raw scores still reach code-health.md");
    const summary = readFileSync(join(out, "SUMMARY.md"), "utf8");
    assert.match(summary, /scoping: unavailable — the scoping layer could not read this repowise output/, "the SUMMARY says the scopes were not computed");
  } finally {
    rmSync(f.dir, { recursive: true, force: true });
  }
});

test("#513 churn artifacts are footnoted with their commit counts; short-history churn is named, real work is not", () => {
  const f = scopingFixture({
    health: {
      kpis: { file_count: 2 },
      metrics: [
        { file_path: "afk-run/src/moved-once.mjs", score: 8 },
        { file_path: "afk-run/src/iterated.mjs", score: 7 },
      ],
      findings: [
        { severity: "critical", file_path: "afk-run/src/moved-once.mjs", function_name: "", reason: "90-day churn rewrote 190.3x the file's size", health_impact: 1.4, biomarker_type: "churn_risk" },
        { severity: "high", file_path: "afk-run/src/iterated.mjs", function_name: "run", reason: "90-day churn rewrote 2.1x the file's size", health_impact: 0.9, biomarker_type: "churn_risk" },
      ],
    },
  });
  const id = { GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t" };
  const add = () => spawnSync("git", ["-C", f.dir, "add", "-A"], { encoding: "utf8" });
  const commit = (msg) => {
    add();
    spawnSync("git", ["-C", f.dir, "commit", "-qm", msg], { encoding: "utf8", env: { ...process.env, ...id } });
  };
  writeFileSync(join(f.dir, "afk-run", "src", "moved-once.mjs"), "export const m = 1;\n");
  writeFileSync(join(f.dir, "afk-run", "src", "iterated.mjs"), "export const i = 1;\n");
  commit("two churn files");
  writeFileSync(join(f.dir, "afk-run", "src", "moved-once.mjs"), "export const m = 2;\n");
  commit("moved-once rewritten once — a move or split, one commit of work");
  writeFileSync(join(f.dir, "afk-run", "src", "iterated.mjs"), "export const i = 2;\n");
  commit("iterated 2");
  writeFileSync(join(f.dir, "afk-run", "src", "iterated.mjs"), "export const i = 3;\n");
  commit("iterated 3");
  try {
    const out = join(f.dir, "reports");
    const r = run(["--only", "health", "--out", out], { ...green(f), ...realHealthTools() }, f.dir);
    assert.equal(r.status, 0, r.stdout + r.stderr);
    const md = readFileSync(join(out, "code-health.md"), "utf8");
    assert.match(
      md,
      /churn ranking: `afk-run\/src\/moved-once\.mjs` \(2 commits in 90 days\) — at these paths the churn marker measures a move or a split, not iterative work; discount it when reading the rankings\./,
      "the artifact's 190x churn marker is footnoted with the commit count that produced it",
    );
    assert.ok(!/iterated\.mjs` \(/.test(md), "three commits of iterative work is not footnoted as a move");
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
    assert.match(summary, /coverage basis: estimated — no JS\/TS or shell line coverage was ingested/);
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

  const traceValue = run(["--trace=1"]);
  assert.equal(traceValue.status, 2, traceValue.stdout + traceValue.stderr);
  assert.match(traceValue.stderr, /--trace takes no value/);

  const traceWord = run(["--trace", "yes"]);
  assert.equal(traceWord.status, 2, traceWord.stdout + traceWord.stderr);
  assert.match(traceWord.stderr, /unknown argument yes/);

  const help = run(["--help"]);
  assert.equal(help.status, 0);
  assert.match(help.stdout, /usage: bin\/report\.sh/);
  assert.match(help.stdout, /\[--trace\]/, "the usage line names the trace flag");
  assert.match(help.stdout, /gives that table up/, "the usage names what the default gives up");
});

const FRESHNESS_PINS = [
  "Dockerfile.afk tracks the live provisioned copy with the pin recovered from it (freshness)",
  "Dockerfile tracks the live provisioned copy with the pins recovered from it (freshness)",
];

function suiteTestFiles() {
  const pkg = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8"));
  const globs = [...pkg.scripts.test.matchAll(/"([^"]*\/\*\.test\.mjs)"/g)].map((m) => m[1]);
  assert.ok(globs.length >= 5, `package.json's test script lost its glob list — the census derives the suite's files from it: ${pkg.scripts.test}`);
  return globs.flatMap((g) => {
    const dir = resolve(ROOT, g.slice(0, -"*.test.mjs".length));
    return readdirSync(dir)
      .filter((e) => e.endsWith(".test.mjs"))
      .map((e) => join(dir, e));
  });
}

function suiteTestTitles() {
  const re = /(?<=^|\s)(?:test|it)(?:\.(?:only|skip|todo|concurrent))?\(\s*(["'`])((?:\\.|(?!\1).)*)\1/g;
  return suiteTestFiles().flatMap((f) =>
    [...readFileSync(f, "utf8").matchAll(re)].map((m) => ({ file: f, title: m[2].replace(/\\(["'`])/g, "$1") })),
  );
}

test("#505 census: report.sh's (freshness) skip pattern and its disclosure list cover exactly the suite's two freshness pins, no more and no fewer", () => {
  const census = suiteTestTitles();
  assert.ok(census.length > 1000, `the census found only ${census.length} titles — the suite-file derivation broke`);
  const fresh = census.filter((t) => t.title.endsWith("(freshness)"));
  assert.deepEqual(
    fresh.map((t) => t.title).sort(),
    [...FRESHNESS_PINS].sort(),
    "the suite's (freshness) census drifted: a freshness test was renamed or untagged (a stale host render would silently re-enter report runs) or a new (freshness)-tagged test appeared (report.sh's skip pattern would silently exclude it) — update the census here together with bin/report.sh's skip pattern and its REPORT_FRESHNESS_TITLES disclosure",
  );
  const src = readFileSync(SCRIPT, "utf8");
  const deliveryCount = [...src.matchAll(/--test-skip-pattern=/g)].length;
  assert.equal(
    deliveryCount,
    2,
    "the escaped pattern must appear exactly twice in report.sh — once in the NODE_OPTIONS delivery into the suite run, once in the SUMMARY disclosure naming the mechanism; any other placement (e.g. a --test-skip-pattern flag appended after npm's file globs) is parsed by node as a positional argument and never reaches the test runner's filter (proven on node v22.23.3: 1705 tests ran with the flag trailing, 1703 with NODE_OPTIONS), so it would only look like the mechanism",
  );
  assert.ok(
    /NODE_OPTIONS=[^\n]*--test-skip-pattern=/.test(src),
    "the skip pattern must ride NODE_OPTIONS into the suite run — see the count assertion above for why the trailing-flag channel is inert",
  );
  const assignMatch = src.match(/--test-skip-pattern=((?:\\\\|\\\$|[^\s"'])+)/);
  assert.ok(assignMatch, "bin/report.sh lost its --test-skip-pattern delivery — the freshness pins would run in report runs and a stale host render would turn the whole 8-minute report red");
  const pattern = new RegExp(assignMatch[1].replace(/\\\\/g, "\\").replace(/\\\$/g, "$"));
  assert.deepEqual(
    fresh.filter((t) => pattern.test(t.title)).map((t) => t.title).sort(),
    [...FRESHNESS_PINS].sort(),
    "the pattern that reaches node's filter no longer matches exactly the two freshness pins — an unescaped (freshness) is a regex group matching names ending in 'freshness', not '(freshness)', so the pins would run again and a renamed pin would silently re-enter report runs",
  );
  const stray = census.filter((t) => !t.title.endsWith("(freshness)") && pattern.test(t.title));
  assert.deepEqual(
    stray.map((t) => `${t.file}: ${t.title}`),
    [],
    "the skip pattern matches a test that is not (freshness)-tagged — that test would be silently excluded from report runs without belonging to this guarded class",
  );
  const listMatch = src.match(/^REPORT_FRESHNESS_TITLES="([^"]*)"$/m);
  assert.ok(listMatch, "bin/report.sh lost its REPORT_FRESHNESS_TITLES disclosure list — the summary would no longer name the excluded checks");
  const listed = listMatch[1].split("; ");
  assert.deepEqual(
    listed.sort(),
    [...FRESHNESS_PINS].sort(),
    "the disclosure list must name exactly the two freshness pins — a reader of SUMMARY.md would otherwise be misled about which checks a report run skips",
  );
});

test("#505: the (freshness) skip pattern rides the suite invocation's NODE_OPTIONS into node's filter and keeps the freshness pin out of the TAP stream", () => {
  const f = fixture({ probe: true });
  try {
    const out = join(f.dir, "reports");
    const r = run(["--only", "tests", "--out", out], green(f));
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.match(r.stdout, /PASS tests/, "the suite step stays green with the skip pattern in place");
    assert.equal(
      readFileSync(join(f.dir, "bin", "npm-args.txt"), "utf8"),
      "test\n",
      "npm's trailing args carry nothing — the runner hardcodes the TAP reporter (a forwarded duplicate made node refuse before any test loaded, #649) and the pattern rides NODE_OPTIONS, since trailing flags after npm's file globs never reach node's filter",
    );
    const nodeOptions = readFileSync(join(f.dir, "bin", "node-options.txt"), "utf8").trimEnd();
    assert.ok(
      nodeOptions.endsWith("--test-skip-pattern=\\(freshness\\)$"),
      `NODE_OPTIONS must carry the escaped, anchored pattern into the suite's node invocation — got: ${JSON.stringify(nodeOptions)}`,
    );
    const log = readFileSync(join(out, "tests.log"), "utf8");
    assert.match(log, /^ok 1 - probe pin tracks the live copy$/m, "the sibling probe test still ran");
    assert.doesNotMatch(log, /\(freshness\)/, "the freshness-tagged probe test was excluded by the pattern, not run and not failed");
    assert.match(log, /^# tests 1$/m, "the TAP summary counts only the sibling — node's name filter omits the excluded pin from the stream entirely");
    assert.match(log, /^# fail 0$/m);
  } finally {
    rmSync(f.dir, { recursive: true, force: true });
  }
});

const HOST_STAMP = (sha) => `FROM scratch\n# ADR-0010 render stamp: tpl Dockerfile.tpl sha256:${sha} — template changed? run bin/init-repo.sh\n`;
const HOST_NOTE = (f) => `- **NOTE** \`host render\` — .sandcastle/${f} host render stale — ./bin/init-repo.sh . --skip-build`;

function pimirrorShas() {
  const r = spawnSync(
    "bash",
    [
      "-c",
      [
        "set -euo pipefail",
        `source ${JSON.stringify(join(ROOT, "bin", "lib", "pimirror.sh"))}`,
        'printf "%s\\n" "$PIMIRROR_TPL_SHA_DOCKERFILE" "$PIMIRROR_TPL_SHA_DOCKERFILE_AFK"',
      ].join("\n"),
    ],
    { encoding: "utf8" },
  );
  assert.equal(r.status, 0, `pimirror stamp probe failed: ${r.stderr}`);
  const [df, afk] = r.stdout.split("\n");
  return { df, afk };
}

function hostState(opts = {}) {
  const f = fixture(opts.stubOpts);
  const repo = join(f.dir, "repo");
  mkdirSync(join(repo, "bin", "lib"), { recursive: true });
  mkdirSync(join(repo, ".sandcastle"), { recursive: true });
  copyFileSync(join(ROOT, "bin", "lib", "pimirror.sh"), join(repo, "bin", "lib", "pimirror.sh"));
  Object.entries(opts.host ?? {}).forEach(([name, content]) => {
    writeFileSync(join(repo, ".sandcastle", name), content);
  });
  const g = spawnSync("git", ["init", "-q"], { cwd: repo, encoding: "utf8" });
  assert.equal(g.status, 0, g.stderr);
  return { ...f, repo };
}

test("#505: a stale host render adds one note row naming the file and the runnable remedy, and the verdict never changes", () => {
  const shas = pimirrorShas();
  const f = hostState({
    host: {
      "Dockerfile": HOST_STAMP("0".repeat(64)),
      "Dockerfile.afk": HOST_STAMP(shas.afk),
    },
  });
  try {
    const out = join(f.dir, "reports");
    const r = run(["--only", "tests", "--trace", "--out", out], green(f), f.repo);
    assert.equal(r.status, 0, r.stdout + r.stderr, "stale host-render state is a note, never a failed run");
    const summary = readFileSync(join(out, "SUMMARY.md"), "utf8");
    assert.ok(summary.includes(HOST_NOTE("Dockerfile")), `the note must name the stale file and the remedy:\n${summary}`);
    assert.ok(!summary.includes(HOST_NOTE("Dockerfile.afk")), "a fresh render gets no note");
    assert.equal([...summary.matchAll(/^- \*\*NOTE\*\* `host render`/gm)].length, 1, "exactly one note row for the one stale file");
    assert.match(summary, /2 passed, 0 failed, 1 skipped/, "the note is not a step — the verdict counts are untouched");
  } finally {
    rmSync(f.dir, { recursive: true, force: true });
  }
});

test("#505: missing, unreadable or malformed .sandcastle state produces the same note, never a pass/fail", () => {
  const f = hostState({
    host: {
      "Dockerfile": HOST_STAMP("deadbeef"),
    },
  });
  try {
    const out = join(f.dir, "reports");
    const r = run(["--only", "tests", "--trace", "--out", out], green(f), f.repo);
    assert.equal(r.status, 0, r.stdout + r.stderr, "malformed or missing host-render state is a note, never a failed run");
    const summary = readFileSync(join(out, "SUMMARY.md"), "utf8");
    assert.ok(summary.includes(HOST_NOTE("Dockerfile")), `the malformed stamp's note is the same note as the stale one:\n${summary}`);
    assert.ok(summary.includes(HOST_NOTE("Dockerfile.afk")), `the missing file's note is the same note as the stale one:\n${summary}`);
    assert.match(summary, /2 passed, 0 failed, 1 skipped/, "the note is not a step — the verdict counts are untouched");
  } finally {
    rmSync(f.dir, { recursive: true, force: true });
  }
});
