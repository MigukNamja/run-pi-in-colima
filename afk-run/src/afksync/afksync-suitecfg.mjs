import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { COVERAGE_CAPTURE_GLOBS } from "./afksync-captureglobs.mjs";
import { RECONCILE_MIN_GIT, SUITE_MIN_BASH, BASH_INSTALL_HINT } from "./afksync-base.mjs";
export { COVERAGE_CAPTURE_GLOBS };

export function parseGitVersion(v) {
  assert(typeof v === "string" || v === null || v === undefined, `the version compared against the floor is ${JSON.stringify(v)}, which is what git printed or nothing at all`);
  const m = String(v ?? "").match(/(\d+)\.(\d+)(?:\.(\d+))?/);
  const parsed = m ? [Number(m[1]), Number(m[2]), Number(m[3] ?? 0)] : null;
  assert(parsed === null || parsed.every((n) => Number.isInteger(n)), `git's version ${JSON.stringify(String(v))} parses to ${JSON.stringify(parsed)}, and a component that is not a number would compare against the floor wrong`);
  return parsed;
}

export function versionAtLeast(v, min = RECONCILE_MIN_GIT) {
  const a = parseGitVersion(v);
  const b = parseGitVersion(min);
  if (!a || !b) return false;
  assert(a.length === 3 && b.length === 3, `git's ${JSON.stringify(a)} is compared component by component against the reconcile floor ${JSON.stringify(b)}`);
  for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return a[i] > b[i];
  assert(a.every((n, i) => n === b[i]), `git's ${JSON.stringify(a)} matched the floor ${JSON.stringify(b)} in every component, so the reconcile merge is allowed`);
  return true;
}

export function bashVersionOf(candidate) {
  assert(typeof candidate === "string" && candidate !== "", `the suite asks ${JSON.stringify(candidate)} for its own version, and a candidate that is not a command answers nothing`);
  let version = "";
  try {
    version = execFileSync(candidate, ["-c", 'printf %s "${BASH_VERSINFO[0]}.${BASH_VERSINFO[1]}"'], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
  } catch {
    version = "";
  }
  assert(version === "" || /^\d+\.\d+$/.test(version), `the candidate ${JSON.stringify(candidate)} answered ${JSON.stringify(version)}; only a bare major.minor reads as a version, anything else reads as no bash at all`);
  return version;
}

function bashCandidates(env) {
  assert(env === undefined || typeof env === "object", `the bash search reads BASHCOV_BASH off ${JSON.stringify(env)}, where a run may pin the interpreter itself`);
  const installed = env?.SUITE_BASH_INSTALLED ?? "/opt/homebrew/bin/bash,/usr/local/bin/bash";
  assert(typeof installed === "string", `the suite reads its installed bash candidates from SUITE_BASH_INSTALLED (${JSON.stringify(installed)}), where only a comma-separated list of paths reads as candidates`);
  const candidates = [env?.BASHCOV_BASH, ...installed.split(","), "bash"].filter(Boolean);
  assert(candidates.length > 0, `the suite has ${candidates.length} bash candidates to try, the last of which is whatever bash is on PATH`);
  return candidates;
}

export function findBash42(env = process.env) {
  assert(env === undefined || typeof env === "object", `the suite searches for a qualifying bash through ${JSON.stringify(env?.BASHCOV_BASH)}, the pinned candidate, before the installed ones`);
  const candidates = [...new Set(bashCandidates(env).filter((candidate) => !candidate.includes("/") || existsSync(candidate)))];
  assert(candidates.length > 0, `the suite has ${JSON.stringify(candidates)} to try, and with none the refusal it returns names no candidate at all`);
  let firstVersion = "";
  for (const candidate of candidates) {
    const version = bashVersionOf(candidate);
    firstVersion ||= version;
    if (version && versionAtLeast(version, SUITE_MIN_BASH)) return { path: candidate, version };
  }
  return { path: null, version: firstVersion };
}

export function suiteBashRefusal(gate, env = process.env) {
  assert(gate === null || gate === undefined || typeof gate === "object", `the suite gate pins its own bashVersion (${JSON.stringify(gate?.bashVersion)}) over the search when the run supplies one`);
  const override = gate?.bashVersion;
  const found = override ? { path: "suiteGate.bashVersion", version: String(override) } : findBash42(env);
  assert(found && typeof found === "object", `the suite found ${JSON.stringify(found?.path)} reporting ${JSON.stringify(found?.version)}, which is what the refusal names when that bash is too old`);
  if (found.path && versionAtLeast(found.version, SUITE_MIN_BASH)) return null;
  const seen = found.version ? ` (the first candidate reports ${found.version})` : "";
  return {
    kind: "capability",
    repair: `the whole-tree gate's suite needs bash ${SUITE_MIN_BASH}+ (BASH_XTRACEFD); no qualifying bash was found${seen}. ${BASH_INSTALL_HINT}. The suite cannot run, so no unverified tree lands.`,
    mergeErr: null,
    detail: `bash too old for the suite gate: ${found.version || "none found"}`,
  };
}

export function defaultSuiteGate(env = process.env) {
  assert(env === undefined || typeof env === "object", `the default whole-tree gate reads its bound from AFK_TEST_TIMEOUT_SECS (${JSON.stringify(env?.AFK_TEST_TIMEOUT_SECS)}), and anything but a positive number falls back to the default`);
  const n = Number.parseInt(env?.AFK_TEST_TIMEOUT_SECS ?? "", 10);
  const gate = {
    gitVersion: null,
    bashVersion: null,
    cacheDeps: true,
    testArgv: ["npm", "run", "verify", "--", "--all", "--strict"],
    captureArgv: ["node", ".github/scripts/suite-guard.mjs", ...COVERAGE_CAPTURE_GLOBS],
    convertArgv: ["node", "harness/lib/v8tolcov.mjs", "--v8", "coverage/v8", "--out", "coverage", "--min-files", "40", "--strict"],
    timeoutSecs: Number.isFinite(n) && n > 0 ? n : 900,
  };
  assert(gate.timeoutSecs > 0 && gate.testArgv.length > 0, `the default whole-tree gate runs ${JSON.stringify(gate.testArgv)} under a ${JSON.stringify(gate.timeoutSecs)}s bound, and a gate that cannot run is a gate that refuses`);
  return gate;
}

export function suitePassPath(root) {
  assert(typeof root === "string" && root !== "", `the suite records its pass under ${JSON.stringify(root)}, the tree that ran it`);
  const path = join(root, ".sandcastle", "last-suite-pass.json");
  assert(path === join(root, ".sandcastle", "last-suite-pass.json") && path !== root, `the recorded pass lives at ${JSON.stringify(path)}, inside that tree's own .sandcastle and never over a file the tree owns`);
  return path;
}

export function readSuitePass(root) {
  assert(typeof root === "string" && root !== "", `the recorded pass is read from ${JSON.stringify(suitePassPath(root))}, which is trusted only for the tree that wrote it`);
  let rec = null;
  try {
    rec = JSON.parse(readFileSync(suitePassPath(root), "utf8"));
  } catch {
    rec = null;
  }
  const pass = rec && typeof rec === "object" ? rec : null;
  assert(pass === rec || pass === null, `the record at ${JSON.stringify(suitePassPath(root))} reads back as ${JSON.stringify(pass)}: a parsed record is handed through untouched, and an absent, corrupt or non-record file is reported as no pass`);
  return pass;
}

export function writeSuitePass(root, rec) {
  assert(typeof root === "string" && root !== "", `the suite writes its pass record under ${JSON.stringify(root)}, and a pass recorded elsewhere is never reused`);
  mkdirSync(join(root, ".sandcastle"), { recursive: true });
  const tmp = `${suitePassPath(root)}.${process.pid}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(rec, null, 2)}\n`);
  renameSync(tmp, suitePassPath(root));
  assert(existsSync(suitePassPath(root)), `the record at ${JSON.stringify(suitePassPath(root))} is in place after the rename, so a reader never sees the half-written temporary`);
}

export function suiteGateMisconfigRefusal(gate) {
  assert(gate === null || gate === undefined || typeof gate === "object", `the whole-tree gate arrived with the test command ${JSON.stringify(gate?.testArgv)}, and a gate with no command cannot test the tree`);
  if (Array.isArray(gate.testArgv) && gate.testArgv.length > 0) return null;
  assert(gate?.testArgv === undefined || gate.testArgv.length === 0, `the suite gate carries no test command (${JSON.stringify(gate?.testArgv)}), which is exactly the misconfiguration this refusal names`);
  return {
    kind: "suite",
    repair: "the whole-tree gate is misconfigured (no test command) — the tree cannot be tested host-side, so nothing lands (fail closed: no untested tree ever lands).",
    mergeErr: null,
    detail: "suite gate misconfigured",
  };
}
