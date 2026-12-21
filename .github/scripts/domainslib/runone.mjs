import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { appendFileSync } from "node:fs";
import { join } from "node:path";
import { startSuiteHeartbeat } from "../suite-heartbeat.mjs";
import { renderSuiteCommand } from "../suite-guard.mjs";
import { superviseSuiteChild } from "./child.mjs";
import { hostPrint } from "./hostprint.mjs";
import { openSuiteLog } from "./suitelog.mjs";
import {
  DEFAULT_DOMAIN_DRAIN_SECS,
  DEFAULT_DOMAIN_TIMEOUT_SECS,
  DEFAULT_HARD_CEILING_SECS,
  DEFAULT_PROGRESS_WINDOW_SECS,
} from "../suite-timing.mjs";

const VERDICT = join(import.meta.dirname, "..", "suite-log-verdict.sh");

export { DEFAULT_PROGRESS_WINDOW_SECS };

function positiveSecs(env, key, fallback) {
  const raw = Number(env?.[key]);
  const secs = Number.isFinite(raw) && raw > 0 ? raw : fallback;
  assert(Number.isFinite(fallback) && fallback > 0, `${key} falls back to ${fallback}s when the knob says nothing usable, and a default that is not positive hands the ladder a deadline that has already passed`);
  assert(Number.isFinite(secs) && secs > 0, `${key} reads ${JSON.stringify(env?.[key]) ?? "nothing"} and settles on ${secs}s; a non-finite value would reach setTimeout as NaN and fire the timer at once`);
  return secs;
}

export function domainTimeoutSecs(env = process.env) {
  const secs = positiveSecs(env, "VERIFY_DOMAIN_TIMEOUT_SECS", DEFAULT_DOMAIN_TIMEOUT_SECS);
  assert(typeof env === "object" && env !== null, `VERIFY_DOMAIN_TIMEOUT_SECS is read off ${typeof env}, and an environment that is not an object carries no knob at all — a value an operator set is ignored and the domain runs on the built-in default`);
  assert(Number.isFinite(secs) && secs > 0, `the deadline the ladder in superviseSuiteChild kills the domain at comes out of VERIFY_DOMAIN_TIMEOUT_SECS as ${secs}s, and a non-finite deadline reaches setTimeout as NaN, and the domain is killed before it writes its first line`); return secs;
}
export function domainDrainSecs(env = process.env) {
  const secs = positiveSecs(env, "VERIFY_DOMAIN_DRAIN_SECS", DEFAULT_DOMAIN_DRAIN_SECS);
  assert(typeof env === "object" && env !== null, `VERIFY_DOMAIN_DRAIN_SECS is read off ${typeof env}, and an environment that is not an object carries no knob at all — a value an operator set is ignored and the domain runs on the built-in default`);
  assert(Number.isFinite(secs) && secs > 0, `the window the runner waits for a descendant that still holds the domain's stdio comes out of VERIFY_DOMAIN_DRAIN_SECS as ${secs}s, and a non-positive window would finish the domain before that descendant is given up on`); return secs;
}
export function domainProgressWindowSecs(env = process.env) {
  const secs = positiveSecs(env, "CEZAR_DOMAIN_PROGRESS_WINDOW_SECS", DEFAULT_PROGRESS_WINDOW_SECS);
  assert(typeof env === "object" && env !== null, `CEZAR_DOMAIN_PROGRESS_WINDOW_SECS is read off ${typeof env}, and an environment that is not an object carries no knob at all — a value an operator set is ignored and the domain runs on the built-in default`);
  assert(Number.isFinite(secs) && secs > 0, `the quiet window after which a domain with no output and no CPU is called hung comes out of CEZAR_DOMAIN_PROGRESS_WINDOW_SECS as ${secs}s, and a non-positive window would call a live domain hung on its very first progress check`); return secs;
}
export function domainHardCeilingSecs(env = process.env) {
  const secs = positiveSecs(env, "CEZAR_DOMAIN_HARD_CEILING_SECS", DEFAULT_HARD_CEILING_SECS);
  assert(typeof env === "object" && env !== null, `CEZAR_DOMAIN_HARD_CEILING_SECS is read off ${typeof env}, and an environment that is not an object carries no knob at all — a value an operator set is ignored and the domain runs on the built-in default`);
  assert(Number.isFinite(secs) && secs > 0, `the ceiling that kills a domain whatever its progress comes out of CEZAR_DOMAIN_HARD_CEILING_SECS as ${secs}s, and a non-positive ceiling would kill every domain the instant it started`); return secs;
}

export function safeName(name) {
  assert(
    typeof name === "string" && name !== "",
    `the suite log is named after the domain, ${JSON.stringify(name)}; an empty name gives every domain the same log file, and one run's TAP would be judged over another's output`,
  );
  const safe = name.replace(/[^A-Za-z0-9._-]+/g, "_");
  assert(
    safe.length > 0 && safe.length <= name.length,
    `sanitising ${JSON.stringify(name)} produced ${JSON.stringify(safe)}; the log path is built from it, so an empty or lengthened result would collide with the next domain's log`,
  );
  return safe;
}

export function verdictOf(root, logPath, entry) {
  if (!entry.tap) return null;
  assert(
    typeof root === "string" && root !== "",
    `the verdict script runs with ${JSON.stringify(root)} as its working directory and finds the repo from there; an empty root would judge the log from wherever the runner happened to start`,
  );
  assert(
    typeof logPath === "string" && logPath !== "",
    `the verdict is computed from ${JSON.stringify(logPath)}, the file the child wrote its TAP to; an empty path comes back as a non-zero status and reads as a failed suite`,
  );
  const args = entry.bite ? [VERDICT, logPath] : [VERDICT, "--no-bite", logPath];
  const verdict = spawnSync("bash", args, { cwd: root, encoding: "utf8" });
  if (verdict.stdout) process.stdout.write(verdict.stdout.replace(/^/gm, "   "));
  if (verdict.stderr) process.stdout.write(verdict.stderr.replace(/^/gm, "   "));
  return verdict.status ?? 1;
}

export function verdictReason(root, logPath, entry) {
  assert(typeof root === "string" && root !== "", `the reason is read from ${JSON.stringify(root)} as the verdict script's working directory, and another root names a tree whose log is not this one`);
  assert(typeof logPath === "string" && logPath !== "", `the reason is read off ${JSON.stringify(logPath)}, the file the child wrote its TAP to; a path that is not text comes back empty and reads as a log with no cause`);
  const verdict = spawnSync("bash", entry.bite ? [VERDICT, "--reason", logPath] : [VERDICT, "--reason", "--no-bite", logPath], { cwd: root, encoding: "utf8" });
  if (verdict.status === 0) return null;
  const tokens = (verdict.stdout ?? "").trim().split(/\s+/).filter(Boolean);
  return tokens.length === 1 ? tokens[0] : null;
}

export async function runCommand(root, domain, logBase) {
  const { name, entry, index } = domain;
  assert(
    typeof entry.command === "string" && entry.command !== "",
    `the manifest row for ${name} carries ${JSON.stringify(entry.command)}; bash -c with an empty command exits 0, so the domain would be reported as passing without running anything`,
  );
  assert(
    Number.isInteger(index) && index >= 0,
    `the log for entry ${index} of ${name} is numbered from its place in the manifest; a negative or fractional index would put two domains' logs on the same name`,
  );
  const command = renderSuiteCommand(entry.command);
  const logPath = `${logBase}.${safeName(name)}-${index}.log`;
  const timeoutSecs = domainTimeoutSecs();
  const drainSecs = domainDrainSecs();
  const progressWindowSecs = domainProgressWindowSecs();
  const ceilingSecs = domainHardCeilingSecs();
  const startedAt = Date.now();
  const cap = openSuiteLog(
    logPath,
    [
      `# domain: ${name} (entry ${index})`,
      `# command: ${command}`,
      `# deadline: ${timeoutSecs}s (VERIFY_DOMAIN_TIMEOUT_SECS), drain: ${drainSecs}s (VERIFY_DOMAIN_DRAIN_SECS)`,
      `# progress: hung after ${progressWindowSecs}s with no output and no CPU (CEZAR_DOMAIN_PROGRESS_WINDOW_SECS), hard ceiling ${ceilingSecs}s (CEZAR_DOMAIN_HARD_CEILING_SECS)`,
      `# started: ${new Date(startedAt).toISOString()}`,
      ...hostPrint(root),
      "",
    ].join("\n") + "\n",
  );
  const heartbeat = startSuiteHeartbeat({
    write: (line) => process.stderr.write(`${line}\n`),
    compose: (elapsed, pending) =>
      `domains: ${name} progressing — ${elapsed}s elapsed, ${pending} B captured since the previous line`,
    composeQuiet: (elapsed, quiet) => `domains: ${name} still running — ${elapsed}s elapsed, no output for ${quiet}s`,
  });
  const result = await superviseSuiteChild({ root, command, tap: entry.tap, cap, heartbeat, timeoutSecs, drainSecs, startedAt, progressWindowSecs, ceilingSecs });
  if (entry.tap && logBase) appendFileSync(logBase, `# ${name}: ${command}\n${cap.body.join("")}\n`);
  return result;
}

export async function runSelectedSuites(result, runOne) {
  assert(
    Array.isArray(result?.selected),
    `the tally walks ${typeof result?.selected} as the plan's selected rows; a plan that selected nothing would be tallied as nothing to run and the run would exit clean`,
  );
  assert(
    typeof runOne === "function",
    `every selected suite is handed to runOne, which is ${typeof runOne} here; calling anything else would throw after the first suite had already been billed to the tally`,
  );
  const passed = [];
  const failed = [];
  const flaky = [];
  for (const entry of result.selected) {
    for (let index = 0; index < entry.domain.suite.length; index++) {
      const outcome = await runOne(entry.domain.name, entry.domain.suite[index], entry.domain.requires, index);
      assert(["pass", "fail", "flaky"].includes(outcome), `the tally sorts ${JSON.stringify(outcome)} for ${entry.domain.name}, and anything else is neither a pass, a failure nor a flaky run, so the domain leaves the summary short`);
      if (outcome === "pass") passed.push(entry.domain.name);
      if (outcome === "fail") failed.push(entry.domain.name);
      if (outcome === "flaky") flaky.push(entry.domain.name);
    }
  }
  return { passed, failed, flaky };
}
