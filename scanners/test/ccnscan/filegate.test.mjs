/**
 * #657: the file ceiling at the gate — `--rebaseline` writes the over-ceiling
 * set, drops an entry whose file reached the ceiling or is gone, and refuses
 * to raise the recorded total without the `--reset --grew-because` pair; the
 * whole tree stays clean under the gate's exact command; and the mirror's
 * filelength step passes a clean tree, fails a planted offender and never
 * skips.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { REPO, censusLine, codeLines, runFiles, runMirror, tempMirror, tempTree, writeTree } from "./helpers.mjs";

test("#657: --rebaseline on a tree with no baseline refuses until --reset --grew-because carries the pair", () => {
  const fresh = mkdtempSync(join(tmpdir(), "ccnscan-filelength-"));
  try {
    writeTree(fresh, { "big.mjs": codeLines(301), "medium.mjs": codeLines(100) });
    const virgin = runFiles([fresh, "--rebaseline"]);
    assert.equal(virgin.status, 2, "a missing baseline is not a baseline: writing 200 from nothing is the reset hole #657's landing fell through");
    assert.match(virgin.stderr, /the baseline is missing|is missing, so there is no prior total/, "the refusal names the missing state");
    const unargued = runFiles([fresh, "--rebaseline", "--reset"]);
    assert.equal(unargued.status, 2, "--reset without a reason is refused");
    assert.match(unargued.stderr, /--reset needs --grew-because/);
    const wrote = runFiles([fresh, "--rebaseline", "--reset", "--grew-because", "the fixture has no baseline yet"]);
    assert.equal(wrote.status, 0, `stderr: ${wrote.stderr}`);
    assert.match(wrote.stdout, /reset: the total rises from \(no baseline\) to 301 — reason: the fixture has no baseline yet/, "the accepted raise states what it accepted");
    assert.deepEqual(JSON.parse(readFileSync(join(fresh, ".filelength-baseline.json"), "utf8")), { total: 301, "big.mjs": 301 }, "the baseline records the over-ceiling set, not the whole judged set");
  } finally {
    rmSync(fresh, { recursive: true, force: true });
  }
});

test("#657: --rebaseline drops an entry whose file reached the ceiling or is gone", () => {
  const shrunk = tempTree({ "big.mjs": codeLines(100) }, { total: 301, "big.mjs": 301 });
  try {
    const dropped = runFiles([shrunk, "--rebaseline"]);
    assert.equal(dropped.status, 0, `stderr: ${dropped.stderr}`);
    assert.deepEqual(JSON.parse(readFileSync(join(shrunk, ".filelength-baseline.json"), "utf8")), { total: 0 }, "a file at the ceiling drops its entry — the entry is deleted with the growth");
    assert.match(dropped.stdout, /dropped \(at or under the ceiling now, or gone\): big\.mjs/);
  } finally {
    rmSync(shrunk, { recursive: true, force: true });
  }
});

test("#657: --rebaseline refuses to raise the total, and --reset --grew-because raises it with the reason on the record", () => {
  const raise = tempTree({ "big.mjs": codeLines(301), "new.mjs": codeLines(310) }, { total: 1, "big.mjs": 301 });
  try {
    const refused = runFiles([raise, "--rebaseline"]);
    assert.equal(refused.status, 2, `stdout: ${refused.stdout}\nstderr: ${refused.stderr}`);
    assert.match(refused.stderr, /the total would rise from 1 to 611/, "the ratchet is shrink-only: a rebaseline can only lower the recorded total");
    assert.deepEqual(JSON.parse(readFileSync(join(raise, ".filelength-baseline.json"), "utf8")), { total: 1, "big.mjs": 301 }, "the refused rebaseline wrote nothing");
    const raised = runFiles([raise, "--rebaseline", "--reset", "--grew-because", "a new over-ceiling file"]);
    assert.equal(raised.status, 0, `stderr: ${raised.stderr}`);
    assert.match(raised.stdout, /reset: the total rises from 1 to 611 — reason: a new over-ceiling file/, "the deliberate raise prints the totals it accepts");
    assert.match(raised.stdout, /new\.mjs: 0 → 310 \(\+310\)/, "and every entry it raises");
    assert.deepEqual(JSON.parse(readFileSync(join(raise, ".filelength-baseline.json"), "utf8")), { total: 611, "big.mjs": 301, "new.mjs": 310 }, "the raise is recorded, reviewable in the baseline diff");
  } finally {
    rmSync(raise, { recursive: true, force: true });
  }
});

test("#657: a rename at the same length is a net-zero rebaseline — the recorded total is untouched", () => {
  const rename = tempTree({ "new.mjs": codeLines(301) }, { total: 301, "old.mjs": 301 });
  try {
    const moved = runFiles([rename, "--rebaseline"]);
    assert.equal(moved.status, 0, `stderr: ${moved.stderr}`);
    assert.deepEqual(JSON.parse(readFileSync(join(rename, ".filelength-baseline.json"), "utf8")), { total: 301, "new.mjs": 301 }, "a rename at the same length is a net-zero rebaseline — allowed, the recorded total is untouched");
  } finally {
    rmSync(rename, { recursive: true, force: true });
  }
});

test("#657: the whole tree is clean under the gate's exact command, and over == baselined holds on a rebaselined tree", () => {
  const r = runFiles([".", "--files", "--baseline", ".filelength-baseline.json", "--fail"]);
  assert.equal(r.status, 0, `stdout: ${r.stdout}\nstderr: ${r.stderr}`);
  const m = censusLine(r.stdout).match(/^files=(\d+) over=(\d+) baselined=(\d+)$/);
  assert.ok(m, `the census line: ${censusLine(r.stdout)}`);
  assert.equal(Number(m[2]), Number(m[3]), `every over-ceiling file has an entry and every entry names an over-ceiling file (census: ${censusLine(r.stdout)}) — if this fails, the tree moved without a --rebaseline`);
  assert.ok(Number(m[1]) > 200, "the judged set covers the tree, not a slice");
});

test("#657: the mirror's filelength step passes a clean tree and prints the census, and fails a planted offender — the gate's exact behavior", () => {
  const dir = tempMirror({ "app.mjs": codeLines(10) });
  try {
    const green = runMirror(dir, ["--only", "filelength"]);
    assert.equal(green.status, 0, `stdout: ${green.stdout}\nstderr: ${green.stderr}`);
    assert.match(green.stdout, /PASS filelength/);
    assert.match(green.stdout, /files=29 over=0 baselined=0/, "the copied gate script now fits its own ceiling, so the mirror's clean tree carries no entries and the census says so; the tree is still green");
    writeFileSync(join(dir, "canary.mjs"), codeLines(301));
    const red = runMirror(dir, ["--only", "filelength", "--strict"]);
    assert.equal(red.status, 1, `stdout: ${red.stdout}\nstderr: ${red.stderr}`);
    assert.match(red.stdout, /FAIL filelength/);
    assert.match(red.stdout, /canary\.mjs lines=301 ceiling=300/, "the offender reaches the gate's output, not just the scanner's");
    assert.ok(!red.stdout.includes("SKIP filelength"), "a found violation is a FAIL, never a skip");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("#657: a missing scanner is a failed step under --strict, never a skip; a missing python3 fails with the pinned install line", () => {
  const dir = tempMirror({ "app.mjs": codeLines(10) }, { scanner: false });
  try {
    const noScanner = runMirror(dir, ["--only", "filelength", "--strict"]);
    assert.equal(noScanner.status, 1, `stdout: ${noScanner.stdout}\nstderr: ${noScanner.stderr}`);
    assert.match(noScanner.stdout, /FAIL filelength/);
    assert.ok(!noScanner.stdout.includes("SKIP filelength"), "--strict turns a missing scanner into a failure — no runner would pick the check up afterwards");
    const stubBin = mkdtempSync(join(tmpdir(), "ccnscan-path-"));
    for (const tool of ["bash", "git", "mktemp", "dirname", "mkdir", "sed", "tail"]) {
      spawnSync("ln", ["-s", spawnSync("bash", ["-c", `command -v ${tool}`], { encoding: "utf8" }).stdout.trim(), join(stubBin, tool)]);
    }
    try {
      const noPython = runMirror(dir, ["--only", "filelength", "--strict"], { PATH: stubBin });
      assert.equal(noPython.status, 1, `stdout: ${noPython.stdout}\nstderr: ${noPython.stderr}`);
      assert.match(noPython.stdout, /FAIL filelength — the step cannot run here: install python3 \(the file census is python3 and its standard library only\)/);
      assert.ok(!noPython.stdout.includes("SKIP filelength"), "the push gate runs --strict, so a push is never unverified");
    } finally {
      rmSync(stubBin, { recursive: true, force: true });
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("#657: the wiring — the mirror's step, the hook's step list, npm run gate and the gates row all carry the file ceiling", () => {
  const verify = readFileSync(resolve(REPO, ".github", "scripts", "verify-local.sh"), "utf8");
  const step = readFileSync(resolve(REPO, ".github", "scripts", "verifylocallib", "steps.sh"), "utf8");
  const hints = readFileSync(resolve(REPO, ".github", "scripts", "verifylocallib", "hints.sh"), "utf8");
  assert.match(verify, /filelength\) step_filelength ;;/, "the dispatch arm exists");
  assert.match(step, /python3 scanners\/src\/ccnscan\.py \. --files --baseline \.filelength-baseline\.json --fail/, "the step judges files against the committed ratchet and refuses with --fail");
  assert.match(hints, /filelength\) printf '%s\\n' "install python3 \(the file census is python3 and its standard library only\)"/, "the hint names the missing interpreter");
  const hook = readFileSync(resolve(REPO, ".githooks", "pre-push"), "utf8");
  assert.match(hook, /GATE_STEPS=\(comments secrets assertions padding docscope zanityledger agentsbudget ccn filelength zanity depgraph complexity suite soft\)/, "the push gate runs the ceiling for every committer");
  assert.match(hook, /the seven blocking gates above already ran/, "the hook's fallback prose counts the gate it ran");
  const pkg = JSON.parse(readFileSync(resolve(REPO, "package.json"), "utf8"));
  assert.match(pkg.scripts.gate, /--only filelength/, "npm run gate is the push gate's command");
  const gates = readFileSync(resolve(REPO, "docs", "architecture", "gates.md"), "utf8");
  assert.match(gates, /^\| `filelength` \|/m, "the gates inventory carries the row that names this suite");
});
