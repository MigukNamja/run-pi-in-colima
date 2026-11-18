/**
 * lang.mjs — the comment gate's single owner for language resolution and
 * gate scope: the extension map, the exclusion lists, `resolveLang`, and the
 * binary-content probe. The hook, the CI workflow, and `scope` mode all read
 * the language through here; nothing else re-derives the list (the #152
 * one-list lesson).
 */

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

export function looksBinary(buf) {
  const probe = buf.subarray(0, 8192);
  return probe.includes(0);
}

export function resolveLang(relPath) {
  const rel = relPath.split("\\").join("/");
  const base = basename(rel);
  if (isExcludedPath(rel, base)) return null;
  if (isExcludedSuffix(base)) return null;
  return langOfBase(base);
}

function isExcludedPath(rel, base) {
  if (matchesExcludedPrefix(rel)) return true;
  return EXCLUDED_BASENAME.some((re) => re.test(base));
}

function matchesExcludedPrefix(rel) {
  return EXCLUDED_PREFIXES.some((p) => rel === p.replace(/\/$/, "") || rel.startsWith(p));
}

function isExcludedSuffix(base) {
  const dot = base.lastIndexOf(".");
  if (dot <= 0) return false;
  return EXCLUDED_SUFFIXES.has(base.slice(dot).toLowerCase());
}

function langOfBase(base) {
  if (/^Dockerfile/i.test(base)) return "dockerfile";
  const name = stripTplSuffix(base);
  const extDot = name.lastIndexOf(".");
  if (extDot <= 0) return null;
  return LANG_BY_EXT.get(name.slice(extDot + 1).toLowerCase()) || null;
}

function stripTplSuffix(name) {
  let n = name;
  while (n.endsWith(".tpl")) n = n.slice(0, -4);
  return n;
}
