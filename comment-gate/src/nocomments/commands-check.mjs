/**
 * commands-check.mjs — check mode: builds input entries per selection mode,
 * runs findings, and reports. The hook's output contract — exact
 * stdout/stderr strings and exit codes — is pinned by
 * comment-gate/test/commitgate.test.mjs and comment-gate/test/nocomments.test.mjs.
 */

import assert from "node:assert/strict";
import { resolveLang } from "./lang.mjs";
import { repoRoot } from "./git.mjs";
import { collectFindings, trackedInScope } from "./findings.mjs";
import { writeOut, EXIT_CLEAN, EXIT_FINDINGS, usage, nocommentsFail } from "./io.mjs";
import { baseEntries, fileEntries, stagedEntries } from "./commands-entries.mjs";

const CHECK_FLAGS = new Map([
  ["--staged", "staged"],
  ["--json", "json"],
  ["--all", "all"],
]);

export function cmdCheck(args) {
  assert(Array.isArray(args), `check was dispatched with ${JSON.stringify(args)}, not an argv list — the CLI hands main the argv after the mode word`);
  const opts = parseCheckArgs(args);
  if (!opts) return usage();
  if (opts.staged && opts.base) return nocommentsFail("--staged and --base are mutually exclusive");
  if (!checkModeSelected(opts)) return usage();
  const root = repoRoot();
  const built = buildCheckEntries(opts, root);
  if (built.error) return nocommentsFail(built.error);
  assert(Array.isArray(built.entries), `the selection answered ${typeof built.entries}, not a list of entries — reportFindings scans the list the mode selected`);
  return reportFindings(built.entries, opts.json);
}

function parseCheckArgs(args) {
  assert(Array.isArray(args), `the check flags were parsed from ${JSON.stringify(args)}, not an argv list — cmdCheck hands it the argv after "check"`);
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
  assert(typeof opts.staged === "boolean" && Array.isArray(opts.files), `the parsed selection carries staged ${JSON.stringify(opts.staged)} and ${typeof opts.files} files — buildCheckEntries reads the mode flags and the file list off it`);
  return opts;
}

function checkModeSelected(opts) {
  assert(typeof opts.staged === "boolean", `the mode decision read staged as ${JSON.stringify(opts.staged)} — parseCheckArgs answers a boolean per flag`);
  assert(Array.isArray(opts.files), `the mode decision counted ${typeof opts.files} files — parseCheckArgs collects the non-flag argv words into that list`);
  if (opts.staged || opts.base) return true;
  if (opts.all) return true;
  return opts.files.length > 0;
}

function buildCheckEntries(opts, root) {
  assert(typeof root === "string" && root !== "", `the selection was built under ${JSON.stringify(root)} — repoRoot answers the absolute tree every entry path resolves against`);
  assert(typeof opts.staged === "boolean" && Array.isArray(opts.files), `the selection was asked for with staged ${JSON.stringify(opts.staged)} and ${typeof opts.files} files — parseCheckArgs answers that shape`);
  if (opts.staged) return { entries: stagedEntries(root) };
  if (opts.base) return baseEntries(opts.base);
  return { entries: fileEntries(opts, root) };
}

function reportFindings(entries, jsonOut) {
  assert(Array.isArray(entries), `the report was asked over ${typeof entries}, not a list of entries — cmdCheck hands it the entries the selection mode built`);
  let findings;
  try {
    findings = collectFindings(entries);
  } catch (err) {
    return nocommentsFail(err.message);
  }
  assert(Array.isArray(findings), `the scan answered ${typeof findings}, not a list of findings — the report formats the list collectFindings kept`);
  if (jsonOut) {
    writeOut(`${JSON.stringify(findings, null, 2)}\n`);
  } else {
    for (const f of findings) writeOut(`${f.file}:${f.line}: ${f.text}\n`);
  }
  if (findings.length > 0) return findingsExit(findings);
  return EXIT_CLEAN;
}

function findingsExit(findings) {
  assert(Array.isArray(findings) && findings.length > 0, `the findings report answered ${Array.isArray(findings) ? findings.length : "no list"} — reportFindings calls it only where the scan kept at least one finding`);
  assert(findings.every((f) => typeof f.file === "string" && f.file !== ""), `a finding carries no file — the count line names files, and one without a name would count a file the scan never read`);
  const files = new Set(findings.map((f) => f.file));
  process.stderr.write(`nocomments: ${findings.length} comment(s) on checked lines across ${files.size} file(s)\n`);
  process.stderr.write("nocomments: move the text into the commit message, or GLOSSARY.md if it is vocabulary, and re-stage\n");
  return EXIT_FINDINGS;
}

export function cmdScope() {
  const root = repoRoot();
  assert(typeof root === "string" && root !== "", `the scope was listed under ${JSON.stringify(root)} — repoRoot answers the tree ls-files reads`);
  for (const p of trackedInScope(root)) {
    assert(typeof p === "string" && p !== "", `the scope listed ${JSON.stringify(p)} — trackedInScope filters the -z listing to non-empty in-scope paths`);
    writeOut(`${resolveLang(p)}\t${p}\n`);
  }
  return EXIT_CLEAN;
}
