import assert from "node:assert/strict";

import { test } from "node:test";
import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { maskJs, extractBlocks } from "../../../../.github/scripts/assertions-gate.mjs";
import { normText, sha256Hex, runAssertionsGate, withAssertionsRepo, change } from "./assertions-helpers.mjs";

test("#648: an allowlist entry whose hash matches the normalized body passes; a stale hash is refused", () => {
  withAssertionsRepo((dir, g) => {
    change(dir, g, "listed.test.mjs", 'import { test } from "node:test";\ntest("asserts nothing, deliberately", () => {\n  const x = 1;\n});\n');
    const text = readFileSync(join(dir, "listed.test.mjs"), "utf8");
    const masked = maskJs(text);
    const block = extractBlocks(masked, text).find((b) => b.title.includes("deliberately"));
    const hash = sha256Hex(normText(text.slice(block.startIdx, block.endIdx)));
    mkdirSync(join(dir, ".github", "scripts"), { recursive: true });
    writeFileSync(join(dir, ".github", "scripts", "assertions-allowlist.json"), JSON.stringify([{ hash, because: "the fixture's deliberate block" }], null, 2));
    writeFileSync(join(dir, ".github", "scripts", "assertions-vetted.json"), "[]\n");
    g(["add", "-A"]);
    g(["commit", "-q", "-m", "list the block"]);
    const r = runAssertionsGate(["--base", "main"], dir);
    assert.equal(r.status, 0, r.out);
    writeFileSync(join(dir, ".github", "scripts", "assertions-allowlist.json"), JSON.stringify([{ hash: sha256Hex("stale"), because: "stale" }], null, 2));
    g(["add", "-A"]);
    g(["commit", "-q", "-m", "stale the entry"]);
    const stale = runAssertionsGate(["--base", "main"], dir);
    assert.equal(stale.status, 1, stale.out);
    assert.match(stale.stdout, /REFUSED listed\.test\.mjs:2/);
  });
});

test("#648: a vetted helper passes once, and any edit to the helper's file breaks the pin until it is re-vetted", () => {
  withAssertionsRepo((dir, g) => {
    writeFileSync(join(dir, "rowhelpers.mjs"), 'import assert from "node:assert/strict";\nexport function assertRowServed(row) {\n  assert.equal(row.status, 200);\n}\n');
    g(["add", "-A"]);
    g(["commit", "-q", "-m", "the helper module"]);
    const helperSha = sha256Hex(spawnSync("git", ["show", "HEAD:rowhelpers.mjs"], { cwd: dir, encoding: "utf8" }).stdout);
    mkdirSync(join(dir, ".github", "scripts"), { recursive: true });
    writeFileSync(join(dir, ".github", "scripts", "assertions-vetted.json"), JSON.stringify([{ file: "rowhelpers.mjs", name: "assertRowServed", sha256: helperSha, because: "the fixture's vetted helper" }], null, 2));
    writeFileSync(join(dir, ".github", "scripts", "assertions-allowlist.json"), "[]\n");
    change(dir, g, "vetted.test.mjs", 'import { test } from "node:test";\nimport { assertRowServed } from "./rowhelpers.mjs";\ntest("the documented row is served", () => {\n  assertRowServed({ status: 200 });\n});\n');
    const r = runAssertionsGate(["--base", "main"], dir);
    assert.equal(r.status, 0, r.out);
    writeFileSync(join(dir, "rowhelpers.mjs"), 'import assert from "node:assert/strict";\nexport function assertRowServed(row) {\n  assert.equal(row.status, 201);\n}\n');
    g(["add", "-A"]);
    g(["commit", "-q", "-m", "edit the helper"]);
    const stale = runAssertionsGate(["--base", "main"], dir);
    assert.equal(stale.status, 1, stale.out);
    assert.match(stale.stdout, /REFUSED vetted\.test\.mjs:3/);
    assert.match(stale.stdout, /content changed since vetting \(sha256 mismatch\) — re-vet the entry/);
    writeFileSync(join(dir, "rowhelpers.mjs"), "export function assertRowServed(row) {\n  row.served = true;\n}\n");
    g(["add", "-A"]);
    g(["commit", "-q", "-m", "gut the helper"]);
    const guttedSha = sha256Hex(spawnSync("git", ["show", "HEAD:rowhelpers.mjs"], { cwd: dir, encoding: "utf8" }).stdout);
    writeFileSync(join(dir, ".github", "scripts", "assertions-vetted.json"), JSON.stringify([{ file: "rowhelpers.mjs", name: "assertRowServed", sha256: guttedSha, because: "re-vetted against the gutted body" }], null, 2));
    g(["add", "-A"]);
    g(["commit", "-q", "-m", "re-vet against the gutted body"]);
    const gutted = runAssertionsGate(["--base", "main"], dir);
    assert.equal(gutted.status, 1, gutted.out);
    assert.match(gutted.stdout, /no assertion token in its body in rowhelpers\.mjs/, "a re-vetted entry whose target stopped asserting is still refused");
  });
});
