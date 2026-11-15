import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

test("a registered teardown runs on SIGINT and the process exits with the signal code", () => {
  const moduleUrl = pathToFileURL(join(import.meta.dirname, "..", "src", "provider-shutdown.mjs")).href;
  const dir = mkdtempSync(join(tmpdir(), "shutdown-signal-"));
  const marker = join(dir, "torn-down");
  const child = [
    `const { registerShutdown } = await import(${JSON.stringify(moduleUrl)});`,
    `const { writeFileSync } = await import("node:fs");`,
    `registerShutdown(() => writeFileSync(${JSON.stringify(marker)}, "done"));`,
    `process.kill(process.pid, "SIGINT");`,
    `setInterval(() => {}, 1000);`,
  ].join("\n");
  const result = spawnSync(process.execPath, ["--input-type=module", "-e", child], { timeout: 15_000 });
  try {
    assert.equal(result.status, 1, `expected the SIGINT exit code 1, got ${result.status}: ${result.stderr}`);
    assert.equal(existsSync(marker), true, "the teardown must have run before the exit");
    assert.equal(readFileSync(marker, "utf8"), "done");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
