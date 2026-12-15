import { test } from "node:test";
import { makeFixtureTree } from "../../../harness/lib/fixturetree.mjs";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync, readdirSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";
import { cleanFixtureEnv } from "../suiteclone.mjs";
import { spawnBackstopMs } from "../../../harness/lib/spawnbackstop.mjs";

const SCRIPT = resolve(import.meta.dirname, "..", "..", "..", "scripts", "test-parallel.mjs");
const CANARY = "hunter2-canary-value";

const run = (dir, extraEnv, args = []) => {
  const env = { ...cleanFixtureEnv(), ...extraEnv };
  delete env.NODE_TEST_CONTEXT;
  return spawnSync(process.execPath, [SCRIPT, ...args, "test/*.test.mjs"], { cwd: dir, env, encoding: "utf8", timeout: spawnBackstopMs() });
};

const lines = (file) => readFileSync(file, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l));

const normalise = (tap) =>
  tap
    .split("\n")
    .filter((l) => !/duration_ms|^# (duration|start|end)/.test(l))
    .sort()
    .join("\n");

const PASSING = {
  "a.test.mjs": `import { test } from "node:test";\ntest("alpha", () => {});\n`,
  "b.test.mjs": `import { test } from "node:test";\ntest("beta", () => {});\ntest("gamma", () => {});\n`,
};

test("suite telemetry: the TAP bytes on stdout are the same with and without SUITE_TELEMETRY_DIR", () => {
  const dir = makeFixtureTree("suite-telemetry-", "test", PASSING);
  try {
    const tel = join(dir, "tel");
    const plain = run(dir, {});
    const traced = run(dir, { SUITE_TELEMETRY_DIR: tel });
    assert.equal(plain.status, 0, plain.stderr);
    assert.equal(traced.status, 0, traced.stderr);
    assert.equal(normalise(traced.stdout), normalise(plain.stdout));
    assert.deepEqual(traced.stdout.match(/^# tests \d+$/gm).sort(), ["# tests 1", "# tests 2"]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("suite telemetry: unset means no directory and no files", () => {
  const dir = makeFixtureTree("suite-telemetry-", "test", PASSING);
  try {
    assert.equal(run(dir, {}).status, 0);
    assert.deepEqual(readdirSync(dir), ["test"]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("suite telemetry: an extra --test-reporter=tap from npm test -- does not clash with the telemetry reporter", () => {
  const dir = makeFixtureTree("suite-telemetry-", "test", PASSING);
  try {
    const r = run(dir, { SUITE_TELEMETRY_DIR: join(dir, "tel") }, ["--test-reporter=tap"]);
    assert.equal(r.status, 0, r.stderr);
    assert.deepEqual(r.stdout.match(/^# tests \d+$/gm).sort(), ["# tests 1", "# tests 2"]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

const telemetryFixture = () => makeFixtureTree("suite-telemetry-", "test", {
  ...PASSING,
  "c.test.mjs": `import { test } from "node:test";\nimport assert from "node:assert/strict";\ntest("broken", () => assert.equal(1, 2, "${CANARY}"));\n`,
});

const readTelemetry = (dir) => {
  const tel = join(dir, "tel");
  const files = readdirSync(tel).sort();
  return { tel, files, runEvents: lines(join(tel, "run.ndjson")), events: files.filter((f) => f.endsWith(".tests.ndjson")).flatMap((f) => lines(join(tel, f))) };
};

test("suite telemetry: the run header names the host, the plan and the clock", () => {
  const dir = telemetryFixture();
  try {
    const r = run(dir, { SUITE_TELEMETRY_DIR: join(dir, "tel"), SECRET_TOKEN: CANARY });
    assert.notEqual(r.status, 0);
    const { files, runEvents } = readTelemetry(dir);
    assert.ok(files.includes("run.ndjson"));
    const header = runEvents[0];
    assert.equal(header.ev, "run");
    for (const k of ["node", "platform", "arch", "cpus", "concurrency", "deadline", "watchdogMs", "load1"]) assert.ok(k in header, k);
    assert.equal(runEvents.filter((e) => e.ev === "shard-exit").length, 2);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("suite telemetry: every per-test event carries the load and the platform it was measured on", () => {
  const dir = telemetryFixture();
  try {
    run(dir, { SUITE_TELEMETRY_DIR: join(dir, "tel"), SECRET_TOKEN: CANARY });
    const { events } = readTelemetry(dir);
    assert.ok(events.length > 0, "a run that recorded nothing cannot show a load on every line");
    for (const e of events) {
      assert.equal(typeof e.load1, "number");
      assert.equal(typeof e.platform, "string");
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("suite telemetry: passes are named per test and a failure is typed, timed and filed", () => {
  const dir = telemetryFixture();
  try {
    run(dir, { SUITE_TELEMETRY_DIR: join(dir, "tel"), SECRET_TOKEN: CANARY });
    const { events } = readTelemetry(dir);
    const names = (kind) => events.filter((e) => e.ev === kind).map((e) => e.name);
    assert.ok(names("pass").includes("alpha") && names("pass").includes("gamma"));
    const fail = events.find((e) => e.ev === "fail" && e.name === "broken");
    assert.ok(fail, "the failing test is recorded");
    assert.equal(typeof fail.failureType, "string");
    assert.equal(typeof fail.durationMs, "number");
    assert.equal(fail.file, join("test", "c.test.mjs"));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("suite telemetry: nothing from the environment or the assertion message is written", () => {
  const dir = makeFixtureTree("suite-telemetry-", "test", {
    "c.test.mjs": `import { test } from "node:test";\nimport assert from "node:assert/strict";\ntest("broken", () => assert.equal(1, 2, "${CANARY}"));\n`,
    ...PASSING,
  });
  try {
    const tel = join(dir, "tel");
    run(dir, { SUITE_TELEMETRY_DIR: tel, SECRET_TOKEN: CANARY });
    for (const f of readdirSync(tel)) assert.ok(!readFileSync(join(tel, f), "utf8").includes(CANARY), f);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("suite telemetry: a watchdog kill leaves parseable files that name the file that was running", () => {
  const dir = makeFixtureTree("suite-telemetry-", "test", {
    "a.test.mjs": `import { test } from "node:test";\ntest("quick", () => {});\n`,
    "b.test.mjs": `import { test } from "node:test";\ntest("wedged", () => new Promise((r) => setTimeout(r, 120000)));\n`,
  });
  try {
    const tel = join(dir, "tel");
    const r = run(dir, { SUITE_TELEMETRY_DIR: tel, SUITE_WATCHDOG_MS: "15000" });
    assert.notEqual(r.status, 0);
    assert.match(r.stderr, /WATCHDOG/);
    assert.ok(lines(join(tel, "run.ndjson")).some((e) => e.ev === "watchdog"));
    const fileEvents = lines(join(tel, "files.ndjson"));
    const kinds = (f) => fileEvents.filter((e) => e.file === join("test", f)).map((e) => e.ev);
    assert.deepEqual(kinds("a.test.mjs"), ["file-start", "file-end"]);
    assert.deepEqual(kinds("b.test.mjs"), ["file-start"]);
    for (const e of fileEvents) assert.ok(e.pid > 0 && typeof e.load1 === "number" && e.platform);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("suite telemetry: a clean run pairs every file-start with a file-end and gives a duration", () => {
  const dir = makeFixtureTree("suite-telemetry-", "test", PASSING);
  try {
    const tel = join(dir, "tel");
    assert.equal(run(dir, { SUITE_TELEMETRY_DIR: tel }).status, 0);
    const events = lines(join(tel, "files.ndjson"));
    for (const f of ["a.test.mjs", "b.test.mjs"]) {
      const mine = events.filter((e) => e.file === join("test", f));
      assert.deepEqual(mine.map((e) => e.ev), ["file-start", "file-end"]);
      assert.equal(mine[1].code, 0);
      assert.ok(mine[1].durationMs > 0);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("suite telemetry: a fixture env never inherits the outer run's telemetry dir or file-trace preload", () => {
  const outer = { SUITE_TELEMETRY_DIR: "/outer/tel", NODE_OPTIONS: "--no-warnings --require /x/.github/scripts/suite-filetrace.cjs --require /x/netguard.cjs" };
  const env = cleanFixtureEnv(outer);
  assert.equal(env.SUITE_TELEMETRY_DIR, undefined);
  assert.equal(env.NODE_OPTIONS, "--no-warnings --require /x/netguard.cjs");
});
