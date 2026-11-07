/**
 * findings.mjs — findings construction for check mode: run the resolved
 * language's lexer over each entry, keep only banned spans on added lines
 * (or everywhere for whole-file mode), reduce each to `file:line: clipped
 * text`, and let the allowlist veto. Also the `ls-files`-based whole-file
 * path inventory.
 */

import { resolveLang } from "./lang.mjs";
import { git, inRanges } from "./git.mjs";
import { bannedSpans } from "./scan.mjs";
import { clip, normText } from "./spans.mjs";
import { allowlistFilter } from "./allowlist.mjs";

export function collectFindings(entries) {
  const contentByFile = new Map();
  const findings = [];
  for (const entry of entries) {
    const { path, content, ranges } = entry;
    contentByFile.set(path, content);
    const lang = resolveLang(path);
    if (!lang) continue;
    const spans = entrySpans(path, content, lang);
    for (const span of spans) {
      if (ranges && !inRanges(ranges, span.line)) continue;
      const fullText = content.slice(span.start, span.end);
      findings.push({ file: path, line: span.line, text: clip(fullText), normLen: normText(fullText).length });
    }
  }
  return allowlistFilter(findings, contentByFile);
}

function entrySpans(path, content, lang) {
  try {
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
