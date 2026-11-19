import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";

const ROOT = resolve(import.meta.dirname, "..");
const tracked = spawnSync("git", ["ls-files", ".github", ".githooks", "package.json"], { cwd: ROOT, encoding: "utf8" }).stdout.split("\n").filter(Boolean);

test("#849: no verify-local step, hook, workflow or package script invokes prefixscan --fix", () => {
  assert.ok(tracked.length > 0);
  for (const path of tracked) {
    const text = readFileSync(join(ROOT, path), "utf8");
    assert.doesNotMatch(text, /prefixscan(\.py)?[^\n]*--fix/, `${path} calls the mover`);
  }
});
