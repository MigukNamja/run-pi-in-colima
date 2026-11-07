/**
 * commands.mjs — the three mode implementations. check builds input entries
 * per selection mode (--staged reads the index, --base diffs against a merge
 * base, whole-file reads the worktree), runs findings, and reports; fix
 * strips verified spans per file; scope prints the language map. The hook's
 * output contract — exact stdout/stderr strings and exit codes — is pinned
 * by comment-gate/test/commitgate.test.mjs and comment-gate/test/nocomments.test.mjs.
 */

import { readFileSync, writeFileSync } from "node:fs";
import { basename, join, relative, resolve } from "node:path";
import { resolveLang, looksBinary } from "./lang.mjs";
import { git, repoRoot, nameStatusPaths, addedRangesFromDiff, stagedContent } from "./git.mjs";
import { collectFindings, trackedInScope } from "./findings.mjs";
import { bannedSpans } from "./scan.mjs";
import { buildFixed, verifyStripped } from "./fix.mjs";
import { clip } from "./spans.mjs";
import { spanAllowlisted } from "./allowlist.mjs";
import { EXIT_CLEAN, EXIT_FINDINGS, writeOut, usage, fail } from "./io.mjs";

const CHECK_FLAGS = new Map([
  ["--staged", "staged"],
  ["--json", "json"],
  ["--all", "all"],
]);

export function cmdCheck(args) {
  const opts = parseCheckArgs(args);
  if (!opts) return usage();
  if (opts.staged && opts.base) return fail("--staged and --base are mutually exclusive");
  if (!checkModeSelected(opts)) return usage();
  const root = repoRoot();
  const built = buildCheckEntries(opts, root);
  if (built.error) return fail(built.error);
  return reportFindings(built.entries, opts.json);
}

function parseCheckArgs(args) {
  const opts = { staged: false, base: null, json: false, all: false, files: [] };
  for (let k = 0; k < args.length; k++) {
    const a = args[k];
    if (a === "--base") {
      opts.base = args[++k];
      continue;
    }
    if (a === "-h" || a === "--help") return null;
    if (CHECK_FLAGS.has(a)) {
      opts[CHECK_FLAGS.get(a)] = true;
      continue;
    }
    opts.files.push(a);
  }
  return opts;
}

function checkModeSelected(opts) {
  if (opts.staged || opts.base) return true;
  if (opts.all) return true;
  return opts.files.length > 0;
}

function buildCheckEntries(opts, root) {
  if (opts.staged) return { entries: stagedEntries(root) };
  if (opts.base) return baseEntries(opts.base, root);
  return { entries: fileEntries(opts, root) };
}

function stagedEntries(root) {
  const statuses = nameStatusPaths(["diff", "--cached", "--name-status", "-z"]);
  const ranges = addedRangesFromDiff(["diff", "--cached", "-U0"]);
  const entries = [];
  for (const { dst } of statuses) {
    const entry = stagedEntry(root, dst, ranges);
    if (entry) entries.push(entry);
  }
  return entries;
}

function stagedEntry(root, dst, ranges) {
  if (!resolveLang(dst)) return null;
  const content = stagedContent(root, dst);
  if (looksBinary(Buffer.from(content, "utf8"))) return null;
  return { path: dst, content, ranges: ranges.get(dst) || [] };
}

function baseEntries(base, root) {
  const mb = git(["merge-base", base, "HEAD"]);
  if (mb.status !== 0) return { error: `cannot resolve merge-base with ${base}: ${mb.stderr.trim()}` };
  const mergeBase = mb.stdout.toString().trim();
  const statuses = nameStatusPaths(["diff", "--name-status", "-z", mergeBase, "HEAD"]);
  const ranges = addedRangesFromDiff(["diff", "-U0", mergeBase, "HEAD"]);
  const entries = [];
  for (const { dst } of statuses) {
    const entry = worktreeEntry(root, dst, ranges.get(dst) || []);
    if (entry) entries.push(entry);
  }
  return { entries };
}

function worktreeEntry(root, p, ranges) {
  if (!resolveLang(p)) return null;
  let content;
  try {
    content = readFileSync(join(root, p), "utf8");
  } catch {
    return null;
  }
  if (looksBinary(Buffer.from(content, "utf8"))) return null;
  return { path: p, content, ranges };
}

function fileEntries(opts, root) {
  const paths = opts.all ? trackedInScope(root) : opts.files.map((f) => relative(root, resolve(f)));
  const entries = [];
  for (const p of paths) {
    const entry = worktreeEntry(root, p, null);
    if (entry) entries.push(entry);
  }
  return entries;
}

function reportFindings(entries, jsonOut) {
  let findings;
  try {
    findings = collectFindings(entries);
  } catch (err) {
    return fail(err.message);
  }
  if (jsonOut) {
    writeOut(`${JSON.stringify(findings, null, 2)}\n`);
  } else {
    for (const f of findings) writeOut(`${f.file}:${f.line}: ${f.text}\n`);
  }
  if (findings.length > 0) return findingsExit(findings);
  return EXIT_CLEAN;
}

function findingsExit(findings) {
  process.stderr.write(`nocomments: ${findings.length} comment(s) on checked lines across ${new Set(findings.map((f) => f.file)).size} file(s)\n`);
  process.stderr.write("nocomments: move the text into the commit message, GLOSSARY.md, or docs/adr/ and re-stage\n");
  return EXIT_FINDINGS;
}

export async function cmdFix(args) {
  const opts = parseFixArgs(args);
  if (!opts) return usage();
  if (!fixTargetsGiven(opts)) {
    process.stderr.write("nocomments fix: name files or pass --all (refusing to guess)\n");
    return usage();
  }
  const root = repoRoot();
  let failed = false;
  for (const p of fixTargets(opts, root)) {
    if (await fixOne(root, p, opts)) failed = true;
  }
  if (failed) return EXIT_FINDINGS;
  return fixExitNote(opts);
}

function fixTargetsGiven(opts) {
  return opts.all || opts.files.length > 0;
}

function fixTargets(opts, root) {
  return opts.all ? trackedInScope(root) : opts.files.map((f) => relative(root, resolve(f)));
}

function fixExitNote(opts) {
  if (opts.dryRun) return EXIT_CLEAN;
  process.stderr.write("nocomments fix: review the diff before staging — fix is a convenience, the gate is the enforcement\n");
  return EXIT_CLEAN;
}

function parseFixArgs(args) {
  const opts = { dryRun: false, all: false, files: [] };
  for (const a of args) {
    if (a === "--dry-run") {
      opts.dryRun = true;
      continue;
    }
    if (a === "--all") {
      opts.all = true;
      continue;
    }
    if (a === "-h" || a === "--help") return null;
    opts.files.push(a);
  }
  return opts;
}

async function fixOne(root, p, opts) {
  const lang = resolveLang(p);
  if (!lang) return false;
  const content = fixRead(root, p);
  if (content === null) return false;
  let spans;
  try {
    spans = bannedSpans(content, lang);
  } catch (err) {
    process.stderr.write(`nocomments fix: ${p}: ${err.message}\n`);
    return true;
  }
  const live = spans.filter((sp) => !spanAllowlisted(p, content, sp));
  if (live.length === 0) return false;
  if (opts.dryRun) return fixDryRun(content, p, live);
  return fixWrite(root, { path: p, content, lang, spans: live });
}

function fixRead(root, p) {
  try {
    return readFileSync(join(root, p), "utf8");
  } catch {
    process.stderr.write(`nocomments fix: skip (unreadable): ${p}\n`);
    return null;
  }
}

function fixDryRun(content, p, spans) {
  for (const s of spans) {
    try {
      buildFixed(content, [s]);
    } catch (err) {
      writeOut(`would skip ${p}:${s.line}: ${err.message}\n`);
      continue;
    }
    writeOut(`would remove ${p}:${s.line}: ${clip(content.slice(s.start, s.end))}\n`);
  }
  return false;
}

async function fixWrite(root, job) {
  let fixed;
  try {
    fixed = buildFixed(job.content, job.spans);
  } catch (err) {
    process.stderr.write(`nocomments fix: ${job.path}: ${err.message}\n`);
    return true;
  }
  writeDebugFixed(job.path, fixed);
  const problem = await verifyStripped(job.content, fixed, job.lang, job.path);
  if (problem) {
    process.stderr.write(`nocomments fix: ${job.path}: ${problem}\n`);
    return true;
  }
  writeFileSync(join(root, job.path), fixed);
  const removedLines = job.content.split("\n").length - fixed.split("\n").length;
  writeOut(`stripped ${job.spans.length} comment(s) from ${job.path}${removedLines > 0 ? ` (${removedLines} line(s) shorter)` : ""}\n`);
  return false;
}

function writeDebugFixed(p, fixed) {
  const dir = process.env.NOCOMMENTS_DEBUG_FIXED;
  if (!dir) return;
  try {
    writeFileSync(join(dir, `${basename(p) || "file"}.fixed`), fixed);
  } catch {
    process.stderr.write(`nocomments fix: debug dump failed for ${p}\n`);
  }
}

export function cmdScope() {
  const root = repoRoot();
  for (const p of trackedInScope(root)) {
    writeOut(`${resolveLang(p)}\t${p}\n`);
  }
  return EXIT_CLEAN;
}
