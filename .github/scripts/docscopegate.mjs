#!/usr/bin/env node
import { readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const DATA = join(HERE, "doc-scope.json");
const EXEMPT = "harness/fixtures/compatroundtrip/";
const ADR_DIR = ["docs", "adr", ""].join("/");

export function git(args, cwd) {
  const r = spawnSync("git", args, { cwd, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  return { status: r.status, out: r.stdout ?? "", err: r.stderr ?? "" };
}

export function trackedMarkdown(cwd) {
  const r = git(["ls-files", "-z", "--", "*.md"], cwd);
  if (r.status !== 0) throw new Error(`git ls-files failed: ${r.err.trim()}`);
  return r.out.split("\0").filter(Boolean);
}

export function citationCount(cwd) {
  const r = git(["grep", "-o", "-I", "-E", "ADR-[0-9]{4}", "--", ".", `:!${EXEMPT}`], cwd);
  if (r.status === 1) return 0;
  if (r.status !== 0) throw new Error(`git grep failed: ${r.err.trim()}`);
  return r.out.split("\n").filter(Boolean).length;
}

export function judge(scope, tracked, count) {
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
  const cwd = process.cwd();
  let findings;
  try {
    const scope = JSON.parse(readFileSync(DATA, "utf8"));
    findings = judge(scope, trackedMarkdown(cwd), citationCount(cwd));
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
