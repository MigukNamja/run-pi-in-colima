import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { cleanFixtureEnv } from "../suiteclone.mjs";
import { failingFiles, runSolo, soloRerun, flakyRecord, FLAKY_EXIT } from "../suite-solo.mjs";
import { spawnBackstopMs } from "../../../harness/lib/spawnbackstop.mjs";

const ROOT = resolve(import.meta.dirname, "..", "..", "..");
const TEST_PARALLEL = join(ROOT, "scripts", "test-parallel.mjs");

const cancelledTap = (file) => `TAP version 13
# Subtest: ${file}
not ok 1 - ${file}
  ---
  duration_ms: 120004.5
  type: 'test'
  location: '${file}:1:1'
  failureType: 'testTimeoutFailure'
  error: 'test timed out after 120000ms'
  ...
1..1
# tests 6
# pass 5
# fail 0
# cancelled 6
# skipped 0
`;

const locatedFailTap = (file) => `TAP version 13
# Subtest: bad
not ok 1 - bad
  ---
  duration_ms: 0.6
  type: 'test'
  location: '${file}:3:1'
  failureType: 'testCodeFailure'
  error: 'Expected values to be strictly equal'
  ...
# Subtest: good
ok 2 - good
  ---
  duration_ms: 0.1
  ...
1..2
# tests 2
# fail 1
# cancelled 0
`;

test("a timeout the shard summary counts under # cancelled, not # fail, still lands in the solo re-run", () => {
  const dir = mkdtempSync(join(tmpdir(), "solo-cancel-"));
  try {
    const file = join(dir, "slow.test.mjs");
    writeFileSync(file, "import { test } from \"node:test\";\n");
    const found = failingFiles(cancelledTap(file));
    assert.deepEqual(found.files, [file]);
    assert.equal(found.unattributed, 0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a not ok without a location line resolves by the file named on the line", () => {
  const dir = mkdtempSync(join(tmpdir(), "solo-inline-"));
  try {
    const file = join(dir, "slow.test.mjs");
    writeFileSync(file, "import { test } from \"node:test\";\n");
    const tap = `not ok 3 - slow.test.mjs\n  ...\n# cancelled 1\n`;
    const found = failingFiles(tap.replace("slow.test.mjs", file));
    assert.deepEqual(found.files, [file]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("an assertion failure attributes through its location line, and a missing file stays unattributed", () => {
  const dir = mkdtempSync(join(tmpdir(), "solo-locate-"));
  try {
    const file = join(dir, "bad.test.mjs");
    writeFileSync(file, "import { test } from \"node:test\";\n");
    assert.deepEqual(failingFiles(locatedFailTap(file)).files, [file]);
    const missing = locatedFailTap(join(dir, "gone.test.mjs"));
    const found = failingFiles(missing);
    assert.deepEqual(found.files, []);
    assert.equal(found.unattributed, 1);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("soloRerun keeps a solo failure as a failure and records a ledger line only for the file that passes alone", () => {
  const dir = mkdtempSync(join(tmpdir(), "solo-classify-"));
  try {
    const ledger = join(dir, "ledger.ndjson");
    const written = [];
    const outcome = soloRerun(["flaky.test.mjs", "bad.test.mjs"], {
      ledger,
      run: (f) => (f === "flaky.test.mjs" ? 0 : 1),
      write: (line) => written.push(line),
    });
    assert.deepEqual(outcome.flaky, ["flaky.test.mjs"]);
    assert.deepEqual(outcome.real, ["bad.test.mjs"]);
    const entry = JSON.parse(readFileSync(ledger, "utf8").trim());
    assert.equal(entry.type, "flaky-test");
    assert.equal(entry.test, "flaky.test.mjs");
    assert.ok(written.some((l) => l.includes("flaky: flaky.test.mjs")));
    assert.ok(!written.some((l) => l.includes("flaky: bad.test.mjs")));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("runSolo re-runs a passing file alone and returns 0 under the owner's bound", () => {
  const dir = mkdtempSync(join(tmpdir(), "solo-run-"));
  try {
    const file = join(dir, "quick.test.mjs");
    writeFileSync(file, "import { test } from \"node:test\";\ntest(\"quick\", () => {});\n");
    assert.equal(runSolo(file, { env: { ...cleanFixtureEnv(), SUITE_TEST_TIMEOUT_MS: "60000" } }), 0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("flakyRecord writes one ndjson line and survives an unwritable ledger by returning null", () => {
  const dir = mkdtempSync(join(tmpdir(), "solo-ledger-"));
  try {
    const ledger = join(dir, "sub", "flaky-ledger.ndjson");
    assert.equal(flakyRecord("a.test.mjs", { ledger, step: "npm-test" }), ledger);
    const entry = JSON.parse(readFileSync(ledger, "utf8").trim());
    assert.equal(entry.test, "a.test.mjs");
    assert.equal(flakyRecord("b.test.mjs", { ledger: join(dir, "second.ndjson") }), join(dir, "second.ndjson"));
    const ro = join(dir, "ro");
    mkdirSync(ro);
    chmodSync(ro, 0o555);
    assert.equal(flakyRecord("c.test.mjs", { ledger: join(ro, "nested", "x.ndjson") }), null);
    chmodSync(ro, 0o755);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

const unshardedTmpdir = () => tmpdir().replace(/\/suite-tmp-[^/]*(\/.*)?$/, "") || "/tmp";

const spawnTestParallel = (dir, env) =>
  spawnSync(process.execPath, [TEST_PARALLEL, join(dir, "*.test.mjs")], { cwd: dir, encoding: "utf8", timeout: spawnBackstopMs(), env: { ...cleanFixtureEnv(), TMPDIR: unshardedTmpdir(), ...env } });

test("a file that times out in a shard but passes solo ends FLAKY (exit 7) with the ledger line visible, not red", () => {
  const dir = mkdtempSync(join(tmpdir(), "solo-flaky-"));
  try {
    const ledger = join(dir, "ledger.ndjson");
    writeFileSync(
      join(dir, "loadbound.test.mjs"),
      `import { test } from "node:test";
test("load-bound", async () => {
  if (/suite-tmp-/.test(process.env.TMPDIR ?? "")) await new Promise((r) => setTimeout(r, 30000));
});
`,
    );
    writeFileSync(join(dir, "fast.test.mjs"), `import { test } from "node:test";\ntest("fast", () => {});\n`);
    const r = spawnTestParallel(dir, { SUITE_TEST_TIMEOUT_MS: "500", CEZAR_FLAKY_LEDGER: ledger });
    assert.equal(r.status, FLAKY_EXIT, `${r.stdout}\n${r.stderr}`);
    assert.match(r.stdout, /^# FLAKY: 1 test file .*loadbound\.test\.mjs/m);
    assert.match(r.stderr, /flaky: \S*loadbound\.test\.mjs failed in the shards but passes alone/);
    assert.match(r.stderr, /ledger/);
    const entry = JSON.parse(readFileSync(ledger, "utf8").trim());
    assert.equal(entry.type, "flaky-test");
    assert.match(entry.test, /loadbound\.test\.mjs$/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a file that fails in the shard and solo stays a failure at exit 1, never FLAKY", () => {
  const dir = mkdtempSync(join(tmpdir(), "solo-real-"));
  try {
    const ledger = join(dir, "ledger.ndjson");
    writeFileSync(
      join(dir, "bad.test.mjs"),
      `import { test } from "node:test";\nimport assert from "node:assert/strict";\ntest("bad", () => { assert.equal(1, 2); });\n`,
    );
    const r = spawnTestParallel(dir, { CEZAR_FLAKY_LEDGER: ledger });
    assert.equal(r.status, 1, `${r.stdout}\n${r.stderr}`);
    assert.match(r.stderr, /re-running \S*bad\.test\.mjs alone/);
    assert.doesNotMatch(r.stdout, /^# FLAKY/m);
    assert.doesNotMatch(r.stderr, /flaky: /);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a not ok quoted inside another failure's error block is not a shard result", () => {
  const tap = `not ok 96 - outer\n  ---\n  location: '/r/real.test.mjs:1:1'\n  error: |-\n    not ok 1 - /r/gone.test.mjs\n      location: '/r/gone.test.mjs:1:1'\n  code: 'x'\n  ...\n`;
  for (const present of [false, true]) {
    const found = failingFiles(tap, { exists: (f) => f === "/r/real.test.mjs" || (present && f === "/r/gone.test.mjs") });
    assert.deepEqual(found, { files: ["/r/real.test.mjs"], unattributed: 0 });
  }
});
