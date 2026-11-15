import { UnparsableError, normText } from "./lexcore.mjs";

const BLOCK_START_RE = /(^|\n)([ \t]*)(await[ \t]+)?(test|it)\(/g;

export const lineOf = (text, idx) => 1 + (text.slice(0, idx).match(/\n/g)?.length ?? 0);

export function matchForward(text, from, open, close) {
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
  const pairs = { "(": ")", "[": "]", "{": "}" };
  const stack = [];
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
  return blocks;
}

function quotedTitleAt(original, k) {
  const q = original[k];
  if (q !== '"' && q !== "'" && q !== "`") return null;
  let j = k + 1;
  while (j < original.length) {
    if (original[j] === "\\") {
      j += 2;
      continue;
    }
    if (original[j] === q) return original.slice(k + 1, j).replace(/\s+/g, " ").slice(0, 120);
    j++;
  }
  return null;
}

function blockTitle(original, startIdx, openParen) {
  let k = openParen + 1;
  while (k < original.length && /\s/.test(original[k])) k++;
  const quoted = quotedTitleAt(original, k);
  if (quoted !== null) return quoted;
  const lineEnd = original.indexOf("\n", startIdx) < 0 ? original.length : original.indexOf("\n", startIdx);
  return normText(original.slice(startIdx, lineEnd)).slice(0, 120);
}
