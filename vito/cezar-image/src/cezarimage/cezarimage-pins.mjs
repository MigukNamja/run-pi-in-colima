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
  const pins = {};
  for (const line of text.split("\n")) {
    const m = /^([A-Z0-9_]+)=(.*)$/.exec(line);
    if (m) pins[m[1]] = m[2].trim();
  }
  return pins;
}

export function requirePins(pins) {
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
  return pins;
}

export function readPins({ repoRoot, run }) {
  return requirePins(parsePins(run("bash", ["-c", READ_SCRIPT, "bash", repoRoot])));
}

export function parseTools(text) {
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
  return rows;
}

function requireEnvPinnedRow(r) {
  if (!/^[A-Z][A-Z0-9_]*$/.test(r.version)) {
    throw new CezarImageError(`refusing to build: ${r.name} version must be an env var name, got ${JSON.stringify(r.version)}`);
  }
}

function requireAptRow(r) {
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
  for (const r of rows) {
    if (!r.name) throw new CezarImageError("refusing to build: tools.list row without a name");
    const rule = ROW_RULES[r.kind];
    if (!rule) throw new CezarImageError(`refusing to build: ${r.name} has unknown kind ${r.kind}`);
    rule(r);
  }
  return rows;
}

const ARCHIVE_ASSET = /\.(tar|tgz|txz|tbz2|gz|xz|zst|bz2|zip|7z)$/i;

function requireBinaryRow(r) {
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
  return requireTools(parseTools(readFileSync(join(repoRoot, "vito/cezar/lib/tools.list"), "utf8")));
}
