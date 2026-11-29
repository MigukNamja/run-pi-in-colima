/**
 * Seam: the "No GitHub Actions" rule in AGENTS.md — no tracked file under
 * .github/workflows or .github/actions, ever; the local hooks and
 * `npm run verify` are the floor.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { join, resolve } from "node:path";

const ROOT = resolve(import.meta.dirname, "..");

test("no tracked file lives under .github/workflows or .github/actions (AGENTS.md: No GitHub Actions)", () => {
  const r = spawnSync("git", ["ls-files", "--", ".github/workflows", ".github/actions"], { cwd: ROOT, encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
  const found = r.stdout.split("\n").filter(Boolean);
  assert.deepEqual(found, [], `GitHub Actions are forbidden here — see AGENTS.md "No GitHub Actions"; remove: ${found.join(", ")}`);
});

test("AGENTS.md carries the No GitHub Actions rule", () => {
  const text = readFileSync(join(ROOT, "AGENTS.md"), "utf8");
  assert.match(text, /^## No GitHub Actions$/m);
});
