/**
 * scan.mjs — the scanner registry: maps a resolved language to its lexer and
 * reduces all spans to the banned class (`kind === "comment"`). Kept kinds —
 * doc, shebang, directive — are dropped here, so findings and fix mode never
 * re-derive what "banned" means.
 */

import assert from "node:assert/strict";
import { scanJs } from "./scan-js.mjs";
import { scanSh } from "./scan-sh.mjs";
import { scanAwk } from "./scan-awk.mjs";
import { scanYaml } from "./scan-yaml.mjs";
import { scanDockerfile } from "./scan-dockerfile.mjs";
import { scanPy } from "./scan-py.mjs";

const SCANNERS = { js: scanJs, sh: scanSh, awk: scanAwk, yaml: scanYaml, dockerfile: scanDockerfile };

export function scanText(text, lang) {
  assert(typeof text === "string", `the file text arrived as ${typeof text}, not a string — findings hands the lexer the content it read off the entry`);
  assert(lang === "py" || typeof SCANNERS[lang] === "function", `the resolved language ${JSON.stringify(lang)} has no lexer — every language resolveLang answers is python or a member of the SCANNERS registry`);
  if (lang === "py") return scanPy(text);
  return SCANNERS[lang](text);
}

export function bannedSpans(text, lang) {
  assert(typeof text === "string", `the banned spans were reduced from ${typeof text}, not a string — callers hand it the file text as they read it`);
  assert(typeof lang === "string" && lang !== "", `the banned spans were reduced for the language ${JSON.stringify(lang)} — findings passes resolveLang's answer for the entry`);
  return bannedSpansFrom(scanText(text, lang));
}

export function bannedSpansFrom(spans) {
  assert(Array.isArray(spans), `the banned spans were reduced from ${typeof spans}, not a list — callers hand it the span list a lexer answered`);
  const banned = spans.filter((s) => s.kind === "comment");
  assert(banned.every((s) => Number.isInteger(s.start) && Number.isInteger(s.end) && s.end >= s.start), `a kept comment span lost its offsets — findings clips the file text over start and end`);
  return banned;
}
