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
import { chmodSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fix, scratch, TOOL, ROOT } from "./lib/gate-harness.mjs";
import { buildFixed, verifyStripped } from "../src/nocomments/fix.mjs";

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

test("check: a missing named path is refused with exit 2, not a clean verdict", () => {
  const missing = join(tmpdir(), `nocomments-check-gone-${process.pid}.mjs`);
  rmSync(missing, { force: true });
  const r = spawnSync(process.execPath, [TOOL, "check", missing], { encoding: "utf8", cwd: ROOT });
  assert.equal(r.status, 2, `tool said:\n${r.stdout}${r.stderr}`);
  assert.match(r.stderr, /cannot read/);
  assert.equal(r.stdout, "", "a refused run reports no findings line");
  const json = spawnSync(process.execPath, [TOOL, "check", "--json", missing], { encoding: "utf8", cwd: ROOT });
  assert.equal(json.status, 2, `tool said:\n${json.stdout}${json.stderr}`);
  assert.equal(json.stdout, "", "a refused run emits no findings array that reads as a clean scan");
});

test("check: an unreadable (mode-000) named path is refused with exit 2, not a clean verdict", { skip: process.getuid?.() === 0 }, () => {
  const locked = join(tmpdir(), `nocomments-check-locked-${process.pid}.mjs`);
  writeFileSync(locked, "const a = 1;\n");
  chmodSync(locked, 0o000);
  try {
    const r = spawnSync(process.execPath, [TOOL, "check", locked], { encoding: "utf8", cwd: ROOT });
    assert.equal(r.status, 2, `tool said:\n${r.stdout}${r.stderr}`);
    assert.match(r.stderr, /cannot read/);
    assert.equal(r.stdout, "");
  } finally {
    chmodSync(locked, 0o600);
    rmSync(locked, { force: true });
  }
});

test("check: a path under a regular file is refused too, on a uid that ignores the mode bit", () => {
  const dir = join(tmpdir(), `nocomments-check-notdir-${process.pid}`);
  const blocker = join(dir, "regular.mjs");
  mkdirSync(dir, { recursive: true });
  writeFileSync(blocker, "x\n");
  try {
    const r = spawnSync(process.execPath, [TOOL, "check", join(blocker, "inner.mjs")], { encoding: "utf8", cwd: ROOT });
    assert.equal(r.status, 2, `tool said:\n${r.stdout}${r.stderr}`);
    assert.match(r.stderr, /cannot read/);
    assert.equal(r.stdout, "");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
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

const span = (text, needle) => ({ start: text.indexOf(needle), end: text.indexOf(needle) + needle.length });

test("fix: the splice rebuilds the text unit for unit, at every boundary", () => {
  assert.equal(buildFixed("const a = 1;\n", []), "const a = 1;\n", "no spans leaves the text exactly as it came in");
  const atStart = "// gone\nconst a = 1;\n";
  assert.equal(buildFixed(atStart, [span(atStart, "// gone\n")]), "const a = 1;\n", "a span at offset 0 leaves nothing behind");
  const atEof = "const a = 1; // gone";
  assert.equal(buildFixed(atEof, [span(atEof, "// gone")]), "const a = 1;", "a span at end-of-file leaves nothing behind");
  const mid = "let x = 1; /* c */ let y = 2;\n";
  assert.equal(buildFixed(mid, [span(mid, "/* c */")]), "let x = 1;  let y = 2;\n", "a mid-line cut keeps the code on both sides");
});

test("fix: the splice keeps units a String.fromCharCode spread would drop", () => {
  const wide = "const s = \"h\u00e9llo \u6f22\u5b57\"; // gone\n";
  assert.equal(buildFixed(wide, [span(wide, "// gone")]), "const s = \"h\u00e9llo \u6f22\u5b57\";\n", "multi-unit characters on both sides of the cut survive the rebuild");
  const astral = "const e = \"a\u{1F600}b\"; // gone\n";
  assert.equal(buildFixed(astral, [span(astral, "// gone")]), "const e = \"a\u{1F600}b\";\n", "an astral pair split across the seam is reassembled from its two halves");
  const lone = "x \"\ud800\"; // gone\n";
  const stripped = buildFixed(lone, [span(lone, "// gone")]);
  assert.equal(stripped, "x \"\ud800\";\n", "an unpaired surrogate survives the rebuild in place");
  assert.ok(!stripped.includes("\ufffd"), "no surrogate is traded for a replacement character on the way through");
  const many = Array.from({ length: 40000 }, (_, i) => `line ${i}; // gone`).join("\n");
  assert.ok(many.length > 700000, `the fixture is ${many.length} units, far past any argument-spread ceiling`);
  assert.equal(buildFixed(many, [span(many, "// gone")]), many.replace(" // gone", ""), "a text far larger than an argument spread still strips its span");
});

test("fix: overlapping, nested and unsorted spans still cut the same text", () => {
  const text = "a; /* one */ b; /* two */\n";
  const first = span(text, "/* one */");
  const second = span(text, "/* two */");
  assert.equal(buildFixed(text, [first, second]), "a;  b;\n", "two disjoint spans leave the code between them");
  assert.equal(buildFixed(text, [second, first]), "a;  b;\n", "the order the spans arrive in does not change the result");
  assert.equal(buildFixed(text, [{ start: first.start, end: second.end }]), "a;\n", "one span over both cuts everything between the outer edges");
  const nested = { start: first.start + 2, end: first.end - 3 };
  assert.equal(buildFixed(text, [nested, first]), "a;  b; /* two */\n", "a span nested inside another collapses into one cut, not two");
  assert.equal(buildFixed(text, [first, nested]), "a;  b; /* two */\n", "the same nesting cuts the same text whichever order the spans arrive in");
  const touching = { start: first.end - 1, end: first.end };
  assert.equal(buildFixed(text, [{ start: first.start, end: first.end - 1 }, touching]), "a;  b; /* two */\n", "two spans meeting at a shared offset cut it once");
});

