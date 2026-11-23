import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";

const SRC = new URL("../../src/", import.meta.url).pathname;

const walk = (dir) =>
  readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(join(dir, e.name)) : [join(dir, e.name)]));

test("no module under afk-run/src imports the afkparked.mjs entry", () => {
  const offenders = walk(SRC)
    .filter((f) => f.endsWith(".mjs") && f !== join(SRC, "afkparked.mjs"))
    .filter((f) => /from\s+["'][^"']*\/afkparked\.mjs["']|import\(\s*["'][^"']*\/afkparked\.mjs["']/.test(readFileSync(f, "utf8")));
  assert.deepEqual(offenders, []);
});

test("afkparked-lib.mjs does not import afkqueue", () => {
  assert.doesNotMatch(readFileSync(join(SRC, "afkparked-lib.mjs"), "utf8"), /afkqueue/);
});
