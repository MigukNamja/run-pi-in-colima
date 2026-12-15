/**
 * findings.mjs — findings construction for check mode: run the resolved
 * language's lexer over each entry, keep only banned spans on added lines
 * (or everywhere for whole-file mode), reduce each to `file:line: clipped
 * text`, and let the allowlist veto. Python entries are tokenized in one
 * batched probe run before the entry loop (#489), so the spawn count per
 * check is one, not one per python file. Also the `ls-files`-based
 * whole-file path inventory.
 */

import assert from "node:assert/strict";
import { isAbsolute } from "node:path";
import { resolveLang } from "./lang.mjs";
import { nocommentsGit, inRanges } from "./git.mjs";
import { bannedSpans, bannedSpansFrom } from "./scan.mjs";
import { scanPyBatch } from "./scan-py.mjs";
import { clip, normText } from "./spans.mjs";
import { allowlistFilter } from "./allowlist.mjs";

export function collectFindings(entries) {
  assert(Array.isArray(entries), `the entries to scan are a list, got ${typeof entries}`);
  const contentByFile = new Map();
  const pySpans = pySpansByFile(entries);
  const findings = [];
  for (const entry of entries) {
    const { path, content, ranges } = entry;
    contentByFile.set(path, content);
    const lang = resolveLang(path);
    if (!lang) continue;
    const spans = entrySpans(path, content, lang, pySpans);
    for (const span of spans) {
      if (ranges && !inRanges(ranges, span.line)) continue;
      findings.push(bannedRow(path, content, span));
    }
  }
  const kept = allowlistFilter(findings, contentByFile);
  assert(Array.isArray(kept), `the allowlist keeps a list of findings, got ${typeof kept}`);
  return kept;
}

function bannedRow(path, content, span) {
  assert(Number.isInteger(span.start) && span.start >= 0, `the span starts at an offset into the content, start is ${span.start}`);
  assert(Number.isInteger(span.end) && span.end >= span.start, `the span ends at or after where it starts, end is ${span.end} of start ${span.start}`);
  const fullText = content.slice(span.start, span.end);
  return { file: path, line: span.line, text: clip(fullText), normLen: normText(fullText).length };
}

function pySpansByFile(entries) {
  assert(Array.isArray(entries), `the entries to scan are a list, got ${typeof entries}`);
  const pyEntries = entries.filter((entry) => resolveLang(entry.path) === "py");
  if (pyEntries.length === 0) return new Map();
  let results;
  try {
    results = scanPyBatch(pyEntries.map((entry) => entry.content));
  } catch (err) {
    results = pyEntries.map(() => ({ error: err.message }));
  }
  assert(results.length === pyEntries.length, `the batch answers one result per file asked for, ${results.length} for ${pyEntries.length}`);
  const byPath = new Map(pyEntries.map((entry, i) => [entry.path, bannedResult(results[i])]));
  return byPath;
}

function bannedResult(result) {
  assert(result !== null && typeof result === "object", `the probe answers a result object per file, got ${typeof result}`);
  if (result.error) return result;
  assert(Array.isArray(result.spans), `a result without an error carries a list of spans, got ${typeof result.spans}`);
  return { spans: bannedSpansFrom(result.spans) };
}

function entrySpans(path, content, lang, pySpans) {
  assert(typeof path === "string" && path !== "", `the entry names the file its spans belong to, path is ${JSON.stringify(path)}`);
  assert(typeof lang === "string" && lang !== "", `the entry's language resolved before its spans were asked for, lang is ${JSON.stringify(lang)}`);
  try {
    if (lang === "py") {
      const got = pySpans.get(path);
      if (got.error) throw new Error(got.error);
      return got.spans;
    }
    return bannedSpans(content, lang);
  } catch (err) {
    throw new Error(`${path}: ${err.message}`);
  }
}

export function trackedInScope(root) {
  assert(typeof root === "string" && isAbsolute(root), `the tree is named by absolute path, because -C resolves a relative root against the caller's cwd, root is ${JSON.stringify(root)}`);
  const r = nocommentsGit(["-C", root, "ls-files", "-z"]);
  if (r.status !== 0) throw new Error(`git ls-files failed: ${r.stderr.trim()}`);
  const listing = r.stdout.toString("utf8");
  assert(listing === "" || listing.endsWith("\0"), `a -z listing is NUL-separated, so splitting on NUL costs no path; this one ends ${JSON.stringify(listing.slice(-1))}`);
  return listing
    .split("\0")
    .filter((p) => p !== "" && resolveLang(p) !== null);
}
