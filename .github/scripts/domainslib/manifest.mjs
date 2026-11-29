import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

export const MANIFEST = "domains.json";

export const PUSH_HARNESS_TRIGGERS = [
  "harness/lib/",
  ".github/scripts/domains.mjs",
  ".github/scripts/suite-guard.mjs",
  ".github/scripts/suite-log-verdict.sh",
  ".github/scripts/suite-heartbeat.mjs",
];

export const SCOPED_BASELINES = {
  ".filelength-baseline.json": ["scanners"],
};

export function fail(message) {
  process.stderr.write(`domains: ${message}\n`);
  process.exit(1);
}

export function git(root, args) {
  return spawnSync("git", args, { cwd: root, encoding: "utf8" });
}

export function readManifest(root) {
  const path = join(root, MANIFEST);
  if (!existsSync(path)) fail(`${MANIFEST} is missing at ${root} — the map is what makes scoping safe`);
  let manifest;
  try {
    manifest = JSON.parse(readFileSync(path, "utf8"));
  } catch (e) {
    fail(`${MANIFEST} does not parse (${e.message})`);
  }
  if (!Array.isArray(manifest.domains) || manifest.domains.length === 0) fail(`${MANIFEST} declares no domains`);
  if (!Array.isArray(manifest.globalTriggers)) fail(`${MANIFEST} declares no globalTriggers`);
  if (!Array.isArray(manifest.contractSuites) || manifest.contractSuites.length === 0) {
    fail(`${MANIFEST} declares no contractSuites — the always-run group is what a domain-only run still verifies`);
  }
  return manifest;
}

export function matches(prefix, path) {
  return path === prefix || path.startsWith(prefix.endsWith("/") ? prefix : `${prefix}/`);
}

export function contractCommand(manifest) {
  return `node --test ${manifest.contractSuites.map((s) => JSON.stringify(s.path)).join(" ")}`;
}
