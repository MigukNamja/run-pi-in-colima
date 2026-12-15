#!/usr/bin/env node
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const DATA = join(HERE, "doc-scope.json");
const EXEMPT = "harness/fixtures/compatroundtrip/";
const ADR_DIR = ["docs", "adr", ""].join("/");

export function scopeGit(args, cwd) {
  assert(Array.isArray(args) && args.every((a) => typeof a === "string" && a.length > 0), `git runs ${JSON.stringify(args)}, and an argument that is not a non-empty string is coerced by spawnSync into something other than the ref or pathspec the caller meant`);
  assert(typeof cwd === "string" && cwd.length > 0, `git runs in ${JSON.stringify(cwd)}, and an empty cwd sends it to a tree other than the one this gate judges`);
  const r = spawnSync("git", args, { cwd, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  return { status: r.status, out: r.stdout ?? "", err: r.stderr ?? "" };
}

export function trackedMarkdown(cwd) {
  assert(typeof cwd === "string" && cwd.length > 0, `trackedMarkdown asks git what the tree at ${JSON.stringify(cwd)} tracks, and an empty cwd answers for a different tree than the inventory describes`);
  const r = scopeGit(["ls-files", "-z", "--", "*.md"], cwd);
  if (r.status !== 0) throw new Error(`git ls-files failed: ${r.err.trim()}`);
  const files = r.out.split("\0").filter(Boolean);
  assert(files.every((p) => typeof p === "string" && p.endsWith(".md")), `trackedMarkdown listed ${JSON.stringify(files.find((p) => !p.endsWith(".md")))}, and judgeScope() reads every entry as a document in the inventory, so anything else is reported as a document that does not exist`);
  return files;
}

export function citationCount(cwd) {
  assert(typeof cwd === "string" && cwd.length > 0, `citationCount greps the tree at ${JSON.stringify(cwd)}, and an empty cwd counts another tree's citations against this ceiling`);
  const r = scopeGit(["grep", "-o", "-I", "-E", "ADR-[0-9]{4}", "--", ".", `:!${EXEMPT}`], cwd);
  if (r.status === 1) return 0;
  if (r.status !== 0) throw new Error(`git grep failed: ${r.err.trim()}`);
  const lines = r.out.split("\n").filter(Boolean);
  assert(lines.every((l) => !l.startsWith(EXEMPT)), `citationCount counted a line from ${EXEMPT}, which its pathspec excludes, so one that got through would push the count over a number the gate never meant to read`);
  return lines.length;
}

export function judgeScope(scope, tracked, count) {
  assert(Array.isArray(scope.paths) && scope.paths.every((p) => typeof p === "string") && Array.isArray(tracked), `judgeScope diffs ${JSON.stringify(scope.paths)} against ${typeof tracked}, and a listing that is not an array of paths reports documents that do not exist`);
  assert(Number.isInteger(scope.adrCitations), `judgeScope compares the ${count} citations it read against the ceiling ${JSON.stringify(scope.adrCitations)}, and a ceiling that is not a number reads every run as over it`);
  const listed = new Set(scope.paths);
  const present = new Set(tracked);
  const unlisted = tracked.filter((p) => !listed.has(p));
  const adr = unlisted.filter((p) => p.startsWith(ADR_DIR));
  const rest = unlisted.filter((p) => !p.startsWith(ADR_DIR));
  const missing = scope.paths.filter((p) => !present.has(p));
  const findings = [];
  if (adr.length) findings.push(`docscope: a decision record appeared in ${ADR_DIR} without being listed: ${adr.join(" ")}`);
  if (rest.length) findings.push(`docscope: tracked .md not in doc-scope.json paths (a new document is a deliberate edit to the inventory): ${rest.join(" ")}`);
  if (missing.length) findings.push(`docscope: doc-scope.json lists a .md that is no longer tracked: ${missing.join(" ")}`);
  if (count > scope.adrCitations) findings.push(`docscope: ${count} ADR-NNNN citations exceed the ceiling ${scope.adrCitations} in doc-scope.json — the count only shrinks`);
  return findings;
}

function main() {
  let findings;
  try {
    const cwd = process.cwd();
    const scope = JSON.parse(readFileSync(DATA, "utf8"));
    assert(typeof scope === "object" && scope !== null && Array.isArray(scope.paths) && Number.isInteger(scope.adrCitations), `main read ${DATA} into ${JSON.stringify(scope)}, and judgeScope reads paths and adrCitations out of it; a scope without both would report the whole inventory as wrong`);
    assert(scope.paths.every((p) => typeof p === "string" && p.length > 0 && !p.startsWith("/")), `main read ${JSON.stringify(scope.paths.find((p) => typeof p !== "string" || p.length === 0 || p.startsWith("/")))} from ${DATA}, and judgeScope diffs those paths against git's repo-relative output, so an absolute or blank one names a document that does not exist`);
    findings = judgeScope(scope, trackedMarkdown(cwd), citationCount(cwd));
  } catch (e) {
    process.stderr.write(`docscope: undecided — ${e.message}\n`);
    process.exit(1);
  }
  if (findings.length) {
    process.stderr.write(findings.join("\n") + "\n");
    process.exit(1);
  }
  process.stdout.write("docscope: inventory and citation ceiling hold\n");
}

if (process.argv[1] === fileURLToPath(import.meta.url)) main();
