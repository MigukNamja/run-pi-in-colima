import assert from "node:assert/strict";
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
  assert(
    typeof message === "string",
    `fail prints the reason it exits on, and ${JSON.stringify(message)} is not one — the run would stop with "domains: [object Object]" and no explanation of what refused`,
  );
  assert(
    message !== "",
    `fail is how a refusal reaches the log, and an empty reason would exit 1 with a blank line — the caller could not tell a refusal from a crash`,
  );
  process.stderr.write(`domains: ${message}\n`);
  process.exit(1);
}

export function git(root, args) {
  assert(
    typeof root === "string" && root !== "",
    `git runs ${args[0]} in ${JSON.stringify(root)}, and an empty cwd silently inherits this process's directory — the map would be read from whichever repo the caller happened to be in`,
  );
  assert(
    Array.isArray(args) && args.length > 0,
    `git was asked to run with ${typeof args} arguments; spawnSync would invoke git with no subcommand, whose usage output reads as a failed read rather than a missing argument`,
  );
  const r = spawnSync("git", args, { cwd: root, encoding: "utf8" });
  assert(
    typeof r.stdout === "string" && typeof r.stderr === "string",
    `git ${args[0]} in ${root} left both streams undefined, which is how spawnSync reports a program it could not start; the callers read stderr.trim() to explain the refusal and would throw instead`,
  );
  return r;
}

export function readManifest(root) {
  assert(
    typeof root === "string" && root !== "",
    `readManifest joins ${JSON.stringify(root)} with ${MANIFEST}; an empty root resolves to the caller's own directory, so a stray domains.json there would scope the diff against the wrong tree`,
  );
  const path = join(root, MANIFEST);
  if (!existsSync(path)) fail(`${MANIFEST} is missing at ${root} — the map is what makes scoping safe`);
  let manifest;
  try {
    manifest = JSON.parse(readFileSync(path, "utf8"));
  } catch (e) {
    fail(`${MANIFEST} does not parse (${e.message})`);
  }
  assert(
    typeof manifest === "object" && manifest !== null,
    `${MANIFEST} parsed to ${JSON.stringify(manifest)} rather than an object; reading .domains off it would throw a TypeError instead of reporting the malformed map`,
  );
  if (!Array.isArray(manifest.domains) || manifest.domains.length === 0) fail(`${MANIFEST} declares no domains`);
  if (!Array.isArray(manifest.globalTriggers)) fail(`${MANIFEST} declares no globalTriggers`);
  if (!Array.isArray(manifest.contractSuites) || manifest.contractSuites.length === 0) {
    fail(`${MANIFEST} declares no contractSuites — the always-run group is what a domain-only run still verifies`);
  }
  return manifest;
}

export function matches(prefix, path) {
  assert(
    typeof prefix === "string" && prefix !== "",
    `matches asks whether ${JSON.stringify(path)} sits under ${JSON.stringify(prefix)}; an empty prefix tests "${path}".startsWith("/"), so a domain row left blank would own nothing and its diff would scope to no suite`,
  );
  assert(
    typeof path === "string",
    `matches compares ${typeof path} against a domain row; a non-string path would read as no owner at all and the file would fall through to the unclassified refusal`,
  );
  return path === prefix || path.startsWith(prefix.endsWith("/") ? prefix : `${prefix}/`);
}

export function contractCommand(manifest) {
  assert(
    Array.isArray(manifest.contractSuites) && manifest.contractSuites.length > 0,
    `contractCommand runs the group readManifest() refuses an empty map over; it was handed ${manifest?.contractSuites === undefined ? "no" : typeof manifest.contractSuites} contractSuites, so the always-run group would be an empty command`,
  );
  const command = `node --test ${manifest.contractSuites.map((s) => JSON.stringify(s.path)).join(" ")}`;
  assert(
    manifest.contractSuites.every((s) => typeof s?.path === "string" && s.path !== ""),
    `contractCommand is what a human reruns by hand, and one of the ${manifest.contractSuites.length} contract suites carries no path — the group would run a literal "" as a test file and refuse the run`, 
  );
  return command;
}
