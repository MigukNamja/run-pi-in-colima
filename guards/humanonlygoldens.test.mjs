import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";

const ROOT = resolve(import.meta.dirname, "..");
const SET = join(ROOT, ".github", "scripts", "human-only-paths.json");

test("the image goldens the templategolden pin compares against are declared beside the pin — a re-frozen golden defeats the pin (#862)", () => {
  const declared = new Set(JSON.parse(readFileSync(SET, "utf8")).paths.map((e) => e.path));
  for (const golden of ["Dockerfile.afk.golden", "Dockerfile.golden", "entrypoint.sh.golden"]) {
    assert.ok(declared.has(`harness/fixtures/templates/${golden}`), `${golden} is the byte-frozen image golden and must be declared human-only`);
  }
});
