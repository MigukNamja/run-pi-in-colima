/**
 * Seam: the comment gate's fix mode — the strip, its output contracts per
 * language, and the fail-safes pinning the #275 lessons: no phantom lines,
 * no string-content rewrites, @ts- directives refused (part of the
 * comment-gate/src/nocomments.mjs spec family; ts/tsx parser verdicts live
 * in nocomments-fix-ts.test.mjs).
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fix, scratch, TOOL, ROOT } from "./lib/gate-harness.mjs";
import { verifyStripped } from "../src/nocomments/fix.mjs";

/** ----- fix ----- */
test("fix: strips banned comments, keeps JSDoc/shebang, passes node --check", () => {
  const code = [
    "#!/usr/bin/env node",
    "/** kept doc */",
    "// banned line",
    "const a = 1; // banned trailing",
    "/* banned",
    "   multi */",
    "export const b = 2;",
    "",
  ].join("\n");
  const r = fix("probe.mjs", code);
  assert.equal(r.status, 0, r.stderr);
  const expected = [
    "#!/usr/bin/env node",
    "/** kept doc */",
    "const a = 1;",
    "export const b = 2;",
    "",
  ].join("\n");
  assert.equal(r.text, expected, "no phantom blanks, no trailing space (#275 lesson 1)");
  const chk = spawnSync(process.execPath, ["--check", scratch("probe.mjs", r.text)]);
  assert.equal(chk.status, 0);
});

test("fix: bash output passes bash -n; heredoc data untouched", () => {
  const code = '#!/bin/sh\n# banner\ncat <<EOF\n# data\nEOF\necho x # trailing\n';
  const r = fix("probe.sh", code);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.text, '#!/bin/sh\ncat <<EOF\n# data\nEOF\necho x\n');
  const bn = spawnSync("bash", ["-n", scratch("probe.sh", r.text)]);
  assert.equal(bn.status, 0);
});

test("fix: python output is AST-identical to the original", () => {
  const code = '#!/usr/bin/env python3\n# banner\nx = 1  # trailing\nS = "# not"\n';
  const r = fix("probe.py", code);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.text, '#!/usr/bin/env python3\nx = 1\nS = "# not"\n');
});

test("fix: a python strip that would change the AST is refused by the verdict gate", async () => {
  const problem = await verifyStripped("x = 1\n", "y = 1\n", "py", "probe.py");
  assert.equal(problem, "python AST check failed (divergent) — not writing");
});

test("fix: a file the scanner cannot tokenize is reported and the file is untouched", () => {
  const code = "x = (1,\n";
  const r = fix("probe.py", code);
  assert.equal(r.status, 1, r.stderr);
  assert.match(r.stderr, /python3 tokenize failed/);
  assert.equal(r.text, code, "file must be untouched");
});

test("fix: unreadable file is skipped with a note and the run stays clean", () => {
  const missing = join(tmpdir(), `nocomments-gone-${process.pid}.mjs`);
  rmSync(missing, { force: true });
  const r = spawnSync(process.execPath, [TOOL, "fix", missing], { encoding: "utf8", cwd: ROOT });
  assert.equal(r.status, 0, `tool said:\n${r.stdout}${r.stderr}`);
  assert.match(r.stderr, /skip \(unreadable\)/);
});

test("fix: refuses @ts- directives (semantic change, #275 lesson 2)", () => {
  const code = "// @ts-expect-error - suppressed diagnostic\nconst x = bad();\n";
  const r = fix("probe.ts", code);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /refusing to strip a @ts- directive/);
  assert.equal(r.text, code, "file must be untouched");
});

test("fix: --dry-run changes nothing", () => {
  const code = "// a\nconst x = 1;\n";
  const r = fix("probe.mjs", code, ["--dry-run"]);
  assert.equal(r.status, 0);
  assert.match(r.stdout, /would remove/);
  assert.equal(r.text, code);
});

test("fix: --dry-run reports a would-skip span instead of throwing the build away", () => {
  const code = "// @ts-expect-error - suppressed diagnostic\nconst x = bad();\n";
  const r = fix("probe.ts", code, ["--dry-run"]);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /would skip .*probe\.ts:1: refusing to strip a @ts- directive/);
  assert.equal(r.text, code, "dry-run never writes");
});

test("fix: the run that writes owes the review note, a dry run owes none", () => {
  const code = "// a\nconst x = 1;\n";
  const dry = fix("probe.mjs", code, ["--dry-run"]);
  assert.equal(dry.status, 0, `the dry run of the file holding ${JSON.stringify(code)} exited ${dry.status}; its stderr was ${JSON.stringify(dry.stderr)}`);
  assert.doesNotMatch(dry.stderr, /review the diff/, `the dry run wrote ${JSON.stringify(dry.stderr)}; only a run that wrote files tells the operator to review the diff`);
  const real = fix("probe.mjs", code);
  assert.equal(real.status, 0, `the fix of the file holding ${JSON.stringify(code)} exited ${real.status}; its stderr was ${JSON.stringify(real.stderr)}`);
  assert.match(real.stderr, /review the diff before staging/, `the run that stripped ${JSON.stringify(code)} down to ${JSON.stringify(real.text)} owed the review note; its stderr was ${JSON.stringify(real.stderr)}`);
});

test("fix: a failed debug dump is a stderr note, never a failed strip", () => {
  const blocker = scratch("debug-blocker", "x");
  writeFileSync(blocker, "not a directory\n");
  const file = scratch("probe.mjs", "// banned\nconst x = 1;\n");
  const r = spawnSync(process.execPath, [TOOL, "fix", file], {
    encoding: "utf8",
    cwd: ROOT,
    env: { ...process.env, NOCOMMENTS_DEBUG_FIXED: blocker },
  });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stderr, /debug dump failed for .*probe\.mjs/);
  assert.equal(readFileSync(file, "utf8"), "const x = 1;\n", "the strip still landed");
});

test("fix: mid-line block comment with code on both sides splices correctly", () => {
  const code = "const a = f(1 /* why */ + 2);\n";
  const r = fix("probe.mjs", code);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.text, "const a = f(1  + 2);\n");
  assert.equal(spawnSync(process.execPath, ["--check", scratch("probe.mjs", r.text)]).status, 0);
});
