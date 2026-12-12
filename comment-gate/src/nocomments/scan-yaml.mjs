/**
 * scan-yaml.mjs — the YAML line scanner: quote carry across lines, `#`
 * comments only at line start or after whitespace, block scalars (`|`/`>`
 * with explicit indent or first-content-line inference), and the kept
 * `uses:` version-pin directive. Pinned differentially against real YAML
 * parsers in comment-gate/test/nocomments.test.mjs.
 */

import { strict as assert } from "node:assert";
import { leadingSpaces, scanLines } from "./spans.mjs";

function yamlBlockHolds(block, raw) {
  assert(typeof raw === "string", "a block scalar holds its lines as text");
  assert(typeof block.contentIndent === "number", "the intro line recorded the indent a block scalar's content must reach");
  if (raw.trim() === "") return true;
  return leadingSpaces(raw) >= block.contentIndent;
}

function yamlCarried(st) {
  assert(typeof st.inSq === "boolean", `a scanned line carries its single-quote state as a flag, which yamlLineState builds, got ${typeof st.inSq}`);
  assert(typeof st.inDq === "boolean", `a scanned line carries its double-quote state as a flag, which yamlLineState builds, got ${typeof st.inDq}`);
  if (st.inSq) return "'";
  if (st.inDq) return '"';
  return null;
}

export function scanYaml(text) {
  assert(typeof text === "string", `the YAML scanner reads a file's text, got ${typeof text}`);
  const spans = [];
  const { lines, starts } = scanLines(text);
  let carriedQuote = null;
  let block = null;
  for (let li = 0; li < lines.length; li++) {
    const raw = lines[li];
    if (block) {
      if (yamlBlockHolds(block, raw)) continue;
      block = null;
    }
    const st = yamlLineState(raw, carriedQuote);
    carriedQuote = yamlCarried(st);
    if (st.commentAt >= 0) {
      const lineNo = li + 1;
      const lineStart = starts[li];
      const kind = yamlIsVersionPin(raw, st.commentAt) ? "directive" : "comment";
      spans.push({ start: lineStart + st.commentAt, end: lineStart + raw.length, line: lineNo, kind });
    }
    if (!carriedQuote) block = yamlBlockIndent(raw, st.commentAt, lines, li);
  }
  const broken = spans.findIndex((s) => s.start > s.end || s.line < 1);
  assert(broken < 0, `every YAML span runs forward from the comment's first byte on a line the scan reached; span ${broken} of ${spans.length} does not`);
  return spans;
}

function yamlLineState(raw, carried) {
  assert(typeof raw === "string", "a line is scanned as text");
  assert(carried === null || carried === "'" || carried === '"', "a line opens with the quote the line before it carried, or with none");
  const st = { inSq: carried === "'", inDq: carried === '"', commentAt: -1 };
  let k = 0;
  while (k < raw.length && st.commentAt < 0) {
    k = yamlQuoteStep(raw, st, k);
  }
  assert(st.commentAt === -1 || (st.commentAt >= 0 && st.commentAt < raw.length), `a comment starts at a byte of the line it was found on, at ${st.commentAt}`);
  return st;
}

function yamlQuoteStep(raw, st, k) {
  assert(typeof raw === "string", `the quote walk steps through the text of one line, which yamlLineState reads, got ${typeof raw}`);
  assert(k >= 0 && k < raw.length, `the quote walk steps through a byte of the line it scans, at ${k} of ${raw.length}, so yamlLineState's loop stepped past the line`);
  const c = raw[k];
  if (st.inSq) return yamlSingleStep(raw, st, k);
  if (st.inDq) return yamlDoubleStep(raw, st, k);
  if (c === "'") {
    st.inSq = true;
    return k + 1;
  }
  if (c === '"') {
    st.inDq = true;
    return k + 1;
  }
  if (c === "#" && yamlCommentAt(raw, k)) st.commentAt = k;
  return k + 1;
}

function yamlSingleStep(raw, st, k) {
  assert(st.inSq === true, `a single-quote step runs only inside an open single-quoted run, which yamlQuoteStep opens, got ${st.inSq}`);
  assert(typeof raw === "string" && k >= 0 && k <= raw.length, `the single-quote walk steps through a byte of the line it scans, at ${k} of ${typeof raw === "string" ? raw.length : typeof raw}, so yamlQuoteStep stepped past the line`);
  if (raw[k] === "'") {
    if (raw[k + 1] === "'") return k + 2;
    st.inSq = false;
  }
  return k + 1;
}

function yamlDoubleStep(raw, st, k) {
  assert(st.inDq === true, `a double-quote step runs only inside an open double-quoted run, which yamlQuoteStep opens, got ${st.inDq}`);
  assert(typeof raw === "string" && k >= 0 && k <= raw.length, `the double-quote walk steps through a byte of the line it scans, at ${k} of ${typeof raw === "string" ? raw.length : typeof raw}, so yamlQuoteStep stepped past the line`);
  if (raw[k] === "\\") return k + 2;
  if (raw[k] === '"') st.inDq = false;
  return k + 1;
}

function yamlCommentAt(raw, k) {
  assert(typeof raw === "string", "a comment position is judged from the text of one line");
  assert(k >= 0 && k < raw.length, `a comment position is a byte of the line it was found on, at ${k}`);
  return k === 0 || raw[k - 1] === " " || raw[k - 1] === "\t";
}

function yamlIsVersionPin(raw, commentAt) {
  assert(typeof raw === "string", "a version pin is judged from the text of one line");
  assert(commentAt >= 0 && commentAt <= raw.length, `a version pin is judged at a comment inside the line it sits on, at ${commentAt} of ${raw.length}`);
  if (!/^[\s-]*uses:\s*\S+@[0-9a-f]{40}\s*$/.test(raw.slice(0, commentAt))) return false;
  return /^#\s*v\d+(\.\d+)*\s*$/.test(raw.slice(commentAt).trim());
}

function yamlBlockIndent(raw, commentAt, lines, li) {
  assert(typeof raw === "string" && Array.isArray(lines), `a block intro is read from a line of the file's own lines, ${Array.isArray(lines) ? lines.length : typeof lines} of them`);
  assert(li >= 0 && li < lines.length, `a block intro opens at a line the scan reached, line ${li} of ${lines.length}`);
  const effective = commentAt >= 0 ? raw.slice(0, commentAt) : raw;
  const m = effective.match(/[|>][+\-]?([0-9]*)[ \t]*$/);
  if (!m) return null;
  const indent = yamlContentIndent(m[1], effective, lines, li);
  if (indent === null) return null;
  return { contentIndent: indent };
}

function yamlContentIndent(explicit, effective, lines, li) {
  assert(typeof explicit === "string", "a block's content indent starts from the intro's explicit digits, empty when it named none");
  assert(li >= 0 && li < lines.length, `a block's content is measured from the line the intro opened, line ${li} of ${lines.length}`);
  const introIndent = leadingSpaces(effective);
  if (explicit !== "") return introIndent + parseInt(explicit, 10);
  for (let nl = li + 1; nl < lines.length; nl++) {
    const probe = lines[nl];
    if (probe.trim() === "") continue;
    const pi = leadingSpaces(probe);
    if (pi > introIndent) return pi;
    return null;
  }
  return null;
}
