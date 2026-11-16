/**
 * commands-check.mjs — check mode: builds input entries per selection mode,
 * runs findings, and reports. The hook's output contract — exact
 * stdout/stderr strings and exit codes — is pinned by
 * comment-gate/test/commitgate.test.mjs and comment-gate/test/nocomments.test.mjs.
 */

import { resolveLang } from "./lang.mjs";
import { repoRoot } from "./git.mjs";
import { collectFindings, trackedInScope } from "./findings.mjs";
import { writeOut, EXIT_CLEAN, EXIT_FINDINGS, usage, fail } from "./io.mjs";
import { baseEntries, fileEntries, stagedEntries } from "./commands-entries.mjs";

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
  process.stderr.write("nocomments: move the text into the commit message, or GLOSSARY.md if it is vocabulary, and re-stage\n");
  return EXIT_FINDINGS;
}

export function cmdScope() {
  const root = repoRoot();
  for (const p of trackedInScope(root)) {
    writeOut(`${resolveLang(p)}\t${p}\n`);
  }
  return EXIT_CLEAN;
}
