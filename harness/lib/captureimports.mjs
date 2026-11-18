import { existsSync } from "node:fs";
import { posix, resolve } from "node:path";

const REGEX_POSITION = new Set([
  "", "(", ",", "=", ":", "[", "!", "&", "|", "?", "{", "}", ";", "+", "-", "*", "%", "<", ">", "~", "^", "/",
  "return", "typeof", "instanceof", "in", "of", "new", "delete", "void", "case", "do", "else", "yield", "await",
]);
const SPECIFIER_KEYWORD = new Set(["from", "import", "export", "require"]);
const ID = /[A-Za-z0-9_$]/;

function skipLine(text, i) {
  while (i < text.length && text[i] !== "\n") i++;
  return i;
}

function skipBlock(text, i) {
  i += 2;
  while (i < text.length && !(text[i] === "*" && text[i + 1] === "/")) i++;
  return i + 2;
}

function skipRegex(text, i) {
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
  return j;
}

function skipTemplate(text, i) {
  let j = i + 1;
  while (j < text.length && text[j] !== "`") j += text[j] === "\\" ? 2 : 1;
  return j + 1;
}

function readString(text, i) {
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
  return { value, end: j + 1 };
}

function readIdent(text, i) {
  let j = i;
  while (j < text.length && ID.test(text[j])) j++;
  return { value: text.slice(i, j), end: j };
}

function slashToken(text, i, last) {
  if (text[i + 1] === "/") return { type: "comment", end: skipLine(text, i) };
  if (text[i + 1] === "*") return { type: "comment", end: skipBlock(text, i) };
  if (REGEX_POSITION.has(last)) return { type: "regex", end: skipRegex(text, i) };
  return { type: "punct", value: "/", end: i + 1 };
}

function tokenAt(text, i, last) {
  const c = text[i];
  if (c === "/") return slashToken(text, i, last);
  if (c === "`") return { type: "template", end: skipTemplate(text, i) };
  if (c === '"' || c === "'") return { type: "string", ...readString(text, i) };
  if (ID.test(c)) return { type: "ident", ...readIdent(text, i) };
  return /\s/.test(c) ? { type: "space", end: i + 1 } : { type: "punct", value: c, end: i + 1 };
}

const ADVANCE = {
  ident(t, st) {
    st.pending = t.value;
    st.last = t.value;
  },
  string(t, st, specs) {
    if (SPECIFIER_KEYWORD.has(st.pending ?? st.paren)) specs.push({ spec: t.value, kind: st.paren ? "dynamic" : "static" });
    st.pending = st.paren = null;
    st.last = '"';
  },
  punct(t, st) {
    st.paren = t.value === "(" && (st.pending === "import" || st.pending === "require") ? st.pending : null;
    st.pending = null;
    st.last = t.value;
  },
  other(t, st) {
    st.pending = st.paren = null;
    st.last = t.type === "template" ? "`" : "/";
  },
};

function advance(t, st, specs) {
  const fn = ADVANCE[t.type];
  if (fn) fn(t, st, specs);
}

export function staticSpecs(text) {
  const specs = [];
  const st = { pending: null, paren: null, last: "" };
  let i = 0;
  while (i < text.length) {
    const t = tokenAt(text, i, st.last);
    i = t.end;
    advance(t, st, specs);
  }
  return specs;
}

function classify(spec, rel, { measured, root, excluded, ext }) {
  if (!spec.startsWith("./") && !spec.startsWith("../")) return null;
  const target = posix.normalize(posix.join(posix.dirname(rel), spec));
  if (target.startsWith("..") || target.startsWith(".sandcastle/") || excluded(target)) return null;
  if (!target.endsWith(ext)) return { unsupported: `${target} (imported by ${rel})` };
  if (measured.has(target) || !existsSync(resolve(root, target))) return null;
  return { gap: `${target} (imported by ${rel})` };
}

export function importGaps({ root, files, rows, excluded, ext }) {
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
