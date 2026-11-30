import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { spawnSync } from "node:child_process";

const ROOT = resolve(import.meta.dirname, "..");

export const entries = (text) => text.split("\n").map((l) => l.trim()).filter(Boolean);

export const problems = (list, tracked) => {
  const set = new Set(tracked);
  const seen = new Set();
  const out = [];
  for (const e of list) {
    if (seen.has(e)) out.push(`duplicate: ${e}`);
    seen.add(e);
    if (!/^\*anonymous\* max=\d+$/.test(e) && !set.has(e)) out.push(`not exactly one tracked file: ${e}`);
  }
  return out;
};

test("every baseline entry is one tracked test file by path equality, with no duplicates", () => {
  const tracked = spawnSync("git", ["ls-files"], { cwd: ROOT, encoding: "utf8" }).stdout.split("\n");
  const list = entries(readFileSync(resolve(ROOT, "scripts", "suite-orphan-baseline.txt"), "utf8"));
  assert.deepEqual(problems(list, tracked), []);
});

test("the check rejects a nonexistent, suffix-only or duplicated entry", () => {
  const tracked = ["a/b/x.test.mjs", "c/x.test.mjs"];
  assert.deepEqual(problems(["a/b/x.test.mjs", "*anonymous* max=60"], tracked), []);
  assert.deepEqual(problems(["a/b/gone.test.mjs"], tracked), ["not exactly one tracked file: a/b/gone.test.mjs"]);
  assert.deepEqual(problems(["x.test.mjs"], tracked), ["not exactly one tracked file: x.test.mjs"]);
  assert.deepEqual(problems(["c/x.test.mjs", "c/x.test.mjs"], tracked), ["duplicate: c/x.test.mjs"]);
});
