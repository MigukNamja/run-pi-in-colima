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

export const sectionUnder = (text, heading, subject) => {
  assert(typeof subject === "string" && subject.length > 0, `sectionUnder read a document as belonging to ${JSON.stringify(subject)}, and the subject is the only thing the refusal below can name — a nameless failure points at no contract`);
  assert(typeof text === "string" && text.length > 0, `sectionUnder was handed ${JSON.stringify(text)} as ${subject}, and a heading search over an empty document finds nothing — the refusal below then names a document the repo never wrote`);
  assert(typeof heading === "string" && heading.length > 0, `sectionUnder looked for ${JSON.stringify(heading)} in ${subject}, and an empty heading matches at offset 0 — the slice then reads the whole document as that one section`);
  const start = text.search(new RegExp(`^${escapeRe(heading)}$`, "m"));
  assert.ok(start !== -1, `${subject} has no ${heading} section`);
  const next = text.indexOf("\n## ", start + 1);
  const section = text.slice(start, next === -1 ? undefined : next);
  assert(section.trim().length > heading.length, `${subject}'s ${heading} section is its heading and nothing else, and the checks that read demands out of it fail with a message blaming the prose instead of the section that is empty`);
  return section;
};

export const normPhrase = (s) => {
  assert(typeof s === "string", `normPhrase compared ${JSON.stringify(s)} against the README headings, and it lowercases that value and collapses its runs of spaces — anything else throws before the comparison runs`);
  const normed = s.toLowerCase().replace(/\s+/g, " ").trim();
  assert(!normed.includes("  "), `normPhrase compared ${JSON.stringify(s)} to itself as ${JSON.stringify(normed)}, and the phrase is looked for inside a collapsed heading — a phrase that still carries a doubled space never appears in one and a heading that says the phrase reads as missing`);
  return normed;
};
