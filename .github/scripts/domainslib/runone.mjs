import { spawnSync } from "node:child_process";
import { appendFileSync } from "node:fs";
import { join } from "node:path";
import { startSuiteHeartbeat } from "../suite-heartbeat.mjs";
import { renderSuiteCommand } from "../suite-guard.mjs";
import { superviseSuiteChild } from "./child.mjs";
import { hostPrint } from "./hostprint.mjs";
import { openSuiteLog } from "./suitelog.mjs";

const VERDICT = join(import.meta.dirname, "..", "suite-log-verdict.sh");

const DEFAULT_DOMAIN_TIMEOUT_SECS = 900;
const DEFAULT_DOMAIN_DRAIN_SECS = 10;
const DEFAULT_PROGRESS_WINDOW_SECS = 300;
const DEFAULT_HARD_CEILING_SECS = 3600;

function positiveSecs(env, key, fallback) {
  const raw = Number(env?.[key]);
  return Number.isFinite(raw) && raw > 0 ? raw : fallback;
}

export function domainTimeoutSecs(env = process.env) {
  return positiveSecs(env, "VERIFY_DOMAIN_TIMEOUT_SECS", DEFAULT_DOMAIN_TIMEOUT_SECS);
}

export function domainDrainSecs(env = process.env) {
  return positiveSecs(env, "VERIFY_DOMAIN_DRAIN_SECS", DEFAULT_DOMAIN_DRAIN_SECS);
}

export function domainProgressWindowSecs(env = process.env) {
  return positiveSecs(env, "CEZAR_DOMAIN_PROGRESS_WINDOW_SECS", DEFAULT_PROGRESS_WINDOW_SECS);
}

export function domainHardCeilingSecs(env = process.env) {
  return positiveSecs(env, "CEZAR_DOMAIN_HARD_CEILING_SECS", DEFAULT_HARD_CEILING_SECS);
}

export function safeName(name) {
  return name.replace(/[^A-Za-z0-9._-]+/g, "_");
}

export function verdictOf(root, logPath, entry) {
  if (!entry.tap) return null;
  const args = entry.bite ? [VERDICT, logPath] : [VERDICT, "--no-bite", logPath];
  const verdict = spawnSync("bash", args, { cwd: root, encoding: "utf8" });
  if (verdict.stdout) process.stdout.write(verdict.stdout.replace(/^/gm, "   "));
  if (verdict.stderr) process.stdout.write(verdict.stderr.replace(/^/gm, "   "));
  return verdict.status ?? 1;
}

export async function runCommand(root, name, entry, index, logBase) {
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
  const passed = [];
  const failed = [];
  for (const entry of result.selected) {
    for (let index = 0; index < entry.domain.suite.length; index++) {
      const outcome = await runOne(entry.domain.name, entry.domain.suite[index], entry.domain.requires, index);
      if (outcome === "pass") passed.push(entry.domain.name);
      if (outcome === "fail") failed.push(entry.domain.name);
    }
  }
  return { passed, failed };
}
