/**
 * scan.mjs — the scanner registry: maps a resolved language to its lexer and
 * reduces all spans to the banned class (`kind === "comment"`). Kept kinds —
 * doc, shebang, directive — are dropped here, so findings and fix mode never
 * re-derive what "banned" means.
 */

import { scanJs } from "./scan-js.mjs";
import { scanSh } from "./scan-sh.mjs";
import { scanAwk } from "./scan-awk.mjs";
import { scanYaml } from "./scan-yaml.mjs";
import { scanDockerfile } from "./scan-dockerfile.mjs";
import { scanPy } from "./scan-py.mjs";

const SCANNERS = { js: scanJs, sh: scanSh, awk: scanAwk, yaml: scanYaml, dockerfile: scanDockerfile };

export function scanText(text, lang) {
  if (lang === "py") return scanPy(text);
  return SCANNERS[lang](text);
}

export function bannedSpans(text, lang) {
  return bannedSpansFrom(scanText(text, lang));
}

export function bannedSpansFrom(spans) {
  return spans.filter((s) => s.kind === "comment");
}
