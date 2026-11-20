import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { RECONCILE_MIN_GIT, SUITE_MIN_BASH, BASH_INSTALL_HINT } from "./afksync-base.mjs";

export function parseGitVersion(v) {
  const m = String(v ?? "").match(/(\d+)\.(\d+)(?:\.(\d+))?/);
  return m ? [Number(m[1]), Number(m[2]), Number(m[3] ?? 0)] : null;
}

export function versionAtLeast(v, min = RECONCILE_MIN_GIT) {
  const a = parseGitVersion(v);
  const b = parseGitVersion(min);
  if (!a || !b) return false;
  for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return a[i] > b[i];
  return true;
}

export function bashVersionOf(candidate) {
  try {
    return execFileSync(candidate, ["-c", 'printf %s "${BASH_VERSINFO[0]}.${BASH_VERSINFO[1]}"'], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
  } catch {
    return "";
  }
}

export function findBash42(env = process.env) {
  const candidates = [env?.BASHCOV_BASH, "/opt/homebrew/bin/bash", "/usr/local/bin/bash", "bash"].filter(Boolean);
  let firstVersion = "";
  for (const candidate of candidates) {
    if (candidate.includes("/") && !existsSync(candidate)) continue;
    const version = bashVersionOf(candidate);
    if (!firstVersion && version) firstVersion = version;
    if (version && versionAtLeast(version, SUITE_MIN_BASH)) return { path: candidate, version };
  }
  return { path: null, version: firstVersion };
}

export function suiteBashRefusal(gate, env = process.env) {
  const override = gate?.bashVersion;
  const found = override ? { path: "suiteGate.bashVersion", version: String(override) } : findBash42(env);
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
  const n = Number.parseInt(env?.AFK_TEST_TIMEOUT_SECS ?? "", 10);
  return {
    gitVersion: null,
    bashVersion: null,
    installArgv: ["bash", [resolve(import.meta.dirname, "..", "..", "bin", "lib", "safeinstall.sh"), resolve(import.meta.dirname, "..", "..", "..", "bin", "lib", "safeinstall.sh")].find(existsSync) ?? "bin/lib/safeinstall.sh", "host", "ci", "--no-audit", "--no-fund", "--loglevel=error"],
    testArgv: ["npm", "run", "verify", "--", "--all", "--strict"],
    captureArgv: ["node", ".github/scripts/suite-guard.mjs", ...COVERAGE_CAPTURE_GLOBS],
    convertArgv: ["node", "harness/lib/v8tolcov.mjs", "--v8", "coverage/v8", "--out", "coverage", "--min-files", "40", "--strict"],
    timeoutSecs: Number.isFinite(n) && n > 0 ? n : 600,
  };
}

/**
 * The suite globs whose node --test execution produces the boundary's only V8
 * capture (#654): the same nine node-globs the coverage script in
 * package.json runs, mirrored here so a glob change that loses one side fails
 * afk-run/test/diffcov.test.mjs's drift pin instead of silently unmeasuring a
 * domain.
 */

export const COVERAGE_CAPTURE_GLOBS = [
  "test/**/*.test.mjs", "payload/**/*.test.mjs", "guards/**/*.test.mjs", ".github/scripts/test/**/*.test.mjs", "bin/test/**/*.test.mjs", "bin/lib/ccnscanlib/test/**/*.test.mjs", "bin/lib/tpl/test/**/*.test.mjs", "bin/lib/test/**/*.test.mjs",
  "credential-proxy/test/**/*.test.mjs",
  "afk-run/test/**/*.test.mjs",
  "herdr/test/**/*.test.mjs",
  "tui-run/test/**/*.test.mjs",
  "vmguard/test/**/*.test.mjs",
  "comment-gate/test/**/*.test.mjs",
  "vito/orchestrator/test/**/*.test.mjs",
  "vito/back-end/test/**/*.test.mjs",
];

export function suitePassPath(root) {
  return join(root, ".sandcastle", "last-suite-pass.json");
}

export function readSuitePass(root) {
  try {
    const rec = JSON.parse(readFileSync(suitePassPath(root), "utf8"));
    return rec && typeof rec === "object" ? rec : null;
  } catch {
    return null;
  }
}

export function writeSuitePass(root, rec) {
  mkdirSync(join(root, ".sandcastle"), { recursive: true });
  const tmp = `${suitePassPath(root)}.${process.pid}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(rec, null, 2)}\n`);
  renameSync(tmp, suitePassPath(root));
}

export function suiteGateMisconfigRefusal(gate) {
  if (Array.isArray(gate.testArgv) && gate.testArgv.length > 0) return null;
  return {
    kind: "suite",
    repair: "the whole-tree gate is misconfigured (no test command) — the tree cannot be tested host-side, so nothing lands (fail closed: no untested tree ever lands).",
    mergeErr: null,
    detail: "suite gate misconfigured",
  };
}
