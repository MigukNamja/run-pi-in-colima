import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { REPO, SCANNER, censusLine, codeLines, gitTree, jsonLines, runFiles, runMirror, tempMirror, tempTree, writeTree } from "./helpers.mjs";
import { createSuiteClone, removeSuiteClone } from "../../../.github/scripts/suiteclone.mjs";
import { classSteps, rows } from "../../../.github/scripts/test/steplist.mjs";

test("#657: a change that touches a file past the ceiling has to land it at or under 200 — trimming to 295 is not a repair", () => {
  const root = gitTree({ "big.mjs": codeLines(305) });
  try {
    writeFileSync(join(root, "big.mjs"), codeLines(295));
    const trimmed = runFiles([root, "--files", "--fail", "--base", "HEAD"]);
    assert.equal(trimmed.status, 1, `stdout: ${trimmed.stdout}\nstderr: ${trimmed.stderr}`);
    assert.match(trimmed.stdout, /big\.mjs lines=295 ceiling=300 reach=305 soft=200/, "the offender is named with the reach the change started from and the bound it had to come down to");
    assert.equal(censusLine(trimmed.stdout), "files=1 over=0 crossed=1", "the census separates the absolute offenders from the ones the change carried over");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("#657: the split that pays the debt down passes — the rule wants the file under 200, not merely under the ceiling", () => {
  const root = gitTree({ "big.mjs": codeLines(305), "other.mjs": codeLines(10) });
  try {
    writeTree(root, { "big-a.mjs": codeLines(150), "big-b.mjs": codeLines(150) });
    writeFileSync(join(root, "big.mjs"), codeLines(60));
    const split = runFiles([root, "--files", "--fail", "--base", "HEAD"]);
    assert.equal(split.status, 0, `stdout: ${split.stdout}\nstderr: ${split.stderr}`);
    assert.match(split.stdout, /files=4 over=0 crossed=0/, "the tree is clean once the over-cap file came down under the soft cap");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("#657: the rule reads what a change adds, not what the file weighs when it lands", () => {
  const base = codeLines(250).split("\n").slice(0, -1);
  const root = gitTree({ "grow.mjs": `${base.join("\n")}\n` });
  try {
    writeFileSync(join(root, "grow.mjs"), `${base.slice(15).join("\n")}\n${codeLines(60)}`);
    const edited = runFiles([root, "--files", "--fail", "--base", "HEAD"]);
    assert.equal(edited.status, 1, `stdout: ${edited.stdout}\nstderr: ${edited.stderr}`);
    const m = edited.stdout.match(/grow\.mjs lines=(\d+) ceiling=300 reach=(\d+) soft=200/);
    assert.ok(m, `the refusal names the reach: ${edited.stdout}`);
    assert.equal(Number(m[1]), 295, "the file lands under the ceiling, which is exactly the hover the rule refuses");
    assert.ok(Number(m[2]) > 300, `the reach is what the change carried the file to: ${edited.stdout}`);
    writeFileSync(join(root, "grow.mjs"), codeLines(200));
    assert.equal(runFiles([root, "--files", "--fail", "--base", "HEAD"]).status, 0, "at the soft cap the same tree is clean");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("#657: the rule reads the change, so a tree with no base ref falls back to the absolute ceiling alone", () => {
  const root = tempTree({ "hover.mjs": codeLines(295), "big.mjs": codeLines(301) });
  try {
    const r = runFiles([root, "--files", "--fail"]);
    assert.equal(r.status, 1, `stdout: ${r.stdout}\nstderr: ${r.stderr}`);
    assert.match(r.stdout, /cap-cross: skipped \(no base ref\)/, "the skip is printed, never silent: without a base the rule cannot read a change");
    assert.match(r.stdout, /big\.mjs lines=301 ceiling=300/, "the ceiling still refuses on its own");
    assert.ok(!r.stdout.includes("hover.mjs"), "a file under the ceiling and outside any change is not judged by a rule that reads the change");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("#657: JSON data is held to 400 absolutely and sits outside the rule — it has no soft cap to come down to", () => {
  const root = gitTree({ "map.json": jsonLines(390) });
  try {
    writeFileSync(join(root, "map.json"), jsonLines(405));
    const grown = runFiles([root, "--files", "--fail", "--base", "HEAD"]);
    assert.equal(grown.status, 1, `stdout: ${grown.stdout}\nstderr: ${grown.stderr}`);
    assert.match(grown.stdout, /map\.json lines=405 ceiling=400/);
    writeFileSync(join(root, "map.json"), jsonLines(398));
    const trimmed = runFiles([root, "--files", "--fail", "--base", "HEAD"]);
    assert.equal(trimmed.status, 0, `stdout: ${trimmed.stdout}\nstderr: ${trimmed.stderr}`);
    assert.match(trimmed.stdout, /files=1 over=0 crossed=0/, "a data file the change pushed past 400 and brought back under it is not smacked to 200");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("#657: the whole tree is clean under the gate's exact command", () => {
  const r = runFiles([".", "--files", "--fail"]);
  assert.equal(r.status, 0, `stdout: ${r.stdout}\nstderr: ${r.stderr}`);
  const m = censusLine(r.stdout).match(/^files=(\d+) over=(\d+) crossed=(\d+)$/);
  assert.ok(m, `the census line: ${censusLine(r.stdout)}`);
  assert.equal(Number(m[2]), 0, `no file is over its ceiling (census: ${censusLine(r.stdout)})`);
  assert.equal(Number(m[3]), 0, `no file in this change crossed a ceiling and stayed above the soft cap (census: ${censusLine(r.stdout)})`);
  assert.ok(Number(m[1]) > 200, "the judged set covers the tree, not a slice");
});

test("#657: the suite clone carries the source's remote-tracking origin/main, so a stale local main cannot drag the gate's base back into merged history", () => {
  const root = mkdtempSync(join(tmpdir(), "ccnscan-staleorigin-"));
  try {
    const git = (args) => {
      const r = spawnSync("git", args, { cwd: root, encoding: "utf8" });
      assert.equal(r.status, 0, `git ${args.join(" ")} failed in the fixture: ${r.stderr}`);
      return r;
    };
    const baseLines = codeLines(288).split("\n").slice(0, -1);
    const gapLines = [...baseLines.slice(0, 100), ...Array.from({ length: 13 }, (_, i) => `export const w${i} = ${i};`), ...baseLines.slice(111)];
    const commit = (message) => git(["-c", "user.email=g@t", "-c", "user.name=g", "commit", "-qam", message]);
    git(["init", "-q", "-b", "main"]);
    writeFileSync(join(root, ".gitignore"), "tmp/\n");
    writeFileSync(join(root, "grow.mjs"), `${baseLines.join("\n")}\n`);
    git(["add", "-A"]);
    commit("base");
    writeFileSync(join(root, "grow.mjs"), `${gapLines.join("\n")}\n`);
    commit("gap");
    const gapSha = git(["rev-parse", "HEAD"]).stdout.trim();
    git(["checkout", "-q", "--detach"]);
    git(["branch", "-f", "main", "HEAD~1"]);
    git(["update-ref", "refs/remotes/origin/main", gapSha]);
    const clone = createSuiteClone(root);
    try {
      const cloneScan = (dir) => spawnSync("python3", [SCANNER, ".", "--files", "--fail"], { cwd: dir, encoding: "utf8", env: Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith("VERIFY_") && !key.startsWith("GIT_"))) });
      const green = cloneScan(clone);
      assert.equal(green.status, 0, `stdout: ${green.stdout}\nstderr: ${green.stderr}`);
      assert.match(green.stdout, /files=1 over=0 crossed=0/, "the clone judges the tree against the remote-tracking base its own history already carries");
      const planted = [...gapLines.slice(0, 50), ...Array.from({ length: 13 }, (_, i) => `export const x${i} = ${i};`), ...gapLines.slice(53)];
      writeFileSync(join(clone, "grow.mjs"), `${planted.join("\n")}\n`);
      const red = cloneScan(clone);
      assert.equal(red.status, 1, `stdout: ${red.stdout}\nstderr: ${red.stderr}`);
      assert.match(red.stdout, /grow\.mjs lines=300 ceiling=300 reach=303 soft=200/, "a change planted against the same base is still refused");
      assert.match(red.stdout, /files=1 over=0 crossed=1/, "the planted crossing is the only offender");
    } finally {
      removeSuiteClone(clone);
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("#657: the mirror's filelength step passes a clean tree and prints the census, and fails a planted offender — the gate's exact behavior", () => {
  const dir = tempMirror({ "app.mjs": codeLines(10) });
  try {
    const green = runMirror(dir, ["--only", "filelength"]);
    assert.equal(green.status, 0, `stdout: ${green.stdout}\nstderr: ${green.stderr}`);
    assert.match(green.stdout, /PASS filelength/);
    assert.match(green.stdout, /files=\d+ over=0 crossed=0/, "the mirror's clean tree carries no offender and the census says so");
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

test("#657: the registry carries the file ceiling as a push step, and the step and hint it names are real", () => {
  const step = readFileSync(resolve(REPO, ".github", "scripts", "verifylocallib", "steps.sh"), "utf8");
  const row = rows().find((candidate) => candidate.name === "filelength");
  assert.ok(row, "the registry must carry a filelength step");
  assert.equal(row.klass, "push", "the push gate runs the ceiling");
  assert.equal(row.func, "step_filelength", "the row routes to the step that judges files");
  assert.match(row.hint, /install python3/, "the row's hint names the missing interpreter");
  assert.match(step, /python3 scanners\/src\/ccnscan\.py \. --files --fail/, "the step judges every file against the absolute ceiling with no record to hide behind");
  assert.ok(!step.includes("--baseline"), "the step reads no baseline: the ceiling is absolute");
  assert.ok(classSteps("push").includes("filelength"), "the push gate runs the ceiling for every committer");
  const hook = readFileSync(resolve(REPO, ".githooks", "pre-commit"), "utf8");
  assert.ok(!hook.includes(".filelength-baseline.json"), "the commit hook runs the ceiling on every commit, with no baseline file to gate the check on");
  const pkg = JSON.parse(readFileSync(resolve(REPO, "package.json"), "utf8"));
  assert.match(pkg.scripts.gate, /--only filelength/, "npm run gate is the push gate's command");
  const gates = readFileSync(resolve(REPO, "docs", "architecture", "gates.md"), "utf8");
  assert.match(gates, /^\| `filelength` \|/m, "the gates inventory carries the row that names this suite");
});