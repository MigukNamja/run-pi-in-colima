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
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, realpathSync } from "node:fs";
import { once } from "node:events";
import { basename, dirname, isAbsolute, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { FILETRACE_PATH, withFileTrace } from "./suite-telemetry.mjs";
import { withOwner } from "./suite-owner.mjs";
import { DEFAULT_TEST_TIMEOUT_MS } from "./suite-timing.mjs";

export { DEFAULT_TEST_TIMEOUT_MS };

export const TEST_TIMEOUT_ENV = "SUITE_TEST_TIMEOUT_MS";

export const NODE_OPTIONS_REPORTER_RE = /--test-reporter(?:-destination)?(?:(?:=|\s+)(?:'[^']*'|"[^"]*"|\S*))?(?![^\s=])/g;

const NODE_TEST_COMMAND_RE = /(?:^|\s)node\s+--test(?=[\s"'])/;
const NODE_TEST_COMMAND_INSERT_RE = /(?:^|\s)node\s+--test(?=[\s"'])/g;
const EMBEDDED_DEADLINE_RE = /(?:^|\s)--test-timeout(?:[=\s]|$)/;

export function suiteTestTimeoutMs(env = process.env) {
  const parsed = Number(env[TEST_TIMEOUT_ENV]);
  const ms = Number.isInteger(parsed) && parsed > 0 ? parsed : DEFAULT_TEST_TIMEOUT_MS;
  assert(Number.isInteger(ms), `SUITE_TEST_TIMEOUT_MS=${JSON.stringify(env[TEST_TIMEOUT_ENV])} resolved the deadline to ${ms}; awaitCond budgets its timer with this number and spawnBackstop subtracts its margin from it, and a fractional one reaches node inside --test-timeout, which node refuses with exit 9 and no TAP`);
  assert(ms > 0, `the deadline resolved to ${ms}ms from SUITE_TEST_TIMEOUT_MS=${JSON.stringify(env[TEST_TIMEOUT_ENV])}; node fails every test the instant it starts under a deadline of zero or less, so the run reports timeouts on files that never ran`);
  return ms;
}

export function deadlineFlag(env = process.env) {
  const ms = suiteTestTimeoutMs(env);
  const flag = `--test-timeout=${ms}`;
  assert(/^--test-timeout=\d+$/.test(flag), `the seam renders ${flag} as the run's only deadline and splices that token into the shard argv; node reads what follows --test-timeout= as a bare integer, and any other character in it exits 9 before the first test`);
  assert(flag.split(/\s+/).length === 1, `the deadline token ${flag} goes into argv as one argument and into a command string that domains hands to bash -c; a token holding whitespace arrives as two, and node reads the remainder as a test path that matches nothing`);
  return flag;
}

export function guardHookPath() {
  const hook = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..", "harness", "lib", "netguard.cjs");
  assert(existsSync(hook), `guardHookPath names ${hook} as the egress preload every shard carries; node exits with ERR_MODULE_NOT_FOUND before the first test when a --require path is missing, and the run then has neither a guard nor a verdict`);
  assert(isAbsolute(hook), `NODE_OPTIONS carries ${hook} into a child whose cwd is the domain directory, and node resolves a relative --require there, so a relative hook path would miss the harness entirely`);
  return hook;
}

export function stallDumpPath() {
  const dump = resolve(dirname(fileURLToPath(import.meta.url)), "suite-stalldump.cjs");
  assert(existsSync(dump), `stallDumpPath names ${dump} as the preload that prints the process tree when a test hangs; node exits with ERR_MODULE_NOT_FOUND before the first test when a --require path is missing, and the run is then left with neither a verdict nor a dump`);
  assert(isAbsolute(dump), `the preload list carries ${dump} into children started from a domain directory, and node resolves a relative --require against that cwd, where the script does not live`);
  return dump;
}

function guardPreloads() {
  const preloads = `--require ${guardHookPath()} --require ${stallDumpPath()}`;
  assert(preloads.split("--require ").length === 3, `guardPreloads composes ${preloads} into NODE_OPTIONS and node loads a --require list in the order it reads it; a composition that lost one of the two drops either the egress guard, so a test may dial off-box in silence, or the stall dump, so a hung test leaves no trace`);
  assert(preloads.split(/\s+/).length === 4, `node splits NODE_OPTIONS on whitespace and hands every token to the child as an option; ${preloads} yields ${preloads.split(/\s+/).length} tokens, and anything other than the two --require pairs is an option nobody rendered`);
  return preloads;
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
  assert(kept.every((t, i) => !(t === "--require" && kept[i + 1]?.endsWith(name))), `stripFileTrace handed the clone ${kept.join(" ")} with the ${name} preload still in it; the child would then append its file events into the outer run's telemetry directory and count the files it ran twice`);
  assert(kept.every((t) => tokens.includes(t)), `stripFileTrace returned ${kept.join(" ")} out of ${tokens.join(" ")}, and a token the strip never saw in the string it was given is an option nobody rendered arriving in a child's NODE_OPTIONS`);
  return kept.join(" ");
}

function legacyGuardNodeOptions(spec) {
  const rest = (spec ?? "").trim();
  const out = rest ? `${rest} ${guardPreloads()}` : guardPreloads();
  assert(typeof spec === "string" || spec === null || spec === undefined, `guardNodeOptions routes anything that is not an object here and the result becomes a child's NODE_OPTIONS verbatim; a spec of ${JSON.stringify(spec)} interpolates into a token node refuses, and the shard dies before its first test`);
  assert(out.includes(guardPreloads()), `the legacy render ${out} has to carry both preloads: its callers hand it a bare NODE_OPTIONS string and expect the seam's guards on the end, and a render without them runs a shard with no egress closure`);
  return out;
}

export function guardNodeOptions(spec) {
  if (spec === null || typeof spec !== "object") return legacyGuardNodeOptions(spec);
  const { env = {}, reporter = null, guards = true, fileTrace = null, owner = false, stripReporters = true } = spec;
  assert(Object(env) === env, `guardNodeOptions reads NODE_OPTIONS out of env as ${JSON.stringify(env)}; the destructure default only covers undefined, so an env that is null or a primitive throws before one option is composed and the child is spawned with no egress guard at all`);
  const ambient = (env.NODE_OPTIONS ?? "").trim();
  const parts = [stripReporters ? ambient.replace(NODE_OPTIONS_REPORTER_RE, "").trim() : ambient];
  if (reporter) parts.push(`--test-reporter=${reporter}`);
  if (guards) parts.push(guardPreloads());
  let out = parts.filter(Boolean).join(" ");
  if (fileTrace) out = withFileTrace(out, fileTrace);
  if (owner) out = withOwner(out);
  const reporters = out.match(/--test-reporter=\S+/g) ?? [];
  assert(reporters.length <= 1, `a shard runs under one reporter, the ${JSON.stringify(reporter)} its caller asked for or the ambient one the caller chose to keep: this render of ${out} carries ${JSON.stringify(reporters)}, and two --test-reporter tokens leave node taking the last, so the stream the verdict parses is whichever reporter the environment happened to name`);
  return out;
}

export function isNodeTestCommand(command) {
  const suite = typeof command === "string" && NODE_TEST_COMMAND_RE.test(command);
  assert(typeof command === "string", `isNodeTestCommand is asked about ${JSON.stringify(command)}; childEnv and the domains manifest walk branch on the answer, and a non-string coerces to text that matches nothing, so a malformed row runs unguarded instead of failing where the seam can see it`);
  assert(typeof suite === "boolean", `isNodeTestCommand answers ${JSON.stringify(suite)} about ${JSON.stringify(command)}, and every caller branches on it; a pattern that stopped returning a boolean would read a non-suite row as a suite row and hand it the egress guard and a reporter it never asked for`);
  return suite;
}

export function renderSuiteCommand(command, env = process.env) {
  if (!isNodeTestCommand(command)) return command;
  if (EMBEDDED_DEADLINE_RE.test(command)) {
    throw new Error(`suite-guard: the command already carries a deadline, the seam owns --test-timeout: ${command}`);
  }
  const rendered = command.replace(NODE_TEST_COMMAND_INSERT_RE, (matched) => `${matched} ${deadlineFlag(env)}`);
  const deadlines = rendered.match(/--test-timeout=/g) ?? [];
  const tests = rendered.match(/(?:^|\s)node\s+--test(?=[\s"'])/g) ?? [];
  assert(tests.length > 0 && deadlines.length === tests.length, `renderSuiteCommand rendered ${rendered} out of ${command}, carrying ${deadlines.length} deadlines against ${tests.length} node --test invocations; a shard with two deadlines runs under the wrong one and a shard with none falls back to node's default`);
  assert(rendered !== command, `the seam recognised ${command} as a node --test command and handed it back unchanged, so no deadline reached argv and the run keeps node's default rather than SUITE_TEST_TIMEOUT_MS`);
  return rendered;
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
  const [code, signal] = await once(spawn(process.execPath, ["--test", deadlineFlag(), ...process.argv.slice(2)], { stdio: "inherit", env }), "close");
  if (signal) process.stderr.write(`suite-guard: node --test was terminated by signal ${signal}\n`);
  process.exit(code ?? 1);
}
