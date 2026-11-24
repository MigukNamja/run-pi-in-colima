
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";

const ROOT = resolve(import.meta.dirname, "..");
const TOOL = resolve(ROOT, "harness", "lib", "bashcov.sh");
const SELECT = resolve(ROOT, "harness", "lib", "bashcov-select.sh");
const SENTENCES = resolve(ROOT, "bin", "lib", "sentences.sh");
const DOCTOR = resolve(ROOT, "bin", "afk-doctor.sh");

function bashVersionAtLeast42(version) {
  const [major, minor] = version.split(".").map(Number);
  return major > 4 || (major === 4 && minor >= 2);
}

function tracedCandidate(line) {
  const [candidate, version] = line.split(" ");
  if (!candidate || !version || version === "FAIL") return null;
  return bashVersionAtLeast42(version) ? candidate : null;
}

function resolveBash() {
  const candidates = [process.env.BASHCOV_BASH, "/opt/homebrew/bin/bash", "/usr/local/bin/bash", "bash"].filter(Boolean);
  const probe = spawnSync(
    "bash",
    [
      "-c",
      'for c in "$@"; do case "$c" in */*) [ -e "$c" ] || continue;; esac; v="$($c -c \'printf %s "${BASH_VERSINFO[0]}.${BASH_VERSINFO[1]}"\' 2>/dev/null)" || { printf "%s FAIL\\n" "$c"; continue; }; printf "%s %s\\n" "$c" "$v"; done',
      "bashcov-probe",
      ...candidates,
    ],
    { encoding: "utf8" },
  );
  if (probe.status !== 0) return null;
  for (const line of probe.stdout.split("\n")) {
    const found = tracedCandidate(line);
    if (found) return found;
  }
  return null;
}

const BASH = resolveBash();
const BASH_RUNNER = BASH ?? "bash";
const TRACED = BASH && BASH.includes("/")
  ? { PATH: `${dirname(BASH)}:${process.env.PATH ?? ""}` }
  : {};
const NO_TRACER = BASH
  ? {}
  : { skip: "bashcov needs bash >= 4.2 (BASH_XTRACEFD); this host's bash is older and no 4.2+ bash was found — CI covers the tracer on bash 5" };

function run(outDir, cmd, { status = 0 } = {}) {
  const r = spawnSync(BASH_RUNNER, [TOOL, "--out", outDir, "--", ...cmd], {
    encoding: "utf8",
    cwd: ROOT,
    env: { ...process.env, ...TRACED },
  });
  assert.equal(r.status, status, `bashcov must exit ${status}; stderr: ${r.stderr}`);
  return r;
}

function parseLcovRecord(rec) {
  const rel = rec.match(/^SF:(.+)$/m)[1];
  const da = [...rec.matchAll(/^DA:(\d+),(\d+)$/gm)];
  return {
    rel,
    da,
    lf: Number(rec.match(/^LF:(\d+)$/m)[1]),
    lh: Number(rec.match(/^LH:(\d+)$/m)[1]),
    hitLines: da.filter((m) => m[2] === "1").map((m) => Number(m[1])),
  };
}

function lineSet(out, rel) {
  return new Set(
    readFileSync(join(out, "lines", `${rel.replaceAll("/", "_")}.lines`), "utf8")
      .split("\n").filter(Boolean).map(Number),
  );
}

test("#194 the tracer measures sourcing a bin/lib module end-to-end", NO_TRACER, () => {
  const out = mkdtempSync(join(tmpdir(), "bashcov-"));
  try {
    const r = run(out, ["bash", "-c", `source ${JSON.stringify(SENTENCES)}`]);
    assert.match(r.stdout, /bin\/lib\/sentences\.sh\s+\d+\/\d+\s+\d/, "per-file row in the summary");
    assert.match(r.stdout, /TOTAL\s+\d+\/\d+/, "TOTAL row in the summary");
    assert.ok(existsSync(join(out, "summary.txt")), "summary.txt artifact");
    const row = r.stdout.split("\n").find((l) => l.includes("bin/lib/sentences.sh"));
    const cov = Number(row.trim().split(/\s+/)[1].split("/")[0]);
    assert.ok(cov >= 2, `sourcing must cover the assignments (got ${cov})`);
    const lines = readFileSync(join(out, "lines", "bin_lib_sentences.sh.lines"), "utf8")
      .split("\n")
      .filter(Boolean)
      .map(Number);
    const physical = readFileSync(SENTENCES, "utf8").split("\n").length;
    assert.ok(lines.length > 0, "lines artifact is populated");
    assert.ok(lines.every((n) => n >= 1 && n <= physical), "line numbers within file bounds");
    assert.ok(!lines.includes(1), "line 1 (comment) must not count as executed");
    const total = Number(row.trim().split(/\s+/)[1].split("/")[1]);
    assert.ok(total <= physical, `candidates (${total}) must not exceed physical lines (${physical})`);
  } finally {
    rmSync(out, { recursive: true, force: true });
  }
});

test("#512 the tracer writes an lcov artifact: repo-relative SF, per-candidate DA, LF == the table's total", NO_TRACER, () => {
  const out = mkdtempSync(join(tmpdir(), "bashcov-"));
  try {
    run(out, ["bash", "-c", `source ${JSON.stringify(SENTENCES)}`]);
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
    assert.ok(records.some((r) => r.includes("SF:bin/lib/sentences.sh")), "the sourced module has a record");
    assert.ok(sawZeroHitRecord, "at least one measured bin/ file is unhit in this run — its 0% must be measured (all DA:0), not absent");
    const sentencesRec = records.find((r) => r.includes("SF:bin/lib/sentences.sh"));
    const sentencesExecuted = new Set(readFileSync(join(out, "lines", "bin_lib_sentences.sh.lines"), "utf8")
      .split("\n").filter(Boolean).map(Number));
    const sentencesHits = [...sentencesRec.matchAll(/^DA:(\d+),1$/gm)].map((m) => Number(m[1]));
    assert.ok(sentencesHits.length >= 2, `sourcing covers the assignments (got ${sentencesHits.length})`);
    assert.ok(sentencesHits.every((n) => sentencesExecuted.has(n)), "hit DA lines match the executed set");
  } finally {
    rmSync(out, { recursive: true, force: true });
  }
});

test("#512 a captured-nothing run leaves no lcov behind (exit 3, no artifact to ingest)", () => {
  const out = mkdtempSync(join(tmpdir(), "bashcov-"));
  try {
    run(out, ["true"], { status: 3 });
    assert.ok(!existsSync(join(out, "bashcov-lcov.info")), "no lcov when no trace data was captured");
  } finally {
    rmSync(out, { recursive: true, force: true });
  }
});

test("#194 the tracer is observationally inert: traced stdout/stderr are byte-identical", NO_TRACER, () => {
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

test("#194 set -u safety: a bash -u -c body traces without unbound-variable deaths", NO_TRACER, () => {
  const out = mkdtempSync(join(tmpdir(), "bashcov-"));
  try {
    const r = spawnSync(
      BASH,
      [TOOL, "--out", out, "--", "bash", "-u", "-c", `source ${JSON.stringify(SENTENCES)}; echo U-OK`],
      { encoding: "utf8", cwd: ROOT, env: { ...process.env, ...TRACED } },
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
    run(out2, ["true"], { status: 3 });
  } finally {
    rmSync(out2, { recursive: true, force: true });
  }
});

test("#194 usage errors exit 2", () => {
  const out = mkdtempSync(join(tmpdir(), "bashcov-"));
  try {
    const r1 = spawnSync("bash", [TOOL, "--out", out], { encoding: "utf8", cwd: ROOT });
    assert.equal(r1.status, 2, `args ["--out", <dir>] must be a usage error`);
    assert.match(r1.stderr, /bashcov:/, "usage errors explain themselves on stderr");
    const r2 = spawnSync("bash", [TOOL, "--bogus", "--", "true"], { encoding: "utf8", cwd: ROOT });
    assert.equal(r2.status, 2, `args ["--bogus", "--", "true"] must be a usage error`);
    assert.match(r2.stderr, /bashcov:/, "usage errors explain themselves on stderr");
  } finally {
    rmSync(out, { recursive: true, force: true });
  }
});

test("#366 bash selection takes the first candidate that CAN TRACE, and refuses when none can — stubbed, so any host runs it", () => {
  const dir = mkdtempSync(join(tmpdir(), "bashselect-"));
  try {
    const stub = (name, version) => {
      const p = join(dir, name);
      writeFileSync(p, `#!/bin/sh\nif [ "$1" = "-c" ]; then printf ${version}; exit 0; fi\nexit 0\n`, { mode: 0o755 });
      return p;
    };
    const old32 = stub("bash32", "3.2");
    const old41 = stub("bash41", "4.1");
    const good52 = stub("bash52", "5.2");
    const call = (fn, ...candidates) =>
      spawnSync("bash", ["-c", `source "${SELECT}"; ${fn} "$@"`, "select", ...candidates], { encoding: "utf8" });

    assert.equal(
      call("bashcov_select_bash", old32, good52).stdout.trim(),
      good52,
      "a 3.2 candidate first in the list must not win — macOS /bin/bash is 3.2, and taking it made the tracer run the whole suite and then report that it captured nothing",
    );
    assert.equal(call("bashcov_select_bash", old41, good52).stdout.trim(), good52, "4.1 has no BASH_XTRACEFD either");
    assert.equal(
      call("bashcov_select_bash", old32, old41).status,
      1,
      "no candidate can trace must be a refusal, not a silent fall-through to one that cannot",
    );
    assert.equal(call("bashcov_first_bash", old41, good52).stdout.trim(), old41, "the fallback for a 3.2-only host is the first that exists, so the suite still runs");
    assert.equal(
      call("bashcov_first_bash", old32, old41).stdout.trim(),
      old32,
      "when nothing can trace, the fallback still runs the command — honest silence beats refusing to run the suite at all",
    );
    assert.equal(call("bashcov_select_bash", join(dir, "absent"), good52).stdout.trim(), good52, "a candidate that does not exist is skipped, not an error");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("#366 the tracer picks bash by version, not by path order — macOS /bin/bash is 3.2 and an existence check chooses it", NO_TRACER, () => {
  const out = mkdtempSync(join(tmpdir(), "bashcov-"));
  try {
    const old = join(out, "oldbash");
    writeFileSync(old, '#!/bin/sh\nif [ "$1" = "-c" ]; then printf 3.2; exit 0; fi\nexec /bin/bash "$@"\n', { mode: 0o755 });
    const runOut = join(out, "run");
    const r = spawnSync(BASH_RUNNER, [TOOL, "--out", runOut, "--", BASH_RUNNER, "-c", "true"], {
      encoding: "utf8",
      cwd: ROOT,
      env: { ...process.env, ...TRACED, BASHCOV_BASH: old },
    });
    assert.ok(r.status === 0 || r.status === 3, `the tracer must run, not die: ${r.stderr}`);
    const shim = readFileSync(join(runOut, "shim", "bash"), "utf8").split("\n")[0];
    assert.notEqual(
      shim,
      `#!${old}`,
      "BASHCOV_BASH naming a pre-4.2 bash must be skipped in favour of a 4.2+ candidate — taking the first path that exists is how the macOS tracer captured nothing for as long as macOS was untested",
    );
    assert.match(shim, /^#!\//, `the shim must name an absolute interpreter (got ${shim})`);
    const interpreter = shim.replace(/^#!\s*/, "");
    const probe = spawnSync(interpreter, ["-c", 'printf %s.%s "${BASH_VERSINFO[0]}" "${BASH_VERSINFO[1]}"'], { encoding: "utf8" });
    assert.equal(probe.status, 0, `the shim's interpreter must be a runnable bash (${interpreter}): ${probe.stderr}`);
    const [major, minor] = probe.stdout.split(".").map(Number);
    assert.ok(
      major > 4 || (major === 4 && minor >= 2),
      `the shim runs ${interpreter}, which reports bash ${probe.stdout} — a tracer that execs a pre-4.2 bash captures nothing and says so only after running the whole suite. Selection is by version: on macOS /bin/bash is 3.2 and it is the FIRST candidate that exists, so an existence check chooses the one bash that cannot trace`,
    );
  } finally {
    rmSync(out, { recursive: true, force: true });
  }
});

test("#317 tracer-blind rows carry the marker and the legend; unlisted 0% rows stay unmarked", NO_TRACER, () => {
  const out = mkdtempSync(join(tmpdir(), "bashcov-"));
  try {
    const r = run(out, ["bash", "-c", `source ${JSON.stringify(SENTENCES)}`]);
    const lines = r.stdout.split("\n");
    const totalIdx = lines.findIndex((l) => l.startsWith("TOTAL"));
    const legendIdx = lines.findIndex((l) => l.startsWith("* "));
    assert.ok(totalIdx > 0, "the TOTAL row is present");
    assert.ok(legendIdx > totalIdx, "a one-line legend follows the table");
    const legend = lines[legendIdx];
    assert.match(legend, /tracer-blind/, "the legend names the tracer-blind set");
    assert.match(legend, /these tests spawn bash in a way the tracer does not reliably observe/, "the claim is mechanism-scoped, never 'cannot see' or 'unmeasured'");
    assert.match(legend, /guards\/libcoveragemap\.test\.mjs/, "the legend points to the coverage map for the per-module why");
    const blind = lines.find((l) => l.startsWith("bin/afk-doctor.sh"));
    assert.ok(blind, "a listed module's row is present");
    assert.ok(blind.trim().endsWith("*"), `a listed row is marked even where it shows 0%: ${JSON.stringify(blind)}`);
    const plain = lines.find((l) => l.startsWith("bin/lib/slice/afkslice.sh"));
    assert.ok(plain, "an unlisted module's row is present");
    assert.ok(!plain.trim().endsWith("*"), `an unlisted 0% row is never marked — it remains genuine signal: ${JSON.stringify(plain)}`);
  } finally {
    rmSync(out, { recursive: true, force: true });
  }
});

test("#317 the marker marks the mechanism, not the number — a listed module tracing non-zero stays marked", NO_TRACER, () => {
  const out = mkdtempSync(join(tmpdir(), "bashcov-"));
  try {
    const r = run(out, ["bash", DOCTOR, "--help"]);
    const row = r.stdout.split("\n").find((l) => /^bin\/afk-doctor\.sh\s+\d+\/\d+/.test(l));
    assert.ok(row, "the listed module's row is present");
    const cov = Number(row.trim().split(/\s+/)[1].split("/")[0]);
    assert.ok(cov > 0, `running the listed module traces (got ${cov})`);
    assert.ok(row.trim().endsWith("*"), `a listed non-zero row stays marked: ${JSON.stringify(row)}`);
  } finally {
    rmSync(out, { recursive: true, force: true });
  }
});
