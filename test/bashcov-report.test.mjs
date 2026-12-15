import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ROOT, TOOL, SELECT, SAMPLE, DOCTOR, BASH_RUNNER, TRACED, NO_TRACER, runBashcov } from "./bashcov-fixture.mjs";

test("#194 exit contract: a failing command's status propagates; a green command with zero traces exits 3", () => {
  const out1 = mkdtempSync(join(tmpdir(), "bashcov-"));
  try {
    runBashcov(out1, ["bash", "-c", "exit 7"], { status: 7 });
  } finally {
    rmSync(out1, { recursive: true, force: true });
  }
  const out2 = mkdtempSync(join(tmpdir(), "bashcov-"));
  try {
    runBashcov(out2, ["true"], { status: 3 });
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
    const call = (fn, candidates) =>
      spawnSync("bash", ["-c", `source "${SELECT}"; ${fn} "$@"`, "select", ...candidates], { encoding: "utf8" });

    assert.equal(
      call("bashcov_select_bash", [old32, good52]).stdout.trim(),
      good52,
      "a 3.2 candidate first in the list must not win — macOS /bin/bash is 3.2, and taking it made the tracer run the whole suite and then report that it captured nothing",
    );
    assert.equal(call("bashcov_select_bash", [old41, good52]).stdout.trim(), good52, "4.1 has no BASH_XTRACEFD either");
    assert.equal(
      call("bashcov_select_bash", [old32, old41]).status,
      1,
      "no candidate can trace must be a refusal, not a silent fall-through to one that cannot",
    );
    assert.equal(call("bashcov_first_bash", [old41, good52]).stdout.trim(), old41, "the fallback for a 3.2-only host is the first that exists, so the suite still runs");
    assert.equal(
      call("bashcov_first_bash", [old32, old41]).stdout.trim(),
      old32,
      "when nothing can trace, the fallback still runs the command — honest silence beats refusing to run the suite at all",
    );
    assert.equal(call("bashcov_select_bash", [join(dir, "absent"), good52]).stdout.trim(), good52, "a candidate that does not exist is skipped, not an error");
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
    const r = runBashcov(out, ["bash", "-c", `source ${JSON.stringify(SAMPLE)}`]);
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
    const r = runBashcov(out, ["bash", DOCTOR, "--help"]);
    const row = r.stdout.split("\n").find((l) => /^bin\/afk-doctor\.sh\s+\d+\/\d+/.test(l));
    assert.ok(row, "the listed module's row is present");
    const cov = Number(row.trim().split(/\s+/)[1].split("/")[0]);
    assert.ok(cov > 0, `running the listed module traces (got ${cov})`);
    assert.ok(row.trim().endsWith("*"), `a listed non-zero row stays marked: ${JSON.stringify(row)}`);
  } finally {
    rmSync(out, { recursive: true, force: true });
  }
});
