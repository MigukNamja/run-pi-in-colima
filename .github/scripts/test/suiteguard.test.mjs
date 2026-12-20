import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { spawnBackstopMs } from "../../../harness/lib/spawnbackstop.mjs";
import { join } from "node:path";
import {
  DEFAULT_TEST_TIMEOUT_MS,
  NODE_OPTIONS_REPORTER_RE,
  TEST_TIMEOUT_ENV,
  deadlineFlag,
  guardHookPath,
  guardNodeOptions,
  stallDumpPath,
  isNodeTestCommand,
  renderSuiteCommand,
  suiteTestTimeoutMs,
} from "../../../.github/scripts/suite-guard.mjs";

const ROOT = resolveRepoRoot();
const MANIFEST = JSON.parse(readFileSync(join(ROOT, "domains.json"), "utf8"));
const PACKAGE = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8"));

function resolveRepoRoot() {
  let dir = new URL(".", import.meta.url).pathname;
  while (!existsSync(join(dir, "domains.json"))) dir = join(dir, "..");
  return dir;
}

test("the seam owns the deadline: one default, one override, argv-only rendering", () => {
  assert.equal(TEST_TIMEOUT_ENV, "SUITE_TEST_TIMEOUT_MS");
  assert.equal(DEFAULT_TEST_TIMEOUT_MS, 300000);
  assert.equal(suiteTestTimeoutMs({}), 300000);
  assert.equal(suiteTestTimeoutMs({ SUITE_TEST_TIMEOUT_MS: "5000" }), 5000);
  assert.equal(suiteTestTimeoutMs({ SUITE_TEST_TIMEOUT_MS: "abc" }), 300000);
  assert.equal(suiteTestTimeoutMs({ SUITE_TEST_TIMEOUT_MS: "0" }), 300000);
  assert.equal(suiteTestTimeoutMs({ SUITE_TEST_TIMEOUT_MS: "-5" }), 300000);
  assert.equal(suiteTestTimeoutMs({ SUITE_TEST_TIMEOUT_MS: "1500.5" }), 300000);
  assert.equal(deadlineFlag(), "--test-timeout=300000");
  assert.equal(deadlineFlag({ SUITE_TEST_TIMEOUT_MS: "7000" }), "--test-timeout=7000");
});

test("the seam's preload path exists and composes into NODE_OPTIONS", () => {
  const hook = guardHookPath();
  assert.ok(existsSync(hook), `the guard hook must exist: ${hook}`);
  assert.match(hook, /harness[\\/]lib[\\/]netguard\.cjs$/);
  const both = `--require ${hook} --require ${stallDumpPath()}`;
  assert.equal(guardNodeOptions(""), both);
  assert.equal(guardNodeOptions(undefined), both);
  assert.equal(guardNodeOptions("--keep-me"), `--keep-me ${both}`);
});

test("renderSuiteCommand inserts the deadline after node --test and nowhere else", () => {
  assert.equal(
    renderSuiteCommand('node --test "test/*.test.mjs"', {}),
    'node --test --test-timeout=300000 "test/*.test.mjs"',
  );
  assert.equal(
    renderSuiteCommand('node --test --test-reporter=tap "a/*.test.mjs"', { SUITE_TEST_TIMEOUT_MS: "7000" }),
    'node --test --test-timeout=7000 --test-reporter=tap "a/*.test.mjs"',
  );
  assert.equal(
    renderSuiteCommand('node --test a.test.mjs && node --test b.test.mjs', {}),
    "node --test --test-timeout=300000 a.test.mjs && node --test --test-timeout=300000 b.test.mjs",
  );
  assert.equal(renderSuiteCommand("npm --prefix vito/front-end run typecheck"), "npm --prefix vito/front-end run typecheck");
  assert.equal(renderSuiteCommand("node bin/lib/tool.mjs"), "node bin/lib/tool.mjs");
  assert.throws(() => renderSuiteCommand("node --test --test-timeout=3000 a.test.mjs"), /seam owns --test-timeout/);
});

test("the reporter strip stays available for the callers that compose after it", () => {
  const raw = "--test-reporter=spec --test-reporter-destination=stdout --quiet";
  assert.equal((raw.match(NODE_OPTIONS_REPORTER_RE) ?? []).length, 2);
  assert.equal(raw.replace(NODE_OPTIONS_REPORTER_RE, "").trim(), "--quiet");
});

test("every domains.json suite row lets the seam render the deadline and carries no hand copy", () => {
  const rendered = [];
  for (const domain of MANIFEST.domains) {
    for (const entry of domain.suite) {
      const command = entry.command;
      assert.doesNotMatch(command, /--test-timeout/, `${domain.name} must not hand-copy the deadline: ${command}`);
      assert.doesNotMatch(command, /--require/, `${domain.name} must not hand-copy the preload: ${command}`);
      if (isNodeTestCommand(command)) {
        const out = renderSuiteCommand(command, {});
        assert.match(out, /^node --test --test-timeout=300000/, `${domain.name} rendered without the deadline: ${out}`);
        rendered.push(out);
      } else {
        assert.equal(renderSuiteCommand(command, {}), command, `${domain.name} changed a non-suite command: ${command}`);
      }
    }
  }
  assert.ok(rendered.length >= 8, `expected the real suite rows to render, got ${rendered.length}`);
  for (const contract of MANIFEST.contractSuites) {
    assert.equal(isNodeTestCommand(`node --test ${JSON.stringify(contract.path)}`), true, `${contract.path} must render as a node --test command`);
  }
});

test("every package.json suite invocation routes through a seam consumer", () => {
  assert.match(PACKAGE.scripts.test, /scripts\/test-parallel\.mjs/, "npm test must ride the shard builder");
  assert.match(PACKAGE.scripts.coverage, /\.github\/scripts\/suite-guard\.mjs/, "coverage must ride the seam CLI");
  assert.match(PACKAGE.scripts.complexity, /\.github\/scripts\/suite-guard\.mjs/, "complexity must ride the seam CLI");
  for (const [name, script] of Object.entries(PACKAGE.scripts)) {
    assert.doesNotMatch(script, /node --test/, `${name} must not hand-roll a node --test invocation: ${script}`);
  }
});

test("the two builders compose the seam, not a private copy", () => {
  const parallel = readFileSync(join(ROOT, "scripts", "test-parallel.mjs"), "utf8");
  assert.match(parallel, /suite-guard\.mjs/);
  assert.match(parallel, /deadlineFlag\(\)/);
  assert.match(parallel, /suiteChildEnv\(/);
  assert.doesNotMatch(parallel, /--test-timeout=\$\{/);
  const domains = readFileSync(join(ROOT, ".github", "scripts", "domainslib", "child.mjs"), "utf8") + readFileSync(join(ROOT, ".github", "scripts", "domainslib", "runone.mjs"), "utf8");
  assert.match(domains, /suite-guard\.mjs/);
  assert.match(domains, /renderSuiteCommand\(/);
  assert.match(domains, /suiteChildEnv\(/);
  assert.doesNotMatch(domains, /--test-timeout=\$\{/);
  const seam = readFileSync(join(ROOT, ".github", "scripts", "suite-childenv.mjs"), "utf8");
  assert.match(seam, /guardNodeOptions\(/);
});

function stalledFixtureDir() {
  const dir = mkdtempSync(join(tmpdir(), "suiteguard-"));
  const git = (args) => {
    const r = spawnSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.invalid", ...args], { cwd: dir, encoding: "utf8" });
    assert.equal(r.status, 0, `git ${args.join(" ")} in fixture: ${r.stderr}`);
  };
  mkdirSync(join(dir, "test"), { recursive: true });
  writeFileSync(join(dir, "app.mjs"), "export const app = true;\n");
  writeFileSync(join(dir, "domains.json"), JSON.stringify({
    domains: [
      {
        name: "app",
        purpose: "fixture domain whose suite stalls on a blackholed loopback dial",
        paths: ["app.mjs", "test/"],
        suite: [{ command: 'node --test "test/*.test.mjs"', tap: true, bite: false }],
        requires: [],
      },
    ],
    globalTriggers: [".github"],
    contractSuites: [{ path: "test/pin.test.mjs", because: "a fixture contract pin that must always run" }],
  }, null, 2));
  writeFileSync(join(dir, "test", "pin.test.mjs"), `
import { test } from "node:test";
import assert from "node:assert/strict";
test("pin", () => {
  assert.match(process.env.NODE_OPTIONS ?? "", /netguard\.cjs/, "the executor must deliver the egress preload");
});
`);
  git(["init", "-q", "-b", "main"]);
  git(["add", "-A"]);
  git(["commit", "-q", "-m", "base"]);
  writeFileSync(join(dir, "test", "stall.test.mjs"), `
import { test } from "node:test";
import net from "node:net";
test("a stalled call must fail at the line that made it", async () => {
  const server = net.createServer((accepted) => { accepted.unref(); });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  server.unref();
  const stalledPeerLifetimeMs = 6000;
  setTimeout(() => {}, stalledPeerLifetimeMs);
  await new Promise(() => {
    const socket = net.connect(server.address().port, "127.0.0.1");
    socket.on("data", () => {});
    socket.unref();
  });
});
`);
  return dir;
}

function runStalled(dir) {
  const logBase = join(dir, "runlog");
  const r = spawnSync(
    process.execPath,
    [join(ROOT, ".github", "scripts", "domains.mjs"), "run", "--base", "main", "--log", logBase],
    { cwd: dir, encoding: "utf8", timeout: spawnBackstopMs(), env: { ...process.env, SUITE_TEST_TIMEOUT_MS: "3000" } },
  );
  return { logBase, r };
}

test("a stalled dial fails the run at the deadline the runner itself reports", () => {
  const dir = stalledFixtureDir();
  try {
    const { r } = runStalled(dir);
    assert.equal(r.status, 1, `the stalled suite must fail the run (exit ${r.status}): ${r.stdout}\n${r.stderr}`);
    assert.match(r.stdout, /FAIL app/, `the app domain must be named as failed:\n${r.stdout}`);
    assert.match(r.stdout, /contract group: PASS/);
    const reported = r.stdout.match(/duration app — (\d+)s/);
    assert.ok(reported, `the runner must report the app domain's own duration, so the deadline it enforced is the figure checked:\n${r.stdout}`);
    assert.ok(Number(reported[1]) < 20, `the runner must fail within the deadline, it reported ${reported[1]}s (exit ${r.status}, signal ${r.signal}):\n${r.stdout}\n${r.stderr}`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the stalled entry is the red line at its own file, beside a pin that stays green", () => {
  const dir = stalledFixtureDir();
  try {
    const { logBase } = runStalled(dir);
    const rendered = readFileSync(logBase, "utf8");
    assert.match(rendered, /# app: node --test --test-timeout=3000 "test\/\*\.test\.mjs"/, `the rendered command must carry the deadline:\n${rendered}`);
    const entryLog = readFileSync(`${logBase}.app-0.log`, "utf8");
    const lines = entryLog.split("\n");
    const start = lines.findIndex((line) => line.startsWith("not ok 2 - "));
    assert.notEqual(start, -1, `the stalled entry must be the red line:\n${entryLog}`);
    const end = lines.findIndex((line, i) => i > start && /^(not ok |ok |1\.\.|# Subtest:)/.test(line));
    const red = lines.slice(start, end === -1 ? lines.length : end).join("\n");
    assert.match(red, /test\/stall\.test\.mjs/, `the red entry must name the stalled file in its title or its location:\n${red}`);
    assert.match(red, /test timed out after 3000ms/);
    assert.match(red, /failureType: 'testTimeoutFailure'/);
    assert.match(entryLog, /# cancelled 1/);
    assert.match(entryLog, /^ok 1 - /m, `the pin must stay green beside the stall:\n${entryLog}`);
    assert.doesNotMatch(entryLog, /^not ok \d+ - (test\/pin\.test\.mjs|pin)$/m, "the passing pin must stay green beside the stall");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a command carrying its own deadline is refused every time it is offered, not on alternate calls", () => {
  const cmd = 'node --test --test-timeout=60000 a.test.mjs';
  for (let i = 1; i <= 4; i += 1) {
    assert.throws(
      () => renderSuiteCommand(cmd, {}),
      /the seam owns --test-timeout/,
      `call ${i} must refuse; the deadline test carries no /g, and a stateful one answers true then false for the same string, so the seam inserts a second deadline and the shape check blames the command for it`,
    );
  }
  assert.equal(renderSuiteCommand("node --test a.test.mjs", {}), "node --test --test-timeout=300000 a.test.mjs", "a command with no deadline still takes the seam's own");
});

test("the CLI names the signal that killed node --test, since the exit code alone is 1", () => {
  const dir = mkdtempSync(join(tmpdir(), "suiteguard-signal-"));
  try {
    writeFileSync(join(dir, "kill.test.mjs"), 'import { test } from "node:test";\ntest("dies", () => { process.kill(process.ppid, "SIGKILL"); });\n');
    const r = spawnSync(process.execPath, [join(ROOT, ".github", "scripts", "suite-guard.mjs"), "kill.test.mjs"], { cwd: dir, encoding: "utf8", timeout: spawnBackstopMs(), env: Object.fromEntries(Object.entries(process.env).filter(([k]) => k !== "NODE_TEST_CONTEXT")) });
    assert.equal(r.status, 1, r.stdout + r.stderr);
    assert.match(r.stderr, /node --test was terminated by signal SIGKILL/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
