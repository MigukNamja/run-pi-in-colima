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

export const SHELL_BY_PATH = new Set([
  ".githooks/commit-msg",
  ".githooks/post-checkout",
  ".githooks/prepare-commit-msg",
  ".githooks/pre-commit",
  ".githooks/pre-merge-commit",
  ".githooks/pre-push",
  "bin/lib/gitshim/git",
]);

const PROBE_BYTES = 8192;
const TPL_SUFFIX_RE = /(?:\.tpl)+$/;
const LANGUAGES = new Set(LANG_BY_EXT.values());

export function namesAsShellScript(relPath) {
  assert(typeof relPath === "string", `the script was named by path, got ${typeof relPath} — every caller hands resolveLang a git path name`);
  const answer = SHELL_BY_PATH.has(relPath.split("\\").join("/"));
  assert(typeof answer === "boolean", `the path table answered ${JSON.stringify(answer)} for ${JSON.stringify(relPath)}, not a boolean — resolveLang branches on this and a truthy non-boolean would put the file in scope with no language to scan it under`);
  return answer;
}

const EXCLUSION_REASONS = new Set(["excluded-path", "excluded-suffix"]);

export function exclusionReason(relPath) {
  assert(typeof relPath === "string", `the exclusion was asked for a path, got ${typeof relPath} — callers hand it the forward-slash path resolveLang normalised`);
  const rel = relPath.split("\\").join("/");
  const base = basename(rel);
  let reason = null;
  if (isExcludedPath(rel, base)) reason = "excluded-path";
  else if (isExcludedSuffix(base)) reason = "excluded-suffix";
  assert(reason === null || EXCLUSION_REASONS.has(reason), `the exclusion answered ${JSON.stringify(reason)} for ${JSON.stringify(relPath)}, a reason outside ${[...EXCLUSION_REASONS].join("/")} — a caller branching on it would read an unlisted reason as "not excluded"`);
  return reason;
}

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
  if (namesAsShellScript(rel)) return "sh";
  const lang = langOfBase(base);
  assert(lang === null || lang === "dockerfile" || LANGUAGES.has(lang),
    `resolveLang resolved ${JSON.stringify(relPath)} to ${JSON.stringify(lang)}, a language outside the ones this module scans — LANG_BY_EXT maps that extension to a language LANGUAGES does not carry, so drop the extension or add the language`);
  return lang;
}

function isExcludedPath(rel, base) {
  assert(typeof rel === "string", `isExcludedPath was handed ${JSON.stringify(rel)}, not a path string, as the gate's target — resolveLang passes the forward-slash path it normalised`);
  assert(base === basename(rel), `isExcludedPath weighed the base ${JSON.stringify(base)} against the excluded names for a different path, ${JSON.stringify(rel)}`);
  if (matchesExcludedPrefix(rel)) return true;
  return EXCLUDED_BASENAME.some((re) => re.test(base));
}

function matchesExcludedPrefix(rel) {
  assert(typeof rel === "string", `matchesExcludedPrefix was handed ${JSON.stringify(rel)}, not a path string, to look for an excluded tree above — isExcludedPath passes the path resolveLang normalised`);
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
  assert(typeof base === "string", `langOfBase was handed ${JSON.stringify(base)}, not a file-name string, to name the language of — resolveLang passes the base name it read off the path`);
  if (/^Dockerfile/i.test(base)) return "dockerfile";
  const name = stripTplSuffix(base);
  const extDot = name.lastIndexOf(".");
  const ext = extDot <= 0 ? "" : name.slice(extDot + 1).toLowerCase();
  const lang = LANG_BY_EXT.get(ext) || null;
  assert(lang === null || LANGUAGES.has(lang), `langOfBase read ${JSON.stringify(base)} as the language ${JSON.stringify(lang)} under the extension ${JSON.stringify(ext)}`);
  return lang;
}

function stripTplSuffix(name) {
  assert(typeof name === "string", `stripTplSuffix was handed ${JSON.stringify(name)}, not a file-name string, before its extension was read — langOfBase passes the base name it resolved`);
  const out = name.replace(TPL_SUFFIX_RE, "");
  assert(!out.endsWith(".tpl"), `stripTplSuffix returned ${JSON.stringify(out)} for ${JSON.stringify(name)}, and it still ends in .tpl although TPL_SUFFIX_RE strips every trailing run of them — the pattern and this check disagree`);
  return out;
}
