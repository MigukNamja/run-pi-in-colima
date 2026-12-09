import assert from "node:assert";
import { UnparsableError, normText } from "./lexcore.mjs";

const BLOCK_START_RE = /(^|\n)([ \t]*)(await[ \t]+)?(test|it)\(/g;

export function lineOf(text, idx) {
  assert(typeof text === "string", "lineOf reads a string");
  assert(Number.isInteger(idx) && idx >= 0, `lineOf takes a non-negative integer index, got ${idx}`);
  const line = 1 + (text.slice(0, idx).match(/\n/g)?.length ?? 0);
  assert(line >= 1, `a line number is at least 1, got ${line}`);
  return line;
}

export function matchForward(text, from, open, close) {
  assert(typeof text === "string", "matchForward reads a string");
  assert(Number.isInteger(from) && from >= 0, `matchForward starts at a non-negative integer index, got ${from}`);
  assert(typeof open === "string" && typeof close === "string", "matchForward takes delimiter strings");
  let depth = 0;
  for (let k = from; k < text.length; k++) {
    if (text[k] === open) depth++;
    else if (text[k] === close) {
      depth--;
      if (depth === 0) return k;
    }
  }
  return -1;
}

export function assertBalanced(masked) {
  assert(typeof masked === "string", `assertBalanced reads a string, got ${typeof masked}`);
  const pairs = { "(": ")", "[": "]", "{": "}" };
  const stack = [];
  assert(stack.length === 0, `the bracket stack starts empty, has ${stack.length}`);
  for (let k = 0; k < masked.length; k++) {
    const c = masked[k];
    if (pairs[c]) stack.push({ c, k });
    else if (c === ")" || c === "]" || c === "}") {
      const top = stack.pop();
      if (!top || pairs[top.c] !== c) throw new UnparsableError(`unbalanced ${c}`, lineOf(masked, k));
    }
  }
  if (stack.length > 0) {
    throw new UnparsableError(`unclosed ${stack[stack.length - 1].c}`, lineOf(masked, stack[stack.length - 1].k));
  }
}

/**
 * The `test()`/`it()` blocks of a masked file: statement-start calls, each
 * spanning from the keyword to the call's closing paren. The mask guarantees
 * every paren in the walk is code, so balance is decidable.
 */
export function extractBlocks(masked, original) {
  assert(typeof masked === "string" && typeof original === "string", "extractBlocks reads two strings");
  assert(masked.length === original.length, "the mask preserves length");
  const blocks = [];
  for (const m of masked.matchAll(BLOCK_START_RE)) {
    const startIdx = m.index + m[1].length + m[2].length + (m[3]?.length ?? 0);
    const openParen = startIdx + m[4].length;
    const endParen = matchForward(masked, openParen, "(", ")");
    if (endParen < 0) throw new UnparsableError("unbalanced test()/it() call — no closing paren", lineOf(masked, startIdx));
    blocks.push({
      startIdx,
      endIdx: endParen + 1,
      startLine: lineOf(masked, startIdx),
      endLine: lineOf(masked, endParen),
      title: blockTitle(original, startIdx, openParen),
    });
  }
  assert(Array.isArray(blocks), `extractBlocks returns an array, got ${typeof blocks}`);
  return blocks;
}

function closingQuoteIndex(original, k, q) {
  assert(typeof original === "string" && Number.isInteger(k) && k >= 0, `closingQuoteIndex scans a string from an integer index, got ${typeof original} and ${k}`);
  assert(typeof q === "string" && q.length === 1, "closingQuoteIndex takes one quote character");
  let j = k + 1;
  while (j < original.length && original[j] !== q) j += original[j] === "\\" ? 2 : 1;
  assert(j >= k + 1, `the scan moves past the opening quote at ${k}, stopped at ${j}`);
  return j < original.length ? j : -1;
}

function quotedTitleAt(original, k) {
  assert(typeof original === "string", "quotedTitleAt reads a string");
  assert(Number.isInteger(k) && k >= 0, `quotedTitleAt takes a non-negative integer index, got ${k}`);
  const q = original[k];
  if (q !== '"' && q !== "'" && q !== "`") return null;
  const end = closingQuoteIndex(original, k, q);
  if (end < 0) return null;
  const title = original.slice(k + 1, end).replace(/\s+/g, " ").slice(0, 120);
  assert(title.length <= 120, `a title is at most 120 characters, got ${title.length}`);
  return title;
}

function blockTitle(original, startIdx, openParen) {
  assert(typeof original === "string", "blockTitle reads a string");
  assert(Number.isInteger(startIdx) && Number.isInteger(openParen) && openParen >= startIdx, `the call paren follows the block start, got ${startIdx} and ${openParen}`);
  let k = openParen + 1;
  while (k < original.length && /\s/.test(original[k])) k++;
  const quoted = quotedTitleAt(original, k);
  if (quoted !== null) return quoted;
  const lineEnd = original.indexOf("\n", startIdx) < 0 ? original.length : original.indexOf("\n", startIdx);
  const title = normText(original.slice(startIdx, lineEnd)).slice(0, 120);
  assert(title.length <= 120, `a title is at most 120 characters, got ${title.length}`);
  return title;
}
