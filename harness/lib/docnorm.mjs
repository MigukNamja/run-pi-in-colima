import assert from "node:assert/strict";

export const escapeRe = (s) => {
  assert(typeof s === "string", `escapeRe prepared ${JSON.stringify(s)} for pasting into the glossary lookup pattern, and it escapes the pattern characters that value carries — anything else throws before the lookup runs`);
  const escaped = s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  assert(escaped === s || escaped.length > s.length, `escapeRe escaped ${JSON.stringify(s)} to ${JSON.stringify(escaped)}, and the result is pasted into the glossary lookup pattern — a result that is not at least as long as the term it came from lost characters and the term never matches its own paragraph`);
  return escaped;
};

export const stripTrailingDots = (s) => {
  assert(typeof s === "string", `stripTrailingDots cleaned the path ${JSON.stringify(s)} before the tree is asked to hold it, and it removes the dots off the end of that value — anything else throws before the path is checked`);
  const stripped = s.replace(/\.+$/, "");
  assert(stripped.length <= s.length, `stripTrailingDots cleaned ${JSON.stringify(s)} to ${JSON.stringify(stripped)}, and the result is the path the tree is asked to hold — a longer result appended characters the document never wrote`);
  return stripped;
};

export const normPhrase = (s) => {
  assert(typeof s === "string", `normPhrase compared ${JSON.stringify(s)} against the README headings, and it lowercases that value and collapses its runs of spaces — anything else throws before the comparison runs`);
  const normed = s.toLowerCase().replace(/\s+/g, " ").trim();
  assert(!normed.includes("  "), `normPhrase compared ${JSON.stringify(s)} to itself as ${JSON.stringify(normed)}, and the phrase is looked for inside a collapsed heading — a phrase that still carries a doubled space never appears in one and a heading that says the phrase reads as missing`);
  return normed;
};
