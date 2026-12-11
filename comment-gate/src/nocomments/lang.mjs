/**
 * lang.mjs — the comment gate's single owner for language resolution and
 * gate scope: the extension map, the exclusion lists, `resolveLang`, and the
 * binary-content probe. The hook, the push gate, and `scope` mode all read
 * the language through here; nothing else re-derives the list (the #152
 * one-list lesson).
 */

import assert from "node:assert/strict";
import { basename } from "node:path";

export const LANG_BY_EXT = new Map([
  ["js", "js"], ["mjs", "js"], ["cjs", "js"], ["jsx", "js"],
  ["ts", "js"], ["mts", "js"], ["cts", "js"], ["tsx", "js"],
  ["sh", "sh"],
  ["py", "py"],
  ["awk", "awk"],
  ["yml", "yaml"], ["yaml", "yaml"],
]);

export const EXCLUDED_PREFIXES = [
  "test/golden/",
  "harness/fixtures/",
  "coverage/",
  "node_modules/",
  ".sandcastle/pi-sessions/",
];

export const EXCLUDED_SUFFIXES = new Set([
  ".md", ".json", ".golden", ".txt", ".log", ".sample", ".pyc", ".lock",
  ".toml", ".html", ".css", ".svg", ".png", ".jpg", ".jpeg", ".gif",
  ".webp", ".ico", ".woff", ".woff2", ".eot", ".ttf", ".zip", ".gz", ".map",
]);

export const EXCLUDED_BASENAME = [/^\.env($|[./])/, /^\.gitignore$/, /^\.dockerignore$/, /^\.DS_Store$/];

const PROBE_BYTES = 8192;
const TPL_SUFFIX_RE = /(?:\.tpl)+$/;
const LANGUAGES = new Set(LANG_BY_EXT.values());

export function looksBinary(buf) {
  assert(buf instanceof Uint8Array, `looksBinary probes the bytes its reader produced, got ${typeof buf} — both entry readers hand it Buffer.from(content, "utf8")`);
  const probe = buf.subarray(0, PROBE_BYTES);
  assert(probe.length <= buf.length, `looksBinary read ${probe.length} of the ${buf.length} bytes its reader produced`);
  return probe.includes(0);
}

export function resolveLang(relPath) {
  assert(typeof relPath === "string", `resolveLang reads the gate's target by path, got ${typeof relPath} — callers hand it git's own path names`);
  const rel = relPath.split("\\").join("/");
  const base = basename(rel);
  if (isExcludedPath(rel, base)) return null;
  if (isExcludedSuffix(base)) return null;
  const lang = langOfBase(base);
  assert(lang === null || lang === "dockerfile" || LANGUAGES.has(lang),
    `resolveLang resolved ${JSON.stringify(relPath)} to ${JSON.stringify(lang)} — a path in scope names a language this module scans`);
  return lang;
}

function isExcludedPath(rel, base) {
  assert(typeof rel === "string", `isExcludedPath weighs the gate's target ${JSON.stringify(rel)} against the excluded trees`);
  assert(base === basename(rel), `isExcludedPath weighed the base ${JSON.stringify(base)} against the excluded names for a different path, ${JSON.stringify(rel)}`);
  if (matchesExcludedPrefix(rel)) return true;
  return EXCLUDED_BASENAME.some((re) => re.test(base));
}

function matchesExcludedPrefix(rel) {
  assert(typeof rel === "string", `matchesExcludedPrefix looks for an excluded tree above ${JSON.stringify(rel)}`);
  assert(!rel.includes("\\"), `matchesExcludedPrefix looked for the excluded trees under ${JSON.stringify(rel)} with a separator its caller never normalised`);
  return EXCLUDED_PREFIXES.some((p) => rel === p.replace(/\/$/, "") || rel.startsWith(p));
}

function isExcludedSuffix(base) {
  assert(typeof base === "string", `isExcludedSuffix reads the target's base name ${JSON.stringify(base)} for an excluded extension`);
  assert(base === basename(base), `isExcludedSuffix read the excluded extensions off ${JSON.stringify(base)}, which carries a path the base-name lists never see`);
  const dot = base.lastIndexOf(".");
  if (dot <= 0) return false;
  return EXCLUDED_SUFFIXES.has(base.slice(dot).toLowerCase());
}

function langOfBase(base) {
  assert(typeof base === "string", `langOfBase names the language of the file ${JSON.stringify(base)}`);
  if (/^Dockerfile/i.test(base)) return "dockerfile";
  const name = stripTplSuffix(base);
  const extDot = name.lastIndexOf(".");
  const ext = extDot <= 0 ? "" : name.slice(extDot + 1).toLowerCase();
  const lang = LANG_BY_EXT.get(ext) || null;
  assert(lang === null || LANGUAGES.has(lang), `langOfBase read ${JSON.stringify(base)} as the language ${JSON.stringify(lang)} under the extension ${JSON.stringify(ext)}`);
  return lang;
}

function stripTplSuffix(name) {
  assert(typeof name === "string", `stripTplSuffix unwraps the file name ${JSON.stringify(name)} before its extension is read`);
  const out = name.replace(TPL_SUFFIX_RE, "");
  assert(!out.endsWith(".tpl"), `stripTplSuffix left a template suffix on ${JSON.stringify(name)} and returned ${JSON.stringify(out)}`);
  return out;
}
