/**
 * findings.mjs — findings construction for check mode: run the resolved
 * language's lexer over each entry, keep only banned spans on added lines
 * (or everywhere for whole-file mode), reduce each to `file:line: clipped
 * text`, and let the allowlist veto. Python entries are tokenized in one
 * batched probe run before the entry loop (#489), so the spawn count per
 * check is one, not one per python file. Also the `ls-files`-based
 * whole-file path inventory.
 */

import { resolveLang } from "./lang.mjs";
import { git, inRanges } from "./git.mjs";
import { bannedSpans, bannedSpansFrom } from "./scan.mjs";
import { scanPyBatch } from "./scan-py.mjs";
import { clip, normText } from "./spans.mjs";
import { allowlistFilter } from "./allowlist.mjs";

export function collectFindings(entries) {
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
      const fullText = content.slice(span.start, span.end);
      findings.push({ file: path, line: span.line, text: clip(fullText), normLen: normText(fullText).length });
    }
  }
  return allowlistFilter(findings, contentByFile);
}

function pySpansByFile(entries) {
  const pyEntries = entries.filter((entry) => resolveLang(entry.path) === "py");
  if (pyEntries.length === 0) return new Map();
  let results;
  try {
    results = scanPyBatch(pyEntries.map((entry) => entry.content));
  } catch (err) {
    results = pyEntries.map(() => ({ error: err.message }));
  }
  return new Map(pyEntries.map((entry, i) => [entry.path, bannedResult(results[i])]));
}

function bannedResult(result) {
  if (result.error) return result;
  return { spans: bannedSpansFrom(result.spans) };
}

function entrySpans(path, content, lang, pySpans) {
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
  const r = git(["ls-files", "-z"]);
  if (r.status !== 0) throw new Error(`git ls-files failed: ${r.stderr.trim()}`);
  return r.stdout
    .toString("utf8")
    .split("\0")
    .filter((p) => p !== "" && resolveLang(p) !== null);
}
