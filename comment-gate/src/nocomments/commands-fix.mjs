/**
 * commands-fix.mjs — fix mode: strips verified spans per file, refusing to
 * guess when no target is named. A reviewed convenience, never the
 * enforcement; the write is gated by fix-verify.mjs's parser verdicts.
 */

import { strict as assert } from "node:assert";
import { writeFileSync } from "node:fs";
import { basename, join, relative, resolve } from "node:path";
import { resolveLang } from "./lang.mjs";
import { repoRoot } from "./git.mjs";
import { bannedSpans } from "./scan.mjs";
import { buildFixed, verifyStripped } from "./fix.mjs";
import { clip } from "./spans.mjs";
import { spanAllowlisted } from "./allowlist.mjs";
import { trackedInScope } from "./findings.mjs";
import { writeOut, EXIT_CLEAN, EXIT_FINDINGS, usage } from "./io.mjs";
import { worktreeContents } from "./commands-entries.mjs";

export async function cmdFix(args) {
  assert(Array.isArray(args) && args.every((a) => typeof a === "string"), `fix mode was handed argv ${JSON.stringify(args)}; pass the nocomments fix arguments as strings`);
  const opts = parseFixArgs(args);
  if (!opts) return usage();
  if (!fixTargetsGiven(opts)) {
    process.stderr.write("nocomments fix: name files or pass --all (refusing to guess)\n");
    return usage();
  }
  const root = repoRoot();
  assert(typeof root === "string" && root !== "", `fix mode ran with repository root ${JSON.stringify(root)}; run nocomments fix inside a git work tree`);
  const targets = fixTargets(opts, root);
  const contents = worktreeContents(root, targets);
  let failed = false;
  for (const p of targets) {
    if (await fixOne(root, p, contents.get(p), opts)) failed = true;
  }
  if (failed) return EXIT_FINDINGS;
  return fixExitNote(opts);
}

function fixTargetsGiven(opts) {
  assert(typeof opts === "object", `the target question was asked of ${JSON.stringify(opts)}; parseFixArgs answers the parsed options, or null for --help`);
  assert(typeof opts.all === "boolean" && Array.isArray(opts.files), `the parsed options carry all=${JSON.stringify(opts.all)} and files=${JSON.stringify(opts.files)}; parseFixArgs builds both`);
  return opts.all || opts.files.length > 0;
}

function fixTargets(opts, root) {
  assert(typeof root === "string" && root !== "", `the targets were resolved against root ${JSON.stringify(root)}; repoRoot answers the work tree's directory`);
  assert(Array.isArray(opts.files), `the targets were resolved from files=${JSON.stringify(opts.files)}; parseFixArgs collects the named files`);
  const targets = opts.all ? trackedInScope(root) : opts.files.map((f) => relative(root, resolve(f)));
  assert(targets.every((t) => typeof t === "string"), `the targets resolved to ${JSON.stringify(targets)}; a target is a repo-relative path`);
  return targets;
}

const REVIEW_NOTE = "nocomments fix: review the diff before staging — fix is a convenience, the gate is the enforcement\n";

function fixExitNote(opts) {
  assert(typeof opts.dryRun === "boolean", `the exit note was asked of dryRun=${JSON.stringify(opts.dryRun)}; parseFixArgs sets it from --dry-run`);
  const note = opts.dryRun ? "" : REVIEW_NOTE;
  assert((note === "") === opts.dryRun, `the run answering dryRun=${opts.dryRun} owed the note ${JSON.stringify(note)}; only the run that wrote files tells the operator to review the diff`);
  if (note !== "") process.stderr.write(note);
  return EXIT_CLEAN;
}

function parseFixArgs(args) {
  assert(Array.isArray(args) && args.every((a) => typeof a === "string"), `the arguments were parsed from ${JSON.stringify(args)}; pass the nocomments fix argv as strings`);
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
  assert(typeof opts.dryRun === "boolean" && typeof opts.all === "boolean" && Array.isArray(opts.files), `the parsed options are dryRun=${JSON.stringify(opts.dryRun)}, all=${JSON.stringify(opts.all)} and files=${JSON.stringify(opts.files)}; every field of the options is set`);
  return opts;
}

async function fixOne(root, p, content, opts) {
  assert(typeof root === "string" && typeof p === "string", `the file ${JSON.stringify(p)} was fixed against root ${JSON.stringify(root)}; both name the work tree and its repo-relative path`);
  const lang = resolveLang(p);
  if (!lang) return false;
  assert(content === null || typeof content === "string", `the file ${p} was read as ${typeof content}; worktreeContents answers content or null for unreadable`);
  if (content === null) {
    process.stderr.write(`nocomments fix: skip (unreadable): ${p}\n`);
    return false;
  }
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

function fixDryRun(content, p, spans) {
  assert(typeof content === "string" && typeof p === "string", `the dry run of ${p} reads content of ${typeof content}; content is the file's text as read`);
  assert(Array.isArray(spans) && spans.every((sp) => typeof sp.line === "number"), `the dry run was handed spans ${JSON.stringify(spans)}; a span carries the line it sits on`);
  for (const line of dryRunLines(content, p, spans)) writeOut(line);
  return false;
}

function dryRunLines(content, p, spans) {
  assert(spans.every((s) => typeof s.start === "number" && typeof s.end === "number"), `the dry run of ${p} clips the ranges ${JSON.stringify(spans.map((s) => [s.start, s.end]))} of a ${content.length}-character file; a span carries numeric character offsets into that text`);
  const lines = spans.map((s) => {
    try {
      buildFixed(content, [s]);
    } catch (err) {
      return `would skip ${p}:${s.line}: ${err.message}\n`;
    }
    return `would remove ${p}:${s.line}: ${clip(content.slice(s.start, s.end))}\n`;
  });
  assert(lines.length === spans.length, `the dry run of ${p} built ${lines.length} line(s) for ${spans.length} span(s); every live span reports once, as a removal or a refusal`);
  return lines;
}

async function fixWrite(root, job) {
  assert(typeof root === "string" && typeof job.path === "string", `the write of ${JSON.stringify(job.path)} lands under root ${JSON.stringify(root)}; both name the work tree and its repo-relative path`);
  assert(typeof job.content === "string" && typeof job.lang === "string" && Array.isArray(job.spans), `the write job for ${job.path} carries lang=${JSON.stringify(job.lang)}, content of ${typeof job.content} and spans=${JSON.stringify(job.spans)}`);
  let fixed;
  try {
    fixed = buildFixed(job.content, job.spans);
  } catch (err) {
    process.stderr.write(`nocomments fix: ${job.path}: ${err.message}\n`);
    return true;
  }
  assert(typeof fixed === "string", `the strip of ${job.path} answered ${typeof fixed}; buildFixed gives the file's text without the banned spans`);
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
  assert(typeof p === "string" && typeof fixed === "string", `the debug dump names ${JSON.stringify(p)} and carries ${typeof fixed}; the dump writes the stripped text of the file named`);
  const dir = process.env.NOCOMMENTS_DEBUG_FIXED;
  assert(dir === undefined || typeof dir === "string", `the debug dump directory came from the environment as ${JSON.stringify(dir)}; NOCOMMENTS_DEBUG_FIXED names a directory or stays unset`);
  if (!dir) return;
  try {
    writeFileSync(join(dir, `${basename(p) || "file"}.fixed`), fixed);
  } catch {
    process.stderr.write(`nocomments fix: debug dump failed for ${p}\n`);
  }
}
