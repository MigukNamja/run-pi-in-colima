import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";

const ROOT = resolve(import.meta.dirname, "..");
const PINNED = "18.9.0";
const read = (rel) => readFileSync(join(ROOT, rel), "utf8");

test("#916 dependency-cruiser is pinned to the exact version in package.json", () => {
  assert.equal(JSON.parse(read("package.json")).devDependencies["dependency-cruiser"], PINNED);
});

test("#916 the lockfile resolves dependency-cruiser to the pinned version", () => {
  const lock = JSON.parse(read("package-lock.json"));
  assert.equal(lock.packages["node_modules/dependency-cruiser"].version, PINNED);
});

test("#916 the installed dependency-cruiser is the pinned version", () => {
  assert.equal(JSON.parse(read("node_modules/dependency-cruiser/package.json")).version, PINNED);
});
