import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { cleanFixtureEnv } from "../suiteclone.mjs";
import { spawnBackstopMs } from "../../../harness/lib/spawnbackstop.mjs";

const TEST_PARALLEL = join(resolve(import.meta.dirname, "..", "..", ".."), "scripts", "test-parallel.mjs");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function waitFor(cond, limitMs) {
  const end = Date.now() + limitMs;
  while (!cond() && Date.now() < end) await sleep(10);
  return cond();
}
const spawnTestParallel = (dir, env) =>
  spawnSync(process.execPath, [TEST_PARALLEL, join(dir, "*.test.mjs")], { cwd: dir, encoding: "utf8", timeout: spawnBackstopMs(), env: { ...cleanFixtureEnv(), ...env } });
test("the watchdog kill takes the shard's whole process group, so no descendant outlives the run", async () => {
  const dir = mkdtempSync(join(tmpdir(), "hb-group-"));
  try {
    const pidFile = join(dir, "grandchild.pid");
    writeFileSync(
      join(dir, "stuck.test.mjs"),
      `import { test } from "node:test";
import { spawn } from "node:child_process";
import { writeFileSync } from "node:fs";
test("stuck", async () => {
  const gc = spawn(process.execPath, ["-e", "setTimeout(() => {}, 60000)"], { stdio: "ignore" });
  writeFileSync(${JSON.stringify(pidFile)}, String(gc.pid));
  await new Promise((r) => setTimeout(r, 60000));
});
`,
    );
    writeFileSync(join(dir, "fast.test.mjs"), `import { test } from "node:test";\ntest("fast", () => {});\n`);
    const r = spawnTestParallel(dir, { SUITE_WATCHDOG_MS: "8000" });
    const reaped = r.stderr.includes("suite-supervisor: exit 8");
    assert.ok([1, 8].includes(r.status) && reaped === (r.status === 8), `a watchdog kill fails the run — 1, or 8 when the supervisor reaped the shard's descendant too, and the code never contradicts the naming line — never a pass or a skip: ${r.stderr}`);
    const pid = Number(readFileSync(pidFile, "utf8"));
    const gone = await waitFor(() => !/^[^Zz]/.test(spawnSync("ps", ["-o", "stat=", "-p", String(pid)], { encoding: "utf8" }).stdout.trim()), 3000);
    assert.ok(gone, `grandchild ${pid} survived the watchdog kill`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
