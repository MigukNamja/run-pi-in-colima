import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { cleanFixtureEnv } from "../suiteclone.mjs";
import { DEFAULT_TEST_TIMEOUT_MS, guardNodeOptions } from "../suite-guard.mjs";
import { spawnBackstopMs } from "../../../harness/lib/spawnbackstop.mjs";

const HANG = `import { test } from "node:test";
import { spawn } from "node:child_process";
test("hangs on a sleeper", async () => {
  const sleeper = spawn(process.execPath, ["-e", "setTimeout(()=>{},4000)"]);
  sleeper.on("error", () => {});
  await new Promise((r) => setTimeout(r, 30000));
});
`;

const runFixture = (dir, file, env) => {
  const e = { ...cleanFixtureEnv(), ...env, NODE_OPTIONS: guardNodeOptions({ reporter: "tap" }) };
  delete e.NODE_TEST_CONTEXT;
  const budget = e.SUITE_TEST_TIMEOUT_MS ? [`--test-timeout=${e.SUITE_TEST_TIMEOUT_MS}`] : [];
  return spawnSync(process.execPath, ["--test", ...budget, file], { cwd: dir, env: e, encoding: "utf8", timeout: spawnBackstopMs() });
};

test("a file killed by the deadline leaves its process tree in the suite log before the kill", () => {
  const dir = mkdtempSync(join(tmpdir(), "suite-stalldump-"));
  try {
    writeFileSync(join(dir, "hang.test.mjs"), HANG);
    mkdirSync(join(dir, "tel"));
    const r = runFixture(dir, "hang.test.mjs", { SUITE_STALLDUMP_MS: "1000", SUITE_TELEMETRY_DIR: join(dir, "tel"), SUITE_TEST_TIMEOUT_MS: "10000" });
    const log = readFileSync(join(dir, "tel", "stalldump.log"), "utf8");
    assert.match(log, /suite-stalldump: hang\.test\.mjs .* still running after 1s/);
    assert.match(log, /suite-stalldump: process tree:\n\s+pid \d+ up \S+ .*setTimeout/);
    assert.match(r.stdout, /testTimeoutFailure/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the stall dumper's own copy of the suite deadline is the seam's copy", () => {
  const source = readFileSync(resolve(import.meta.dirname, "..", "suite-stalldump.cjs"), "utf8");
  const found = source.match(/const DEFAULT_TIMEOUT_MS = (\d+);/);
  assert.ok(found, "suite-stalldump.cjs no longer declares DEFAULT_TIMEOUT_MS; the test that keeps its copy in step with the seam's has nothing to compare");
  assert.equal(Number(found[1]), DEFAULT_TEST_TIMEOUT_MS, `suite-stalldump.cjs computes its stall point from its own DEFAULT_TIMEOUT_MS because it is CommonJS and cannot import the seam, so the two copies drift silently; the dumper would then take its 5/6 point from a deadline the suite is not running under`);
});

test("a file that finishes before the threshold prints nothing", () => {
  const dir = mkdtempSync(join(tmpdir(), "suite-stalldump-"));
  try {
    writeFileSync(join(dir, "ok.test.mjs"), `import { test } from "node:test";\ntest("fast", () => {});\n`);
    const r = runFixture(dir, "ok.test.mjs", { SUITE_STALLDUMP_MS: "20000" });
    assert.equal(r.status, 0, r.stdout);
    assert.doesNotMatch(r.stdout + r.stderr, /suite-stalldump/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
