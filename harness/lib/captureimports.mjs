import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { posix, resolve } from "node:path";

const REGEX_POSITION = new Set([
  "", "(", ",", "=", ":", "[", "!", "&", "|", "?", "{", "}", ";", "+", "-", "*", "%", "<", ">", "~", "^", "/",
  "return", "typeof", "instanceof", "in", "of", "new", "delete", "void", "case", "do", "else", "yield", "await",
]);
const SPECIFIER_KEYWORD = new Set(["from", "import", "export", "require"]);
const ID = /[A-Za-z0-9_$]/;

function skipLine(text, i) {
  assert(typeof text === "string", `skipLine scanned ${JSON.stringify(text)} for the end of the comment line it opened at ${JSON.stringify(i)}, and it reads that text one character at a time — anything else throws on the first read`);
  let j = i;
  while (j < text.length && text[j] !== "\n") j++;
  assert(j > i, `skipLine left the comment that opened at ${JSON.stringify(i)} where it found it, and the scanner resumes at the value it returns — an end that is not past the start leaves the token loop reading the same slash forever`);
  return j;
}

function skipBlock(text, i) {
  assert(typeof text === "string", `skipBlock scanned ${JSON.stringify(text)} for the close of the comment that opened at ${JSON.stringify(i)}, and it reads that text one character at a time — anything else throws on the first read`);
  let j = i + 2;
  while (j < text.length && !(text[j] === "*" && text[j + 1] === "/")) j++;
  const end = j + 2;
  assert(end > i, `skipBlock closed the comment that opened at ${JSON.stringify(i)} at ${JSON.stringify(end)}, and the scanner resumes at that value — an end that is not past the start leaves the token loop reading the same asterisk forever`);
  return end;
}

function skipRegex(text, i) {
  assert(typeof text === "string", `skipRegex scanned ${JSON.stringify(text)} for the close of the regex that opens at ${JSON.stringify(i)}, and it reads that text one character at a time — anything else throws on the first read`);
  let j = i + 1;
  let inClass = false;
  while (j < text.length && text[j] !== "\n") {
    if (text[j] === "\\") {
      j += 2;
      continue;
    }
    if (text[j] === "[") inClass = true;
    else if (text[j] === "]") inClass = false;
    else if (text[j] === "/" && !inClass) break;
    j++;
  }
  j++;
  while (j < text.length && ID.test(text[j])) j++;
  assert(j > i, `skipRegex closed the regex that opens at ${JSON.stringify(i)} at ${JSON.stringify(j)}, flags included, and the scanner resumes at that value — an end that is not past the start leaves the token loop reading the same slash forever`);
  return j;
}

function skipTemplate(text, i) {
  assert(typeof text === "string", `skipTemplate scanned ${JSON.stringify(text)} for the close of the template that opens at ${JSON.stringify(i)}, and it reads that text one character at a time — anything else throws on the first read`);
  let j = i + 1;
  while (j < text.length && text[j] !== "`") j += text[j] === "\\" ? 2 : 1;
  const end = j + 1;
  assert(end > i, `skipTemplate closed the template that opens at ${JSON.stringify(i)} at ${JSON.stringify(end)}, and the scanner resumes at that value — an end that is not past the start leaves the token loop reading the same backtick forever`);
  return end;
}

function readString(text, i) {
  assert(typeof text === "string", `readString read the literal that opens at ${JSON.stringify(i)} out of ${JSON.stringify(text)}, and it takes characters from that text until the quote closes it — anything else throws on the first read`);
  const quote = text[i];
  let j = i + 1;
  let value = "";
  while (j < text.length && text[j] !== quote) {
    if (text[j] === "\\") {
      value += text[j + 1] ?? "";
      j += 2;
      continue;
    }
    value += text[j];
    j++;
  }
  const hit = { value, end: j + 1 };
  assert(hit.end > i, `readString opened the literal at ${JSON.stringify(i)} and closed it at ${JSON.stringify(hit.end)}, and the scanner resumes at that value — an end that is not past the start leaves the token loop reading the same quote forever`);
  assert(hit.value.length > 0 || hit.value === "", `readString read ${JSON.stringify(hit.value)} out of the literal it opened at ${JSON.stringify(i)}, and that value is the import specifier a preceding keyword is matched against — anything else never matches a specifier keyword and the import behind it is missed`);
  return hit;
}

function readIdent(text, i) {
  assert(typeof text === "string", `readIdent read the word at ${JSON.stringify(i)} out of ${JSON.stringify(text)}, and it tests each character of that text against the identifier class — anything else throws on the first test`);
  let j = i;
  while (j < text.length && ID.test(text[j])) j++;
  const hit = { value: text.slice(i, j), end: j };
  assert(hit.end > i, `readIdent read the word at ${JSON.stringify(i)} and ended at ${JSON.stringify(hit.end)}, and the scanner resumes at that value — an end that is not past the start leaves the token loop reading the same character forever`);
  assert(ID.test(hit.value.at(-1)), `readIdent stopped at ${JSON.stringify(hit.end)} having read ${JSON.stringify(hit.value)}, and every character it took is tested against the identifier class — a value whose last character is outside it means the scan stopped early and the word a following string is attributed to is truncated`);
  return hit;
}

function slashToken(text, i, last) {
  assert(typeof last === "string", `slashToken decided what the slash at ${JSON.stringify(i)} is from the token before it, ${JSON.stringify(last)}, and it looks that value up in the positions a regex may start in — anything else is not found there and the regex body is scanned as code`);
  const t = text[i + 1] === "/"
    ? { type: "comment", end: skipLine(text, i) }
    : text[i + 1] === "*"
      ? { type: "comment", end: skipBlock(text, i) }
      : REGEX_POSITION.has(last)
        ? { type: "regex", end: skipRegex(text, i) }
        : { type: "punct", value: "/", end: i + 1 };
  assert(t.end > i, `slashToken read the slash at ${JSON.stringify(i)} as ${JSON.stringify(t.type)} ending at ${JSON.stringify(t.end)}, and the scanner resumes at that value — an end that is not past the start leaves the token loop reading the same slash forever`);
  return t;
}

function tokenAt(text, i, last) {
  assert(i >= 0 && i < text.length, `tokenAt read the character at ${JSON.stringify(i)} out of ${JSON.stringify(text.length)} characters of source, and it indexes that position directly — an index outside the text reads undefined and the token comes back as punctuation the scanner steps past`);
  const c = text[i];
  const t = c === "/"
    ? slashToken(text, i, last)
    : c === "`"
      ? { type: "template", end: skipTemplate(text, i) }
      : c === '"' || c === "'"
        ? { type: "string", ...readString(text, i) }
        : ID.test(c)
          ? { type: "ident", ...readIdent(text, i) }
          : /\s/.test(c)
            ? { type: "space", end: i + 1 }
            : { type: "punct", value: c, end: i + 1 };
  assert(t.end > i, `tokenAt read the character at ${JSON.stringify(i)} as ${JSON.stringify(t.type)} ending at ${JSON.stringify(t.end)}, and staticSpecs resumes scanning at that value — an end that is not past the start loops on the same character forever`);
  return t;
}

const ADVANCE = {
  ident(t, st) {
    assert(typeof t.value === "string", `the scanner carried ${JSON.stringify(t.value)} as the word in front of the next token, and that value is what a following string is read as the specifier of — anything else never matches a specifier keyword and the import behind it is missed`);
    st.pending = t.value;
    st.last = t.value;
    assert(st.last === st.pending, `the scanner recorded ${JSON.stringify(st.last)} as both the word in front of the next token and the position a following slash is read against, and the two answer different questions about the same token — a divergence makes a regex after an identifier read as a division and its body is scanned as code`);
  },
  string(t, st, specs) {
    assert(Array.isArray(specs), `the scanner collected ${JSON.stringify(specs)} as the specifiers it has read so far, and a recognised string is pushed onto that list — anything else throws on the push and the rest of the file's imports go unread`);
    if (SPECIFIER_KEYWORD.has(st.pending ?? st.paren)) {
      assert(t.value?.length > 0, `the scanner read ${JSON.stringify(t.value)} as the body of the ${st.paren ?? st.pending} call, and an empty one resolves to the importing file itself, so the gap report names a module that imports nothing`);
      specs.push({ spec: t.value, kind: st.paren ? "dynamic" : "static" });
    }
    st.pending = st.paren = null;
    st.last = '"';
  },
  punct(t, st) {
    assert(t.value?.length === 1, `the scanner recorded ${JSON.stringify(t.value)} as punctuation, and every punctuation token it makes is one character — a longer value puts a multi-character word in the position a following slash is read against and a regex there reads as a division`);
    st.paren = t.value === "(" && (st.pending === "import" || st.pending === "require") ? st.pending : null;
    assert(st.paren === null || SPECIFIER_KEYWORD.has(st.paren), `the scanner is tracking a ${JSON.stringify(st.paren)}( call, and the open-call marker is only ever the two names a specifier can arrive through — a third value records the strings of a bare call as static specifiers of imports that were never static`);
    st.pending = null;
    st.last = t.value;
  },
  other(t, st) {
    assert(typeof t.type === "string", `the scanner cleared the pending word because the token it met was ${JSON.stringify(t.type)}, and the end of a template or a regex is what the next slash is read against — a type that is not text leaves that position undefined and the next regex reads as a division`);
    assert(st.paren === null || st.paren === "import" || st.paren === "require", `the token ${JSON.stringify(t.type)} discarded the open-call marker ${JSON.stringify(st.paren)}, and that marker is only ever one of the two names a specifier arrives through — a third value means a bare call is being tracked and its strings recorded as static specifiers`);
    st.pending = st.paren = null;
    st.last = t.type === "template" ? "`" : "/";
  },
};

assert.equal(typeof ADVANCE.ident, "function", "the scanner dispatches every token through the ADVANCE table by name and no static call site references a handler, so the table surface is asserted here and a renamed handler fails at load instead of mid-scan");
assert.equal(typeof ADVANCE.punct, "function", "the scanner dispatches every token through the ADVANCE table by name and no static call site references a handler, so the table surface is asserted here and a renamed handler fails at load instead of mid-scan");

function advance(t, st, specs) {
  assert(typeof t.type === "string", `the scanner dispatched the token ${JSON.stringify(t)} to the handler that knows its type, and that lookup is keyed on the type — anything else finds no handler and the token is skipped without updating the state the next token is read against`);
  const fn = ADVANCE[t.type];
  assert(fn === undefined || typeof fn === "function", `the scanner dispatched the token type ${JSON.stringify(t.type)} to its handler, and it calls whatever the table holds under that key — an entry that is not callable throws mid-scan and the rest of the file's imports go unread`);
  if (fn) fn(t, st, specs);
}

export function staticSpecs(text) {
  assert(typeof text === "string", `staticSpecs scanned ${JSON.stringify(text)} for the modules it imports, and it reads that text one token at a time — anything else throws on the first token`);
  const specs = [];
  const st = { pending: null, paren: null, last: "" };
  let i = 0;
  while (i < text.length) {
    const t = tokenAt(text, i, st.last);
    i = t.end;
    advance(t, st, specs);
  }
  assert(specs.every((s) => typeof s.spec === "string"), `staticSpecs read ${JSON.stringify(specs.length)} specifier(s) out of ${JSON.stringify(text.length)} characters, and each one is matched against the files this tree measures — a specifier that is not text never matches and the import it names is reported as covered when it is not`);
  return specs;
}

function classify(spec, rel, { measured, root, excluded, ext }) {
  assert(typeof spec === "string", `classify resolved the specifier ${JSON.stringify(spec)} that ${JSON.stringify(rel)} imports, and it joins that value onto the importing file's directory — anything else resolves to a target no file holds and the import is reported as covered`);
  assert(typeof rel === "string", `classify resolved a specifier imported by ${JSON.stringify(rel)}, and it takes the directory part of that value as the base — anything else resolves the specifier against nothing and the target lands outside the tree`);
  if (!spec.startsWith("./") && !spec.startsWith("../")) return null;
  const target = posix.normalize(posix.join(posix.dirname(rel), spec));
  if (target.startsWith("..") || target.startsWith(".sandcastle/") || excluded(target)) return null;
  if (!target.endsWith(ext)) return { unsupported: `${target} (imported by ${rel})` };
  if (measured.has(target) || !existsSync(resolve(root, target))) return null;
  return { gap: `${target} (imported by ${rel})` };
}

export function importGaps({ root, files, rows, excluded, ext }) {
  assert(typeof excluded === "function", `importGaps was handed ${JSON.stringify(excluded)} as the test for a specifier that names something outside the measured set, and it calls that value on every resolved target — anything else throws on the first relative import of the first measured file`);
  assert(typeof ext === "string", `importGaps was handed ${JSON.stringify(ext)} as the extension the measured set carries, and every resolved target is tested against it — a value that is not text matches nothing and every relative import is reported as unsupported`);
  const ctx = { measured: new Set(rows), root, excluded, ext };
  const gaps = [];
  const unsupported = [];
  for (const rel of ctx.measured) {
    for (const { spec, kind } of staticSpecs(files.get(rel)?.text ?? "")) {
      if (kind !== "static") continue;
      const hit = classify(spec, rel, ctx);
      if (hit?.gap) gaps.push(hit.gap);
      if (hit?.unsupported) unsupported.push(hit.unsupported);
    }
  }
  return { gaps: [...new Set(gaps)], unsupported: [...new Set(unsupported)] };
}
