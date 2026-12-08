/**
 * #657: the file-length pass — code at 300 lines, JSON data at
 * 400, the generated JSONs excluded by name, the extensionless .githooks/
 * scripts and the awk/template files judged, and the shrink-only baseline:
 * a recorded file refuses only growth past its record, shrinking is free,
 * and a missing, unparsable or stale baseline is an exit 2 — never a pass.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { censusLine, codeLines, jsonLines, runFiles, tempTree } from "./helpers.mjs";

test("#657: a file over its kind's ceiling with no baseline entry is refused absolutely — the new-file ceiling bites from day one", () => {
  const root = tempTree({ "big.mjs": codeLines(301), "at.mjs": codeLines(300) });
  try {
    const r = runFiles([root, "--files", "--fail"]);
    assert.equal(r.status, 1, `stdout: ${r.stdout}\nstderr: ${r.stderr}`);
    assert.match(r.stdout, /big\.mjs lines=301 ceiling=300/, "the offender is named in the pinned shape");
    assert.ok(!r.stdout.includes("at.mjs"), "a file exactly at the ceiling is within it");
    assert.equal(censusLine(r.stdout), "files=3 over=1 baselined=0", "the census line prints on every run — the baseline itself is a judged JSON file");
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

test("#657: the shrink-only ratchet — a baselined file is refused only for growing past its recorded length, never for shrinking", () => {
  const root = tempTree({ "big.mjs": codeLines(380) }, { total: 380, "big.mjs": 380 });
  try {
    assert.equal(runFiles([root, "--files", "--fail"]).status, 0, "at the recorded length the file passes, though it is over the absolute ceiling");
    writeFileSync(join(root, "big.mjs"), codeLines(381));
    const grown = runFiles([root, "--files", "--fail"]);
    assert.equal(grown.status, 1, `stdout: ${grown.stdout}`);
    assert.match(grown.stdout, /big\.mjs lines=381 recorded=380/, "a baselined growth is named with the recorded bound, not the ceiling");
    writeFileSync(join(root, "big.mjs"), codeLines(310));
    const shrunk = runFiles([root, "--files", "--fail"]);
    assert.equal(shrunk.status, 0, "shrinking is free — the recorded bound governs a baselined file, so a carve cannot be undone by the gate");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("#657: a missing, unparsable or stale baseline is an exit 2 — the pass cannot do its job, and a stale entry is never ignored", () => {
  const root = mkdtempSync(join(tmpdir(), "ccnscan-filelength-"));
  try {
    writeFileSync(join(root, "app.mjs"), codeLines(10));
    const missing = runFiles([root, "--files"]);
    assert.equal(missing.status, 2);
    assert.match(missing.stderr, /the baseline is missing/);
    writeFileSync(join(root, ".filelength-baseline.json"), "{not json\n");
    const unparsable = runFiles([root, "--files"]);
    assert.equal(unparsable.status, 2);
    assert.match(unparsable.stderr, /the baseline is unparsable/);
    writeFileSync(join(root, ".filelength-baseline.json"), JSON.stringify({ total: 5, "ghost.mjs": 5 }) + "\n");
    const stale = runFiles([root, "--files"]);
    assert.equal(stale.status, 2, `stdout: ${stale.stdout}\nstderr: ${stale.stderr}`);
    assert.match(stale.stderr, /a stale entry for ghost\.mjs/, "an entry for a path no longer in the judged set is refused, never silently ignored");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
