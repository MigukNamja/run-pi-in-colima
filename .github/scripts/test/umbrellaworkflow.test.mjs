import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";

const ROOT = resolve(import.meta.dirname, "..", "..", "..");
const yml = readFileSync(join(ROOT, ".github", "workflows", "umbrella-settle.yml"), "utf8");
const straggler = readFileSync(join(ROOT, ".github", "scripts", "straggler-close.sh"), "utf8");

test("#1001 umbrella-settle: issues closed and reopened start it, on the default token", () => {
  assert.match(yml, /^on:\s*\n\s+issues:\s*\n\s+types: \[[^\]]*\bclosed\b[^\]]*\breopened\b|^on:\s*\n\s+issues:\s*\n\s+types: \[[^\]]*\breopened\b[^\]]*\bclosed\b/m);
  assert.match(yml, /issues: write/);
  assert.match(yml, /GH_TOKEN: \$\{\{ github\.token \}\}/);
  assert.match(yml, /continue-on-error: true/);
});

test("#1001 umbrella-settle: the concurrency group is keyed on the parent number and never cancels a run", () => {
  assert.match(yml, /group: umbrella-settle-\$\{\{ needs\.parent\.outputs\.parent \}\}/);
  assert.match(yml, /cancel-in-progress: false/);
  assert.match(yml, /fetch-depth: 0/);
});

test("#1001 straggler-close walks up to the umbrella in the same process after each close", () => {
  assert.match(straggler, /gh issue close[\s\S]*settle-parents\.mjs settle "\$num"/);
});

test("#1001 settle-parents refuses a bad issue number and an unknown verb without changing anything", async () => {
  const { spawnSync } = await import("node:child_process");
  const script = new URL("../settle-parents.mjs", import.meta.url).pathname;
  for (const args of [["parent", "x"], ["settle", "0"], ["bogus", "5"]]) {
    const r = spawnSync(process.execPath, [script, ...args], { encoding: "utf8" });
    assert.equal(r.status, 0);
    assert.equal(r.stdout, "");
    assert.match(r.stderr, /settle-parents: .* — nothing changed/);
  }
});
