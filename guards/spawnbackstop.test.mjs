import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { spawnBackstopMs, BACKSTOP_MARGIN_MS } from "../harness/lib/spawnbackstop.mjs";

const ROOT = resolve(import.meta.dirname, "..");

test("the backstop is the suite deadline minus the margin, so raising the deadline raises it", () => {
  assert.equal(spawnBackstopMs({}), 120000 - BACKSTOP_MARGIN_MS);
  assert.equal(spawnBackstopMs({ SUITE_TEST_TIMEOUT_MS: "300000" }), 300000 - BACKSTOP_MARGIN_MS);
});

test("a tiny deadline never yields a non-positive backstop", () => {
  assert.ok(spawnBackstopMs({ SUITE_TEST_TIMEOUT_MS: "1000" }) > 0);
});

test("no test file or harness helper hand-picks a child-process time limit", () => {
  const files = execFileSync("git", ["ls-files", "*.test.mjs", "*/test/*.mjs", "test/*.mjs", "harness/lib/*.mjs", "*/test/lib/*.mjs", "*.acceptance.mjs"], { cwd: ROOT, encoding: "utf8" })
    .split("\n").filter(Boolean);
  const found = [];
  for (const f of files) {
    readFileSync(join(ROOT, f), "utf8").split("\n").forEach((line, i) => {
      if (/timeout:\s*[0-9][0-9_]*/.test(line) && !f.endsWith("guards/spawnbackstop.test.mjs")) found.push(`${f}:${i + 1}`);
    });
  }
  assert.deepEqual(found, [], "use spawnBackstopMs() from harness/lib/spawnbackstop.mjs, or name the bound under test");
});
