import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { cleanFixtureEnv } from "../suiteclone.mjs";
import { guardNodeOptions } from "../suite-guard.mjs";

const HANG = `import { test } from "node:test";
import { spawn } from "node:child_process";
test("hangs on a sleeper", async () => {
  const sleeper = spawn(process.execPath, ["-e", "setTimeout(()=>{},30000)"]);
  sleeper.on("error", () => {});
  await new Promise((r) => setTimeout(r, 30000));
});
`;

test("a file killed by the deadline leaves its process tree in the suite log before the kill", () => {
  const dir = mkdtempSync(join(tmpdir(), "suite-stalldump-"));
  try {
    writeFileSync(join(dir, "hang.test.mjs"), HANG);
    mkdirSync(join(dir, "tel"));
    const env = { ...cleanFixtureEnv(), SUITE_STALLDUMP_MS: "1000", SUITE_TELEMETRY_DIR: join(dir, "tel"), NODE_OPTIONS: guardNodeOptions("") };
    delete env.NODE_TEST_CONTEXT;
    const r = spawnSync(process.execPath, ["--test", "--test-timeout=10000", "hang.test.mjs"], { cwd: dir, env, encoding: "utf8", timeout: 60000 });
    const log = readFileSync(join(dir, "tel", "stalldump.log"), "utf8");
    assert.match(log, /suite-stalldump: hang\.test\.mjs .* still running after 1s/);
    assert.match(log, /suite-stalldump: process tree:\n\s+pid \d+ up \S+ .*setTimeout/);
    assert.match(r.stdout, /testTimeoutFailure/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a file that finishes before the threshold prints nothing", () => {
  const dir = mkdtempSync(join(tmpdir(), "suite-stalldump-"));
  try {
    writeFileSync(join(dir, "ok.test.mjs"), `import { test } from "node:test";\ntest("fast", () => {});\n`);
    const env = { ...cleanFixtureEnv(), SUITE_STALLDUMP_MS: "20000", NODE_OPTIONS: guardNodeOptions("") };
    delete env.NODE_TEST_CONTEXT;
    const r = spawnSync(process.execPath, ["--test", "ok.test.mjs"], { cwd: dir, env, encoding: "utf8", timeout: 60000 });
    assert.equal(r.status, 0, r.stdout);
    assert.doesNotMatch(r.stdout + r.stderr, /suite-stalldump/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
