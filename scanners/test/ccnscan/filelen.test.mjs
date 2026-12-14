/**
 * #657: the file-length pass — code at 300 lines, JSON data at 400, the
 * generated JSONs excluded by name, and the extensionless .githooks/ scripts
 * and the awk and template files judged. The ceiling is absolute: no baseline,
 * no recorded length, no exemption for a file that used to be longer.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { censusLine, codeLines, jsonLines, runFiles, tempTree } from "./helpers.mjs";

test("#657: a file over its kind's ceiling is refused absolutely — there is no record it can hide behind", () => {
  const root = tempTree({ "big.mjs": codeLines(301), "at.mjs": codeLines(300) });
  try {
    const r = runFiles([root, "--files", "--fail"]);
    assert.equal(r.status, 1, `stdout: ${r.stdout}\nstderr: ${r.stderr}`);
    assert.match(r.stdout, /big\.mjs lines=301 ceiling=300/, "the offender is named in the pinned shape");
    assert.ok(!r.stdout.includes("at.mjs"), "a file exactly at the ceiling is within it");
    assert.equal(censusLine(r.stdout), "files=2 over=1 crossed=0", "the census line prints on every run");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("#657: a stale baseline in the tree changes nothing — the pass reads no record at all", () => {
  const root = tempTree({ "big.mjs": codeLines(301) });
  try {
    writeFileSync(join(root, ".filelength-baseline.json"), JSON.stringify({ total: 900, "big.mjs": 900 }) + "\n");
    const r = runFiles([root, "--files", "--fail"]);
    assert.equal(r.status, 1, `stdout: ${r.stdout}\nstderr: ${r.stderr}`);
    assert.match(r.stdout, /big\.mjs lines=301 ceiling=300/, "the file is refused on its own length, and a recorded 900 beside it is a number the ceiling never reads");
    assert.ok(!r.stdout.includes("recorded="), "the report carries no recorded bound for a ceiling that is absolute");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("#657: the ceilings are per kind — code at 300, JSON data at 400, and the generated JSONs are excluded by name", () => {
  const root = tempTree({
    "data.json": jsonLines(401),
    "data-ok.json": jsonLines(400),
    "package-lock.json": jsonLines(500),
    ".complexity-baseline.json": jsonLines(500),
    ".zanity-baseline.json": jsonLines(500),
  });
  try {
    const r = runFiles([root, "--files", "--fail"]);
    assert.equal(r.status, 1, `stdout: ${r.stdout}\nstderr: ${r.stderr}`);
    assert.match(r.stdout, /data\.json lines=401 ceiling=400/);
    assert.ok(!r.stdout.includes("data-ok.json"), "400 lines is within the data ceiling");
    assert.ok(!r.stdout.includes("package-lock.json"), "the generated lockfile is never judged — nobody edits it by hand");
    assert.ok(!r.stdout.includes(".complexity-baseline.json"), "the complexity baseline is never judged by this pass");
    assert.ok(!r.stdout.includes(".zanity-baseline.json"), "the zanity baseline is zanity's own output, never judged by this pass");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("#657: the judged set carries the extensionless scripts under .githooks/ and the awk and template files a suffix walk would miss", () => {
  const root = tempTree({
    ".githooks/pre-push": codeLines(301),
    "sieve.awk": codeLines(310),
    "Dockerfile.tpl": codeLines(305),
    "README": codeLines(400),
  });
  try {
    const r = runFiles([root, "--files", "--fail"]);
    assert.equal(r.status, 1, `stdout: ${r.stdout}\nstderr: ${r.stderr}`);
    assert.match(r.stdout, /\.githooks\/pre-push lines=301 ceiling=300/);
    assert.match(r.stdout, /sieve\.awk lines=310 ceiling=300/);
    assert.match(r.stdout, /Dockerfile\.tpl lines=305 ceiling=300/);
    assert.ok(!r.stdout.includes("README "), "an extensionless file outside .githooks/ is outside the judged set");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});