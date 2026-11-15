/**
 * commands-fix.mjs — fix mode: strips verified spans per file, refusing to
 * guess when no target is named. A reviewed convenience, never the
 * enforcement; the write is gated by fix-verify.mjs's parser verdicts.
 */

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
  const opts = parseFixArgs(args);
  if (!opts) return usage();
  if (!fixTargetsGiven(opts)) {
    process.stderr.write("nocomments fix: name files or pass --all (refusing to guess)\n");
    return usage();
  }
  const root = repoRoot();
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

async function fixOne(root, p, content, opts) {
  const lang = resolveLang(p);
  if (!lang) return false;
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
