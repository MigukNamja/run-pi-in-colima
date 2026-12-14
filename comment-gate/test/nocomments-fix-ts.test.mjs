/**
 * Seam: the comment gate's fix mode ts/tsx parser verdicts (issue #588) —
 * esbuild decides; a strip that eats syntax is refused and never written
 * (part of the comment-gate/src/nocomments.mjs spec family).
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { TOOL, PKG, fix } from "./lib/gate-harness.mjs";
import { bannedSpans } from "../src/nocomments/scan.mjs";
import { buildFixed, esbuildVerdict, verifyStripped } from "../src/nocomments/fix.mjs";
import { scratchBase } from "../../harness/lib/nonrepodir.mjs";

/** ----- fix: ts/tsx parser verdicts (issue #588) ----- */

function withFixSandbox(fn) {
  const dir = join(scratchBase(), `nocomments-fix-${process.pid}-${Math.random().toString(36).slice(2)}`);
  spawnSync("git", ["init", "-q", dir]);
  mkdirSync(join(dir, "comment-gate", "src", "nocomments"), { recursive: true });
  copyFileSync(TOOL, join(dir, "comment-gate", "src", "nocomments.mjs"));
  for (const f of readdirSync(PKG)) copyFileSync(join(PKG, f), join(dir, "comment-gate", "src", "nocomments", f));
  try {
    return fn(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test("fix: a .ts strip whose output passes the esbuild parse check is written", async () => {
  const code = 'export function greet(name: string): string {\n  return `hi ${name}`; // banned trailing\n}\n';
  const fixed = buildFixed(code, bannedSpans(code, "js"));
  assert.equal(fixed, 'export function greet(name: string): string {\n  return `hi ${name}`;\n}\n');
  assert.equal(await verifyStripped(code, fixed, "js", "probe.ts"), null, "the ts-loader parse verdict must be a clean pass");
  const r = fix("probe.ts", code);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.text, fixed, "the verified strip must reach the file");
});

test("fix: a .ts strip that eats a type annotation is refused by esbuild and not written", async () => {
  const code = 'export const m = "on" as/* strip target */const;\n';
  const fixed = buildFixed(code, bannedSpans(code, "js"));
  assert.equal(fixed, 'export const m = "on" asconst;\n', "the exact cut glues `as` and `const` into one identifier");
  const problem = await verifyStripped(code, fixed, "js", "probe.ts");
  assert.match(problem, /^esbuild rejected the stripped file: .+ — not writing$/);
  const r = fix("probe.ts", code);
  assert.equal(r.status, 1, r.stderr);
  assert.match(r.stderr, /esbuild rejected the stripped file: .* — not writing/);
  assert.equal(r.text, code, "the rejected strip must not reach the file");
});

test("fix: a .tsx strip is parsed by the tsx loader — the ts loader would refuse the JSX and the write", async () => {
  const code = '// banned banner\nexport const el = <main id="root">boot</main>;\n';
  const fixed = buildFixed(code, bannedSpans(code, "js"));
  assert.equal(fixed, 'export const el = <main id="root">boot</main>;\n');
  assert.equal(await verifyStripped(code, fixed, "js", "probe.tsx"), null, "the tsx-loader parse verdict must be a clean pass");
  const r = fix("probe.tsx", code);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.text, fixed, "the tsx-loader verdict must reach the file");
});

test("fix: a strip that leaves its target behind is refused by the re-scan, not written", async () => {
  const code = 'const a = 1; // stale\nconst b = 2; // stale\n';
  const problem = await verifyStripped(code, code, "js", "probe.mjs");
  assert.equal(problem, "re-scan still finds 2 banned comment(s) — not writing");
});

test("fix: a gate language with no parser verdict passes on a clean re-scan alone", async () => {
  const problem = await verifyStripped("k: v\n", "k: v\n", "yaml", "probe.yml");
  assert.equal(problem, null);
});

test("fix: the esbuild-unavailable verdict notes stderr and hands back a null (the caller's write signal)", () => {
  let notes = "";
  let origWrite;
  try {
    origWrite = process.stderr.write;
    const record = (chunk) => {
      notes += chunk.toString();
      return true;
    };
    process.stderr.write = record;
    const verdict = esbuildVerdict(new Error("Cannot find package 'esbuild' imported from /x/comment-gate/src/nocomments/fix.mjs"), "probe.ts");
    assert.equal(verdict, null);
  } finally {
    process.stderr.write = origWrite;
  }
  assert.equal(notes, "nocomments: note: esbuild unavailable — probe.ts verified by re-scan only\n");
});

test("fix: esbuild unavailable end to end — the note fires on stderr and the verified-by-rescan strip is still written", () => {
  withFixSandbox((dir) => {
    const code = 'export const v: number = 1; // banned trailing\n';
    writeFileSync(join(dir, "probe.ts"), code);
    const r = spawnSync(process.execPath, [join(dir, "comment-gate", "src", "nocomments.mjs"), "fix", "probe.ts"], { cwd: dir, encoding: "utf8" });
    assert.equal(r.status, 0, `tool said:\n${r.stdout}${r.stderr}`);
    assert.match(r.stderr, /note: esbuild unavailable — probe\.ts verified by re-scan only/);
    assert.equal(readFileSync(join(dir, "probe.ts"), "utf8"), 'export const v: number = 1;\n', "the re-scan-only verdict must still write");
  });
});
