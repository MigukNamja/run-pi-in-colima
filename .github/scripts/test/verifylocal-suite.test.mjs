/**
 * Seam: .github/scripts/test/verifylocal-suite.test.mjs — the change-scoped suite cell: a touched domain
 * runs its suite, an untouched one is named as skipped, --all runs every domain, an
 * absent map is never a silent pass (#523), and the runner pins TAP over an inherited
 * spec reporter (#535). A suite entry whose tests pass but whose process leaks is a
 * refusal, never a skip (#2021).
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { PIN, run, withTempRepo } from "./verifylocal-helpers.mjs";

function writeDomainMap(dir) {
  writeFileSync(
    join(dir, "domains.json"),
    JSON.stringify(
      {
        version: 1,
        exempt: [],
        globalTriggers: ["domains.json"],
        contractSuites: [{ path: "test/pin.test.mjs", because: "the fixture's always-run cross-domain pin" }],
        domains: [
          {
            name: "app",
            paths: ["app.mjs"],
            suite: [{ command: "node --test \"test/*.test.mjs\"", tap: true, bite: false, rootGlobs: ["test/*.test.mjs"] }],
            requires: [],
            contracts: [],
            contractlessBecause: "the fixture app publishes no contract; this field only satisfies the shape",
          },
          {
            name: "other",
            paths: ["other/"],
            suite: [{ command: "node -e \"process.exit(0)\"", tap: false, bite: false, rootGlobs: [] }],
            requires: [],
            contracts: [],
            contractlessBecause: "the fixture other publishes no contract; this field only satisfies the shape",
          },
        ],
      },
      null,
      2,
    ),
  );
}

function scopedRepo(extraEnv = {}, opts = {}) {
  return withTempRepo((dir, g, script) => {
    mkdirSync(join(dir, "other"), { recursive: true });
    writeFileSync(join(dir, "other", "other.mjs"), "export const OTHER = 1;\n");
    mkdirSync(join(dir, "test"), { recursive: true });
    writeFileSync(join(dir, "test", "pin.test.mjs"), PIN);
    writeDomainMap(dir);
    g(["add", "-A"]);
    g(["commit", "-q", "-m", "the domain map"]);
    g(["checkout", "-q", "-b", "feature"]);
    writeFileSync(join(dir, "app.mjs"), "export const BASE = 2;\n");
    g(["add", "-A"]);
    g(["commit", "-q", "-m", "touch the app"]);
    const log = join(dir, "suite-run.log");
    const scoped = run(["--only", "suite"], { cwd: dir, script, env: { VERIFY_BASE: "main", VERIFY_LOG: log, ...extraEnv } });
    const entryLogs = {
      app: readFileSync(`${log}.app-0.log`, "utf8"),
      contract: readFileSync(`${log}.contract-0.log`, "utf8"),
    };
    const all = opts.all === false ? null : run(["--only", "suite", "--all"], { cwd: dir, script, env: { VERIFY_BASE: "main", VERIFY_LOG: `${log}-all`, ...extraEnv } });
    return { scoped, all, entryLogs };
  });
}

test("#523: the suite step refuses when the map is absent — an unscoped run is never a silent pass", () => {
  withTempRepo((dir, g, script) => {
    g(["checkout", "-q", "-b", "feature"]);
    writeFileSync(join(dir, "app.mjs"), "export const BASE = 2;\n");
    g(["add", "-A"]);
    g(["commit", "-q", "-m", "a change"]);
    const r = run(["--only", "suite"], { cwd: dir, script, env: { VERIFY_BASE: "main" } });
    assert.equal(r.status, 1, `a missing domains.json must fail the suite step, got:\n${r.out}`);
    assert.match(r.out, /FAIL suite/);
    assert.match(r.out, /domains\.json is missing/);
  });
});

test("#523: a touched domain runs its suite, an untouched one is named as skipped, and --all runs every domain", () => {
  const { scoped, all } = scopedRepo();
  assert.equal(scoped.status, 0, `a scoped run must pass, got:\n${scoped.out}`);
  assert.match(scoped.stdout, /PASS suite/);
  assert.match(scoped.stdout, /PASS app/);
  assert.match(scoped.stdout, /SKIP other — untouched by main\.\.\.HEAD/);
  assert.equal(all.status, 0, `--all must pass, got:\n${all.out}`);
  assert.match(all.stdout, /PASS other/);
  assert.match(all.stdout, /2 domain suites passed, 0 failed, 0 flaky, 0 could not run/);
});

const LEAK_SUITE = [
  'import { spawn } from "node:child_process";',
  'import { test } from "node:test";',
  'test("leaves a writer", () => {',
  '  spawn("sh", ["-c", "exec sleep 30"], { stdio: "ignore" }).unref();',
  "});",
].join("\n");

test("#2021: green tests that leaked a process still fail the suite step — the supervisor's leak code is a refusal, never a skip", () => {
  const supervisor = join(import.meta.dirname, "..", "..", "..", "scripts", "suite-supervisor.py");
  withTempRepo((dir, g, script) => {
    mkdirSync(join(dir, "test"), { recursive: true });
    writeFileSync(join(dir, "test", "pin.test.mjs"), PIN);
    writeFileSync(join(dir, "test", "leak.test.mjs"), LEAK_SUITE);
    writeFileSync(
      join(dir, "domains.json"),
      JSON.stringify(
        {
          version: 1,
          exempt: [],
          globalTriggers: ["domains.json"],
          contractSuites: [{ path: "test/pin.test.mjs", because: "the fixture's always-run cross-domain pin" }],
          domains: [
            {
              name: "app",
              paths: ["app.mjs"],
              suite: [{ command: `python3 ${supervisor} ${process.execPath} --test "test/leak.test.mjs"`, tap: true, bite: false, rootGlobs: ["test/*.test.mjs"] }],
              requires: [],
              contracts: [],
              contractlessBecause: "the fixture app publishes no contract; this field only satisfies the shape",
            },
          ],
        },
        null,
        2,
      ),
    );
    g(["add", "-A"]);
    g(["commit", "-q", "-m", "the leaking suite"]);
    g(["checkout", "-q", "-b", "feature"]);
    writeFileSync(join(dir, "app.mjs"), "export const BASE = 2;\n");
    g(["add", "-A"]);
    g(["commit", "-q", "-m", "touch the app"]);
    const r = run(["--only", "suite"], { cwd: dir, script, env: { VERIFY_BASE: "main", SUITE_ORPHAN_BASELINE: "" } });
    assert.equal(r.status, 1, `a leaked process must block the suite step, got:\n${r.out}`);
    assert.match(r.stdout, /FAIL app/);
    assert.match(r.stdout, /0 domain suites passed, 1 failed/);
  });
});

test("#535: an inherited spec reporter cannot refuse a passing suite — the runner pins TAP for tap entries", () => {
  const { scoped, entryLogs } = scopedRepo({ NODE_OPTIONS: "--test-reporter=spec" }, { all: false });
  assert.equal(scoped.status, 0, `a spec reporter in NODE_OPTIONS must not refuse a passing tree, got:\n${scoped.out}`);
  assert.match(scoped.stdout, /PASS suite/);
  assert.match(scoped.stdout, /PASS app/);
  for (const [name, log] of Object.entries(entryLogs)) {
    assert.equal([...log.matchAll(/^# tests /gm)].length, 1, `the ${name} entry log must carry exactly one TAP summary, got:\n${log}`);
  }
});

test("#535: a spec reporter with a destination is stripped too — a stray destination must not move the TAP out of the log", () => {
  const { scoped, entryLogs } = scopedRepo({ NODE_OPTIONS: "--test-reporter=spec --test-reporter-destination=/dev/null" }, { all: false });
  assert.equal(scoped.status, 0, `a pinned reporter plus a destination must not refuse a passing tree, got:\n${scoped.out}`);
  for (const [name, log] of Object.entries(entryLogs)) {
    assert.equal([...log.matchAll(/^# tests /gm)].length, 1, `the ${name} entry log must carry exactly one TAP summary, got:\n${log}`);
  }
});

test("#535: the split spelling (--test-reporter spec) is stripped as well", () => {
  const { scoped, entryLogs } = scopedRepo({ NODE_OPTIONS: "--test-reporter spec" }, { all: false });
  assert.equal(scoped.status, 0, `the split reporter spelling must not refuse a passing tree, got:\n${scoped.out}`);
  for (const [name, log] of Object.entries(entryLogs)) {
    assert.equal([...log.matchAll(/^# tests /gm)].length, 1, `the ${name} entry log must carry exactly one TAP summary, got:\n${log}`);
  }
});

test("#535: every other NODE_OPTIONS option survives the pin — a quoted skip pattern still reaches the child", () => {
  const { scoped, entryLogs } = scopedRepo({ NODE_OPTIONS: '--test-skip-pattern="the fixture pin"' }, { all: false });
  assert.equal(scoped.status, 0, `the quoted skip pattern must survive the strip untouched and the run must stay green, got:\n${scoped.out}`);
  assert.ok(!/ok 1 - the fixture pin/.test(entryLogs.app), `the quoted skip pattern must reach the child and filter the pin, got:\n${entryLogs.app}`);
  for (const [name, log] of Object.entries(entryLogs)) {
    assert.equal([...log.matchAll(/^# tests /gm)].length, 1, `the ${name} entry log must carry exactly one TAP summary, got:\n${log}`);
  }
});

