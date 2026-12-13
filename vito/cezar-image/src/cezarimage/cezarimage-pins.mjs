import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { CezarImageError } from "./cezarimage-shared.mjs";

export const PIN_NAMES = ["PI_CLI_PKG", "WEB_ACCESS_PKG", "GITLEAKS_VERSION", "GITLEAKS_SHA256_X64", "GITLEAKS_SHA256_ARM64", "RW_VERSION", "NPM_VERSION", "MARKDOWN_VERSION"];

export const TOOL_COLUMNS = ["name", "kind", "version", "tag", "repo", "asset", "binpath", "sha_x64", "sha_arm64", "check"];

const READ_SCRIPT = [
  'cd "$1"',
  ". bin/lib/gitleakspin.sh",
  ". bin/lib/repowisepin.sh",
  ". bin/lib/image/pimirror.sh",
  ". bin/lib/npmpin.sh",
  ". bin/lib/markdownpin.sh",
  'printf "PI_CLI_PKG=%s\\n" "$(pimirror_cli_pkg 2>/dev/null)"',
  'printf "WEB_ACCESS_PKG=pi-web-access@%s\\n" "$(pimirror_pkg_version pi-web-access | grep . || echo 0.48.0)"',
  'printf "GITLEAKS_VERSION=%s\\n" "$GITLEAKS_VERSION"',
  'printf "GITLEAKS_SHA256_X64=%s\\n" "$GITLEAKS_SHA256_X64"',
  'printf "GITLEAKS_SHA256_ARM64=%s\\n" "$GITLEAKS_SHA256_ARM64"',
  'printf "RW_VERSION=%s\\n" "$(repowise_pin)"',
  'printf "NPM_VERSION=%s\\n" "$NPM_VERSION"',
  'printf "MARKDOWN_VERSION=%s\\n" "$MARKDOWN_VERSION"',
].join("\n");

export function parsePins(text) {
  assert(typeof text === "string", `parsePins reads ${typeof text}, and the pin script answers newline-separated KEY=value lines as text`);
  const pins = {};
  for (const line of text.split("\n")) {
    const m = /^([A-Z0-9_]+)=(.*)$/.exec(line);
    if (m) pins[m[1]] = m[2].trim();
  }
  assert(Object.keys(pins).every((k) => /^[A-Z0-9_]+$/.test(k)), `parsePins kept key ${JSON.stringify(Object.keys(pins))}, and a key that escaped the KEY=value match would hide a pin requirePins looks for`);
  return pins;
}

export function requirePins(pins) {
  assert(typeof pins === "object", `requirePins validates ${typeof pins}, and buildArgs hands it the pins object the pin script produced or readPins resolved`);
  for (const name of PIN_NAMES) {
    if (!pins[name]) throw new CezarImageError(`refusing to build: pin ${name} is empty`);
  }
  if (!/^@[^/@]+\/[^@]+@\d/.test(pins.PI_CLI_PKG)) {
    throw new CezarImageError(`refusing to build: PI_CLI_PKG must pin a version, got ${JSON.stringify(pins.PI_CLI_PKG)}`);
  }
  if (!/^pi-web-access@\d+\.\d+\.\d+$/.test(pins.WEB_ACCESS_PKG)) {
    throw new CezarImageError(`refusing to build: WEB_ACCESS_PKG must pin a version, got ${JSON.stringify(pins.WEB_ACCESS_PKG)}`);
  }
  for (const name of ["NPM_VERSION", "MARKDOWN_VERSION"]) {
    const pin = pins[name];
    if (!/^\d+\.\d+\.\d+$/.test(pin)) {
      throw new CezarImageError(`refusing to build: ${name} must be MAJOR.MINOR.PATCH, got ${JSON.stringify(pin)}`);
    }
  }
  assert(PIN_NAMES.every((name) => typeof pins[name] === "string" && pins[name].length > 0), `requirePins accepted pins ${JSON.stringify(pins)} with a non-string or empty value, so an empty-pin check above let a blank through`);
  return pins;
}

export function readPins({ repoRoot, run }) {
  assert(typeof run === "function", `readPins runs ${typeof run}, and every caller hands it the sh wrapper that executes the pin script in the fork tree`);
  assert(typeof repoRoot === "string", `readPins reads ${typeof repoRoot} as the fork tree, and the pin script cd's into it before sourcing the pin libraries`);
  return requirePins(parsePins(run("bash", ["-c", READ_SCRIPT, "bash", repoRoot])));
}

export function parseTools(text) {
  assert(typeof text === "string", `parseTools reads ${typeof text}, and tools.list arrives as text whose pipe-separated rows the caller splits`);
  const rows = [];
  for (const line of text.split("\n")) {
    if (/^\s*(#|$)/.test(line)) continue;
    const f = line.split("|");
    if (f.length !== TOOL_COLUMNS.length) {
      throw new CezarImageError(`refusing to build: tools.list row ${JSON.stringify(line)} has ${f.length} fields, want ${TOOL_COLUMNS.length}`);
    }
    const row = {};
    TOOL_COLUMNS.forEach((c, i) => { row[c] = f[i]; });
    rows.push(row);
  }
  assert(rows.every((row) => TOOL_COLUMNS.every((c) => typeof row[c] === "string")), `parseTools produced ${JSON.stringify(rows)}, and a field missing from a row would leave a column undefined the row rules then reject`);
  return rows;
}

function requireEnvPinnedRow(r) {
  assert(typeof r === "object", `requireEnvPinnedRow validates ${typeof r}, and requireTools hands it the parsed tools.list row whose version column names an env var`);
  assert(typeof r.version === "string", `requireEnvPinnedRow reads version ${typeof r.version}, and the env-var-name check above only fires on the string tools.list carried`);
  if (!/^[A-Z][A-Z0-9_]*$/.test(r.version)) {
    throw new CezarImageError(`refusing to build: ${r.name} version must be an env var name, got ${JSON.stringify(r.version)}`);
  }
}

function requireAptRow(r) {
  assert(typeof r === "object", `requireAptRow validates ${typeof r}, and requireTools hands it the parsed tools.list row whose asset column names the apt package`);
  assert(typeof r.name === "string", `requireAptRow reads name ${typeof r.name}, and the refusal message quotes the row name when the package is missing`);
  if (!r.asset || r.asset === "-") throw new CezarImageError(`refusing to build: ${r.name} apt row carries no package name`);
}

const ROW_RULES = {
  apt: requireAptRow,
  release: requireReleaseRow,
  binary: requireBinaryRow,
  custom: requireEnvPinnedRow,
  external: requireEnvPinnedRow,
};

export const TOOL_KINDS = Object.keys(ROW_RULES);

export function requireTools(rows) {
  assert(Array.isArray(rows), `requireTools validates ${typeof rows}, and readTools hands it the rows parseTools built from tools.list`);
  for (const r of rows) {
    if (!r.name) throw new CezarImageError("refusing to build: tools.list row without a name");
    const rule = ROW_RULES[r.kind];
    if (!rule) throw new CezarImageError(`refusing to build: ${r.name} has unknown kind ${r.kind}`);
    rule(r);
  }
  assert(rows.every((r) => ROW_RULES[r.kind] !== undefined), `requireTools accepted row ${JSON.stringify(rows)}, and a row with a kind no rule covers would ship unvalidated into the Dockerfile`);
  return rows;
}

const ARCHIVE_ASSET = /\.(tar|tgz|txz|tbz2|gz|xz|zst|bz2|zip|7z)$/i;

function requireBinaryRow(r) {
  assert(typeof r === "object", `requireBinaryRow validates ${typeof r}, and requireTools hands it the parsed tools.list row for a single-file asset`);
  assert(typeof r.version === "string", `requireBinaryRow reads version ${typeof r.version}, and the exact-version check above only fires on the string tools.list carried`);
  if (!/^\d+\.\d+\.\d+$/.test(r.version)) {
    throw new CezarImageError(`refusing to build: ${r.name} must pin an exact version, got ${JSON.stringify(r.version)}`);
  }
  if (!/^[\w.-]+\/[\w.-]+$/.test(r.repo) || !r.tag || r.tag === "-") {
    throw new CezarImageError(`refusing to build: ${r.name} needs a repo and a release tag`);
  }
  for (const k of ["sha_x64", "sha_arm64"]) {
    if (!/^[0-9a-f]{64}$/.test(r[k])) throw new CezarImageError(`refusing to build: ${r.name} is missing a 64-hex ${k}`);
  }
  if (!r.asset.includes("{arch}")) {
    throw new CezarImageError(`refusing to build: ${r.name} asset must carry {arch}, got ${JSON.stringify(r.asset)}`);
  }
  if (ARCHIVE_ASSET.test(r.asset)) {
    throw new CezarImageError(`refusing to build: ${r.name} is a single-file row, so its asset must not be an archive, got ${JSON.stringify(r.asset)}`);
  }
  if (r.binpath !== "-") {
    throw new CezarImageError(`refusing to build: ${r.name} is a single-file asset, so its binpath column must be -, got ${JSON.stringify(r.binpath)}`);
  }
}

function requireReleaseRow(r) {
  assert(typeof r === "object", `requireReleaseRow validates ${typeof r}, and requireTools hands it the parsed tools.list row for a release asset`);
  assert(typeof r.version === "string", `requireReleaseRow reads version ${typeof r.version}, and the exact-version check above only fires on the string tools.list carried`);
  if (!/^\d+\.\d+\.\d+$/.test(r.version)) {
    throw new CezarImageError(`refusing to build: ${r.name} must pin an exact version, got ${JSON.stringify(r.version)}`);
  }
  if (!/^[\w.-]+\/[\w.-]+$/.test(r.repo) || !r.tag || r.tag === "-") {
    throw new CezarImageError(`refusing to build: ${r.name} needs a repo and a release tag`);
  }
  for (const k of ["sha_x64", "sha_arm64"]) {
    if (!/^[0-9a-f]{64}$/.test(r[k])) throw new CezarImageError(`refusing to build: ${r.name} is missing a 64-hex ${k}`);
  }
  for (const k of ["asset", "binpath"]) {
    if (!r[k].includes("{v}") || !r[k].includes("{arch}")) {
      throw new CezarImageError(`refusing to build: ${r.name} ${k} must carry {v} and {arch}`);
    }
  }
}

export function readTools({ repoRoot }) {
  assert(typeof repoRoot === "string", `readTools reads ${typeof repoRoot}, and join(repoRoot, "vito/cezar/lib/tools.list") needs the repo root string`);
  const rows = requireTools(parseTools(readFileSync(join(repoRoot, "vito/cezar/lib/tools.list"), "utf8")));
  assert(rows.every((r) => typeof r.name === "string" && r.name.length > 0), `readTools loaded ${JSON.stringify(rows)}, and a nameless row would collide with the nameless-row refusal requireTools enforces`);
  return rows;
}
