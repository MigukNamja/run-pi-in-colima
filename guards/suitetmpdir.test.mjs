import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { scratchBase } from "../harness/lib/nonrepodir.mjs";
import { candidateList, canExec, chooseScratch, execBase, inRepo, leakLine, makeSuiteTmp, reapSuiteTmp } from "../.github/scripts/suite-tmpdir.mjs";

test("reapSuiteTmp removes the private dir and names what tests left in it", () => {
  const base = mkdtempSync(join(tmpdir(), "suitetmp-base-"));
  try {
    const dir = makeSuiteTmp(base);
    mkdirSync(join(dir, "vitoca-x"));
    writeFileSync(join(dir, "vitoca-x", "k"), "k");
    const left = reapSuiteTmp(dir);
    assert.deepEqual(left, ["vitoca-x"]);
    assert.equal(existsSync(dir), false);
    assert.match(leakLine(left), /1 temp entries left behind.*vitoca-x/);
    assert.equal(leakLine([]), "");
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});

test("a suite run leaves no litter in the parent TMPDIR", () => {
  const base = mkdtempSync(join(tmpdir(), "suitetmp-run-"));
  const repo = mkdtempSync(join(tmpdir(), "suitetmp-repo-"));
  try {
    mkdirSync(join(repo, "t"));
    writeFileSync(join(repo, "t", "a.test.mjs"), 'import{mkdtempSync}from"node:fs";import{tmpdir}from"node:os";import{join}from"node:path";import{test}from"node:test";test("x",()=>{mkdtempSync(join(tmpdir(),"leak-"))});\n');
    writeFileSync(join(repo, "t", "b.test.mjs"), 'import{test}from"node:test";test("y",()=>{});\n');
    const script = join(import.meta.dirname, "..", "scripts", "test-parallel.mjs");
    const r = spawnSync(process.execPath, [script, "t/*.test.mjs"], { cwd: repo, encoding: "utf8", env: { ...process.env, TMPDIR: base, SUITE_IN_CLONE: "1" } });
    assert.match(r.stderr, /temp entries left behind/);
    assert.deepEqual(readdirSync(base), []);
  } finally {
    rmSync(base, { recursive: true, force: true });
    rmSync(repo, { recursive: true, force: true });
  }
});

const pick = (over = {}) => chooseScratch({ candidates: ["/a", "/b"], probe: () => true, free: () => 1e9, minKb: 100, inside: () => false, exists: () => true, repoTmp: "/repo/tmp", repoRoot: "/repo", ...over });

test("execBase skips a base that cannot run programs and keeps the first that can", () => {
  const probe = (dir) => dir !== "/noexec";
  const base = { inside: () => false, probe };
  assert.equal(execBase({ ...base, candidates: ["/noexec", "/other", "/last"] }), "/other");
  assert.equal(execBase({ ...base, candidates: ["/ok", "/other"] }), "/ok");
});

test("inRepo rejects a .git directory and a worktree .git file alike", () => {
  const root = mkdtempSync(join(scratchBase(), "suitetmp-inrepo-"));
  try {
    mkdirSync(join(root, "a", ".git"), { recursive: true });
    mkdirSync(join(root, "a", "deep"), { recursive: true });
    mkdirSync(join(root, "b", "deep"), { recursive: true });
    writeFileSync(join(root, "b", ".git"), "gitdir: /x\n");
    mkdirSync(join(root, "c"));
    assert.equal(inRepo(join(root, "a", "deep")), true);
    assert.equal(inRepo(join(root, "b", "deep", "missing")), true);
    assert.equal(inRepo(join(root, "c")), false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("inRepo stops walking ancestors at the depth limit and reports false", () => {
  let calls = 0;
  const got = inRepo("/one/two/three/four", () => {
    calls += 1;
    return false;
  }, 2);
  assert.equal(got, false);
  assert.equal(calls, 2);
});

test("candidateList keeps the documented order and drops blanks and duplicates", () => {
  const env = { TMPDIR: "/t", CEZAR_GATE_SCRATCH: "/g", XDG_CACHE_HOME: "/x", HOME: "/h" };
  assert.deepEqual(candidateList({ env, home: "/h", osTmp: "/t", name: "n" }), ["/t", "/g", "/x/cezar-gate/n", "/h/.cache/cezar-gate/n", "/state/tmp", "/h/tmp/cezar-gate/n"]);
  assert.deepEqual(candidateList({ env: {}, home: undefined, osTmp: "/o", name: "n" }), ["/o", "/state/tmp"]);
});

test("chooseScratch skips in-repo, noexec, missing and low-space candidates with their reasons", () => {
  const got = pick({
    candidates: ["/inrepo", "/noexec", "/gone", "/small", "/good"],
    inside: (d) => d === "/inrepo",
    probe: (d) => d === "/small" || d === "/good",
    exists: (d) => d !== "/gone",
    free: (d) => (d === "/small" ? 5 : 1e9),
  });
  assert.equal(got.dir, "/good");
  assert.equal(got.ceiling, null);
  assert.deepEqual(got.log, ["skip /inrepo: in-repo", "skip /noexec: noexec", "skip /gone: missing", "skip /small: low-space (5KB < 100KB)", "chosen /good"]);
});

test("chooseScratch takes the largest roomy-enough executable candidate and warns when none has the space", () => {
  const got = pick({ free: (d) => ({ "/a": 10, "/b": 50 })[d] });
  assert.equal(got.dir, "/b");
  assert.match(got.warn, /no candidate has 100KB free/);
});

test("chooseScratch falls to the repo tmp and reports the ceiling only when nothing outside a repo can run programs", () => {
  const got = pick({ inside: () => true });
  assert.equal(got.dir, "/repo/tmp");
  assert.equal(got.ceiling, "/repo");
  assert.match(got.warn, /GIT_CEILING_DIRECTORIES must be \/repo/);
  assert.equal(pick().ceiling, null);
});

test("chooseScratch fails with no directory only when nothing at all can run programs", () => {
  const got = pick({ probe: () => false });
  assert.equal(got.dir, null);
  assert.equal(execBase({ candidates: ["/a"], probe: () => false, inside: () => false, repoTmp: "/r" }), tmpdir());
});

test("canExec is true for a real writable folder and false for a missing parent", () => {
  const base = mkdtempSync(join(tmpdir(), "suitetmp-exec-"));
  try {
    canExec(base);
    assert.deepEqual(readdirSync(base), []);
    writeFileSync(join(base, "f"), "x");
    assert.equal(canExec(join(base, "f", "sub")), false);
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});

test("reapSuiteTmp never throws when the delete fails and says so", () => {
  const base = mkdtempSync(join(tmpdir(), "suitetmp-fail-"));
  try {
    const dir = makeSuiteTmp(base);
    const left = reapSuiteTmp(dir, () => {
      throw Object.assign(new Error("busy"), { code: "ENOTEMPTY" });
    });
    assert.match(leakLine(left), /reap failed: ENOTEMPTY/);
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});
