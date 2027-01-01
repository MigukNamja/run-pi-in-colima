import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { join, resolve } from "node:path";

const ROOT = resolve(import.meta.dirname, "..");
const ALLOWED_WORKFLOWS = new Set([".github/workflows/secrets.yml"]);

test("no tracked file lives under .github/workflows or .github/actions but the hosted gitleaks mirror (AGENTS.md: No GitHub Actions)", () => {
  const r = spawnSync("git", ["ls-files", "--", ".github/workflows", ".github/actions"], { cwd: ROOT, encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
  const found = r.stdout.split("\n").filter(Boolean).filter((p) => !ALLOWED_WORKFLOWS.has(p));
  assert.deepEqual(found, [], `GitHub Actions are forbidden here — see AGENTS.md "No GitHub Actions"; the only allowed file is the hosted gitleaks mirror; remove: ${found.join(", ")}`);
});

test("the one allowed workflow is the hosted gitleaks mirror, and it judges secrets over the pushed range", () => {
  const text = readFileSync(join(ROOT, ".github/workflows/secrets.yml"), "utf8");
  assert.match(text, /^name: secrets$/m);
  assert.match(text, /gitleaks git --redact/);
});

test("AGENTS.md carries the No GitHub Actions rule", () => {
  const text = readFileSync(join(ROOT, "AGENTS.md"), "utf8");
  assert.match(text, /^## No GitHub Actions$/m);
});
