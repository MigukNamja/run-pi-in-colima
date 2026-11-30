import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { canExec, execBase, leakLine, makeSuiteTmp, reapSuiteTmp } from "../.github/scripts/suite-tmpdir.mjs";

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

test("execBase skips a base that cannot run programs and keeps the first that can", () => {
  const probe = (dir) => dir !== "/noexec";
  assert.equal(execBase({ candidates: ["/noexec", undefined, "/repo/tmp", "/other"], probe }), "/repo/tmp");
  assert.equal(execBase({ candidates: ["/ok", "/repo/tmp"], probe }), "/ok");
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
