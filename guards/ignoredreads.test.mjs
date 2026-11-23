import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";

const ROOT = resolve(import.meta.dirname, "..");
const SKIP_DIRS = /(^|\/)(node_modules|tmp|\.scratch|\.venv|\.vscode)(\/|$)/;
const FIXTURE_PROVISIONED = new Set([".sandcastle/known-container-red.json"]);

function git(args) {
  const r = spawnSync("git", args, { cwd: ROOT, encoding: "utf8", maxBuffer: 1 << 28 });
  assert.equal(r.status, 0, `git ${args.join(" ")} failed: ${r.stderr}`);
  return r.stdout.split("\0").filter(Boolean);
}

test("no test names an ignored path that the suite clone does not carry", () => {
  const ignored = git(["ls-files", "-z", "-o", "-i", "--exclude-standard"]).filter(
    (p) => !SKIP_DIRS.test(p) && !FIXTURE_PROVISIONED.has(p),
  );
  const tests = git(["ls-files", "-z", "*.test.mjs"]);
  const offenders = [];
  for (const t of tests) {
    const src = readFileSync(join(ROOT, t), "utf8");
    for (const p of ignored) if (src.includes(p)) offenders.push(`${t} reads ignored ${p}`);
  }
  assert.deepEqual(offenders, [], "a test reads a gitignored file the clone lacks; self-provision the fixture or allowlist it here with proof");
});
