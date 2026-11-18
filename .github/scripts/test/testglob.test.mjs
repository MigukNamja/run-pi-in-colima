import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { spawnSync } from "node:child_process";
import { repoFiles } from "../../../harness/lib/repofiles.mjs";

const ROOT = resolve(import.meta.dirname, "..", "..", "..");

function testFiles() {
  return repoFiles(["*.test.mjs"], ROOT);
}

test("the npm-test globs sweep every *.test.mjs in the tree — a new service folder joins by name or its suites silently never run (#679: an unstaged one counts)", () => {
  const pkg = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8"));
  const raw = pkg.scripts.test.match(/"([^"]+\.test\.mjs)"/g) ?? [];
  const globs = raw.map((g) => g.slice(1, -1));
  assert.ok(globs.length >= 1, "the test script carries explicit .test.mjs globs (never a bare or recursive sweep)");
  const regexes = globs.map((g) => {
    const m = g.match(/^(.*)\/\*\.test\.mjs$/);
    assert.ok(m, `each glob is a flat one-directory sweep, got "${g}"`);
    return new RegExp(`^${m[1].replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}/[^/]+\\.test\\.mjs$`);
  });
  for (const file of testFiles()) {
    assert.ok(
      regexes.some((re) => re.test(file)),
      `${file} is matched by no npm-test glob (${globs.join(" ")}) — add the folder's pattern to package.json or its suites never run`,
    );
  }
});
