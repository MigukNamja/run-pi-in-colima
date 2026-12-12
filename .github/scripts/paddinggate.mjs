#!/usr/bin/env node
/**
 * Seam: .github/scripts/paddinggate.mjs — the padding floor on the lines a
 * change adds to source (#2006, gates.md row "padding").
 *
 * zanity's production rule assertion-density counts the subjects of
 * `assert(expr)` and `console.assert(expr)` that can catch a bug, and a
 * tautology in those forms does count: measured on 0.7.33, a function carrying
 * assert(true) and assert(1 === 1) satisfies the rule while two genuine guards
 * do not. So a count can be bought with lines that check nothing, and this gate
 * refuses those lines before they are written.
 *
 * Scope: the added lines of `git diff -U0 --no-color -M <merge-base>..<head>`
 * over `*.mjs`, `*.cjs`, `*.mts`, `*.ts` and `*.js` — never a `*.test.mjs`, a
 * path under a `test/`, `fixtures/` or `.sandcastle/` directory, or a deleted
 * file. A pattern is matched
 * against a whole assertion call, read across the lines it spans, on the file
 * with its strings, template bodies, regular expressions and comments masked,
 * so splitting one call across lines earns nothing, a fixture's text is not
 * padding and a detector's own pattern table cannot accuse itself. A line the
 * diff does not add is out of scope: no baseline file, no grandfather list.
 *
 * Rules live in the closed table .github/scripts/padding-patterns.json — one
 * rule, pattern and `why` per entry, and the `why` is what the refusal prints.
 *
 * Interface (verify-local's step `padding` is the only caller):
 *   node .github/scripts/paddinggate.mjs --base <ref> [--head <ref>]
 *   exit 0 — clean, with the judged count;
 *   1 — a padded assertion, named by file, line, rule and the table's why;
 *   2 — the scan could not run (usage, git error, an invalid table, a file
 *   its lexer cannot mask) — never a pass.
 */

import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, isAbsolute, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseHunks } from "./assertionslib/scan.mjs";
import { maskJs } from "./assertionslib/mask.mjs";
import { UnparsableError } from "./assertionslib/lexcore.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, "..", "..");
export const TABLE_PATH = ".github/scripts/padding-patterns.json";
const SOURCE = /\.(?:mjs|cjs|mts|ts|js)$/;
const NOT_JUDGED = /(?:^|\/)(?:test|fixtures|\.sandcastle)\/|\.test\.mjs$/;
const FIELDS = ["rule", "pattern", "why"];

export function loadPatterns(name) {
  if (isAbsolute(name) || name.includes("..")) {
    throw new Error(`${name} must name a path inside the repository — the table is read from the tree and nowhere else`);
  }
  let parsed;
  try {
    parsed = JSON.parse(readFileSync(resolve(ROOT, name), "utf8"));
  } catch (e) {
    throw new Error(`${name} cannot be read as JSON: ${e.message}`);
  }
  if (!parsed || !Array.isArray(parsed.patterns) || parsed.patterns.length === 0) {
    throw new Error(`${name} must carry a non-empty patterns array`);
  }
  return parsed.patterns.map((entry) => {
    const missing = FIELDS.find((field) => typeof entry?.[field] !== "string" || !entry[field]);
    if (missing) throw new Error(`${name}: every pattern needs a string ${missing} — a rule is named and explained, never silent`);
    try {
      return { ...entry, re: new RegExp(entry.pattern) };
    } catch (e) {
      throw new Error(`${name}: the ${entry.rule} pattern is not a valid regular expression: ${e.message}`);
    }
  });
}

function gitOrDie(args) {
  const r = spawnSync("git", args, { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")} failed: ${r.stderr.trim()}`);
  return r.stdout;
}

function addedLines(hunks) {
  const lines = new Set();
  for (const { c, d } of hunks) for (let k = 0; k < d; k++) lines.add(c + k);
  return lines;
}

const MAX_CALL_LINES = 12;
const ASSERT_CALL = /\b(?:console\.)?assert(?:\.\w+)?\(/g;

function openParen(line) {
  ASSERT_CALL.lastIndex = 0;
  let at = -1;
  let m;
  while ((m = ASSERT_CALL.exec(line))) at = m.index + m[0].length - 1;
  return at;
}

function callEnd(masked, i) {
  const at = openParen(masked[i]);
  if (at < 0) return i;
  let depth = 0;
  for (let k = i; k < masked.length && k - i < MAX_CALL_LINES; k++) {
    const line = masked[k];
    for (let c = k === i ? at : 0; c < line.length; c++) {
      if (line[c] === "(") depth += 1;
      else if (line[c] === ")") depth -= 1;
    }
    if (depth <= 0) return k;
  }
  return Math.min(i + MAX_CALL_LINES - 1, masked.length - 1);
}

export function paddedLines(text, patterns) {
  const source = text.split("\n");
  const masked = maskJs(text).split("\n");
  const found = [];
  for (let i = 0; i < masked.length; i++) {
    const end = callEnd(masked, i);
    const call = masked.slice(i, end + 1).join(" ");
    const hit = patterns.find((p) => p.re.test(call));
    if (!hit) continue;
    found.push({ line: i + 1, rule: hit.rule, why: hit.why, text: source.slice(i, end + 1).join(" ").trim() });
  }
  return found;
}

function judgedFiles(base, head) {
  gitOrDie(["rev-parse", "--verify", `${base}^{commit}`]);
  const headSha = gitOrDie(["rev-parse", "--verify", `${head}^{commit}`]).trim();
  const fork = gitOrDie(["merge-base", base, headSha]).trim();
  if (!fork) throw new Error(`${base} and ${head} share no commit — the change's own lines cannot be told from the tree's`);
  const diff = gitOrDie(["diff", "-U0", "--no-color", "-M", `${fork}..${headSha}`]);
  const files = [...parseHunks(diff).values()].filter(
    (f) => SOURCE.test(f.path) && !NOT_JUDGED.test(f.path) && !f.deleted && f.hunks.length > 0,
  );
  return { headSha, files };
}

function scanFile(file, headSha, patterns) {
  let padded;
  try {
    padded = paddedLines(gitOrDie(["show", `${headSha}:${file.path}`]), patterns);
  } catch (e) {
    if (!(e instanceof UnparsableError)) throw e;
    throw new Error(`${file.path} cannot be masked — ${e.message}`);
  }
  const added = addedLines(file.hunks);
  return padded.filter((p) => added.has(p.line)).map((p) => ({ file: file.path, ...p }));
}

function report({ judged, findings }, out) {
  for (const f of findings) {
    out.write(`padding: REFUSED ${f.file}:${f.line} — ${f.rule}\n`);
    out.write(`  ${f.text}\n`);
    out.write(`  ${f.why}\n`);
  }
  if (findings.length > 0) {
    out.write(`padding: ${findings.length} padded assertion(s) across ${judged} changed source file(s)\n`);
    return 1;
  }
  out.write(`padding: ${judged} changed source file(s) judged, no padded assertion\n`);
  return 0;
}

function judgeRange({ base, head = "HEAD", table = TABLE_PATH, out = process.stdout }) {
  const patterns = loadPatterns(table);
  const { headSha, files } = judgedFiles(base, head);
  const findings = [];
  for (const file of files) findings.push(...scanFile(file, headSha, patterns));
  return report({ judged: files.length, findings }, out);
}

function usage() {
  process.stderr.write("usage: node .github/scripts/paddinggate.mjs --base <ref> [--head <ref>]\n");
}

const isMain = process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1]);
if (isMain) {
  const args = process.argv.slice(2);
  let base = null;
  let head = "HEAD";
  for (let k = 0; k < args.length; k++) {
    if (args[k] === "--base" && args[k + 1]) { base = args[++k]; continue; }
    if (args[k] === "--head" && args[k + 1]) { head = args[++k]; continue; }
    usage();
    process.exit(2);
  }
  if (!base) {
    usage();
    process.exit(2);
  }
  try {
    process.exit(judgeRange({ base, head }));
  } catch (e) {
    process.stderr.write(`padding: the scan could not run — ${e.message}\n`);
    process.exit(2);
  }
}