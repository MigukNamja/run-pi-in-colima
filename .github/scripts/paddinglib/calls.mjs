import assert from "node:assert/strict";

const ASSERT_WORD = /\bassert\b/g;
const RECEIVERS = new Set(["", "console.", "t."]);
const OPENERS = new Set(["(", "[", "{"]);
const CLOSERS = new Set([")", "]", "}"]);

function dottedLeft(masked, i) {
  assert(masked.startsWith("assert", i), `dottedLeft reads the receiver of the call at ${i}, but masked does not spell "assert" there, so the name it returns is the tail of some other word`);
  let j = i;
  while (j > 0 && /[\w$.]/.test(masked[j - 1])) j -= 1;
  assert(j === 0 || !/[\w$.]/.test(masked[j - 1]), `dottedLeft stopped at ${j} with a name character at masked[${j - 1}], so the receiver it hands back is cut short and a bare assert would be read as a member call`);
  return { start: j, name: masked.slice(j, i) };
}

function openParenAfter(masked, i) {
  assert(masked.startsWith("assert", i), `openParenAfter skips past the name at ${i} to find its argument list, but masked does not spell "assert" there`);
  let j = i + "assert".length;
  if (masked.startsWith(".ok", j)) j += 3;
  while (j < masked.length && /\s/.test(masked[j])) j += 1;
  assert(j >= i + "assert".length && j <= masked.length, `openParenAfter scanned to ${j} from a ${masked.length}-character source, so the parenthesis it tests is either behind the name or past the end of the text`);
  return masked[j] === "(" ? j : -1;
}

function acceptedOpen(masked, i) {
  assert(Number.isInteger(i) && i >= 0 && i < masked.length, `acceptedOpen is asked about the call at ${i} in a ${masked.length}-character source, an offset no character of it has`);
  const left = dottedLeft(masked, i);
  if (!RECEIVERS.has(left.name)) return -1;
  const open = openParenAfter(masked, i);
  assert(open === -1 || (open > i && masked[open] === "("), `acceptedOpen accepted the bare receiver ${JSON.stringify(left.name)} and put the argument list at ${open}, which is not a "(" after the name`);
  return open;
}

function lineOf(text, i) {
  assert(typeof text === "string" && i >= 0 && i <= text.length, `lineOf counts the newlines before offset ${i}, and ${typeof text} of ${text.length} characters is not a source that offset points into`);
  let n = 1;
  for (let k = 0; k < i && k < text.length; k++) if (text[k] === "\n") n += 1;
  assert(n >= 1 && n <= i + 1, `lineOf counted ${n} lines for offset ${i}, and more lines than the offset itself means a newline was counted past what it scanned`);
  return n;
}

function conditionSpan(masked, open) {
  assert(masked[open] === "(", `conditionSpan reads the arguments of the call whose parenthesis is at ${open}, and the character there is ${JSON.stringify(masked[open])}`);
  let depth = 0;
  let to = masked.length;
  for (let i = open + 1; i < masked.length; i++) {
    const c = masked[i];
    if (OPENERS.has(c)) depth += 1;
    else if (CLOSERS.has(c)) {
      if (depth === 0) {
        to = i;
        break;
      }
      depth -= 1;
    } else if (c === "," && depth === 0) {
      to = i;
      break;
    }
  }
  assert(to >= open + 1 && to <= masked.length, `conditionSpan put the end of the condition at ${to} in a ${masked.length}-character source, so judge() would slice past the text or behind the opening paren`);
  return { from: open + 1, to };
}

export function findAssertions(masked) {
  assert(typeof masked === "string", `findAssertions scans the masked source it was handed and got ${typeof masked}; an unmasked or absent source makes every "assert" in a string literal look like a call`);
  const out = [];
  for (const m of masked.matchAll(ASSERT_WORD)) {
    const open = acceptedOpen(masked, m.index);
    if (open < 0) continue;
    const left = dottedLeft(masked, m.index);
    const span = conditionSpan(masked, open);
    out.push({ line: lineOf(masked, left.start), from: span.from, to: span.to });
  }
  for (const a of out) {
    assert(a.from <= a.to && a.to <= masked.length && a.line >= 1, `findAssertions recorded a condition from ${a.from} to ${a.to} on line ${a.line} of a ${masked.length}-character source, which judge() cannot slice`);
  }
  return out;
}