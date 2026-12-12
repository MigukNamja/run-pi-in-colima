#!/usr/bin/env node
/**
 * Seam: the one renderer for what every `node --test` invocation in the suite
 * carries — the per-test deadline and the whole NODE_OPTIONS string (reporters
 * strip, tap reporter, egress preload, file trace, owner preload), in a fixed
 * order. Consumers:
 * scripts/test-parallel.mjs (npm test's two shards), .github/scripts/domains.mjs
 * (the verify suite step's executor and the contract group) and this module's
 * CLI (package.json's coverage and complexity wrappers). The deadline rides
 * each rendered argv because node refuses --test-timeout in NODE_OPTIONS
 * (exit 9, no TAP); the preload rides `NODE_OPTIONS --require`, composed after
 * the reporters strip so the #535 TAP pins stay green. A deadline kill reports
 * failureType testTimeoutFailure and `# cancelled` with `# fail 0` — the `not ok`
 * line still reds suite-log-verdict.sh. Pins: .github/scripts/test/suiteguard.test.mjs,
 * test/netguard.test.mjs.
 */
import { spawn } from "node:child_process";
import { realpathSync } from "node:fs";
import { once } from "node:events";
import { basename, dirname, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { FILETRACE_PATH, withFileTrace } from "./suite-telemetry.mjs";
import { withOwner } from "./suite-owner.mjs";

export const TEST_TIMEOUT_ENV = "SUITE_TEST_TIMEOUT_MS";
export const DEFAULT_TEST_TIMEOUT_MS = 120000;

export const NODE_OPTIONS_REPORTER_RE = /--test-reporter(?:-destination)?(?:(?:=|\s+)(?:'[^']*'|"[^"]*"|\S*))?(?![^\s=])/g;

const NODE_TEST_COMMAND_RE = /(?:^|\s)node\s+--test(?=[\s"'])/;
const NODE_TEST_COMMAND_INSERT_RE = /(?:^|\s)node\s+--test(?=[\s"'])/g;
const EMBEDDED_DEADLINE_RE = /(?:^|\s)--test-timeout(?:[=\s]|$)/g;

export function suiteTestTimeoutMs(env = process.env) {
  const parsed = Number(env[TEST_TIMEOUT_ENV]);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : DEFAULT_TEST_TIMEOUT_MS;
}

export function deadlineFlag(env = process.env) {
  return `--test-timeout=${suiteTestTimeoutMs(env)}`;
}

export function guardHookPath() {
  return resolve(dirname(fileURLToPath(import.meta.url)), "..", "..", "harness", "lib", "netguard.cjs");
}

export function stallDumpPath() {
  return resolve(dirname(fileURLToPath(import.meta.url)), "suite-stalldump.cjs");
}

function guardPreloads() {
  return `--require ${guardHookPath()} --require ${stallDumpPath()}`;
}

export function stripFileTrace(nodeOptions) {
  const name = basename(FILETRACE_PATH);
  const tokens = (nodeOptions ?? "").split(/\s+/).filter(Boolean);
  const kept = [];
  for (let i = 0; i < tokens.length; i += 1) {
    if (tokens[i] === "--require" && tokens[i + 1]?.endsWith(name)) {
      i += 1;
      continue;
    }
    kept.push(tokens[i]);
  }
  return kept.join(" ");
}

function legacyGuardNodeOptions(spec) {
  const rest = (spec ?? "").trim();
  return rest ? `${rest} ${guardPreloads()}` : guardPreloads();
}

export function guardNodeOptions(spec) {
  if (spec === null || typeof spec !== "object") return legacyGuardNodeOptions(spec);
  const { env = {}, reporter = null, guards = true, fileTrace = null, owner = false, stripReporters = true } = spec;
  const ambient = (env.NODE_OPTIONS ?? "").trim();
  const parts = [stripReporters ? ambient.replace(NODE_OPTIONS_REPORTER_RE, "").trim() : ambient];
  if (reporter) parts.push(`--test-reporter=${reporter}`);
  if (guards) parts.push(guardPreloads());
  let out = parts.filter(Boolean).join(" ");
  if (fileTrace) out = withFileTrace(out, fileTrace);
  if (owner) out = withOwner(out);
  return out;
}

export function isNodeTestCommand(command) {
  return NODE_TEST_COMMAND_RE.test(command);
}

export function renderSuiteCommand(command, env = process.env) {
  if (!isNodeTestCommand(command)) return command;
  if (EMBEDDED_DEADLINE_RE.test(command)) {
    throw new Error(`suite-guard: the command already carries a deadline, the seam owns --test-timeout: ${command}`);
  }
  return command.replace(NODE_TEST_COMMAND_INSERT_RE, (matched) => `${matched} ${deadlineFlag(env)}`);
}

const isMain = (() => {
  if (!process.argv[1]) return false;
  try {
    return realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
})();

if (isMain) {
  const env = { ...process.env };
  env.NODE_OPTIONS = guardNodeOptions({ env });
  const [code] = await once(spawn(process.execPath, ["--test", deadlineFlag(), ...process.argv.slice(2)], { stdio: "inherit", env }), "close");
  process.exit(code ?? 1);
}
