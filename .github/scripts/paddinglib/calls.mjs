const ASSERT_WORD = /\bassert\b/g;
const RECEIVERS = new Set(["", "console.", "t."]);
const OPENERS = new Set(["(", "[", "{"]);
const CLOSERS = new Set([")", "]", "}"]);

function dottedLeft(masked, i) {
  let j = i;
  while (j > 0 && /[\w$.]/.test(masked[j - 1])) j -= 1;
  return { start: j, name: masked.slice(j, i) };
}

function openParenAfter(masked, i) {
  let j = i + "assert".length;
  if (masked.startsWith(".ok", j)) j += 3;
  while (j < masked.length && /\s/.test(masked[j])) j += 1;
  return masked[j] === "(" ? j : -1;
}

function acceptedOpen(masked, i) {
  const left = dottedLeft(masked, i);
  if (!RECEIVERS.has(left.name)) return -1;
  return openParenAfter(masked, i);
}

function lineOf(text, i) {
  let n = 1;
  for (let k = 0; k < i && k < text.length; k++) if (text[k] === "\n") n += 1;
  return n;
}

function conditionSpan(masked, open) {
  let depth = 0;
  for (let i = open + 1; i < masked.length; i++) {
    const c = masked[i];
    if (OPENERS.has(c)) depth += 1;
    else if (CLOSERS.has(c)) {
      if (depth === 0) return { from: open + 1, to: i };
      depth -= 1;
    } else if (c === "," && depth === 0) return { from: open + 1, to: i };
  }
  return { from: open + 1, to: masked.length };
}

export function findAssertions(masked) {
  const out = [];
  for (const m of masked.matchAll(ASSERT_WORD)) {
    const open = acceptedOpen(masked, m.index);
    if (open < 0) continue;
    const left = dottedLeft(masked, m.index);
    const span = conditionSpan(masked, open);
    out.push({ line: lineOf(masked, left.start), from: span.from, to: span.to });
  }
  return out;
}
