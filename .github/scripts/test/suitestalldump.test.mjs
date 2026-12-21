import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { cleanFixtureEnv } from "../suiteclone.mjs";
import { guardNodeOptions } from "../suite-guard.mjs";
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

test("the stall dumper takes its deadline and stall fraction from the timing owner", () => {
  const source = readFileSync(resolve(import.meta.dirname, "..", "suite-stalldump.cjs"), "utf8");
  assert.match(source, /require\("\.\/suite-timing\.cjs"\)/, `suite-stalldump.cjs is CommonJS, so it reads the suite deadline and the stall fraction through require of the timing owner instead of restating them; a restated copy drifts silently, and the dumper would then take its stall point from a deadline the suite is not running under`);
  assert.doesNotMatch(source, /const (?:DEFAULT_TIMEOUT_MS|STALL_NUMERATOR|STALL_DENOMINATOR) = \d/, `suite-stalldump.cjs restates a timing constant of its own; the owner .github/scripts/suite-timing.cjs is the one copy, so the two can no longer drift`);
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
