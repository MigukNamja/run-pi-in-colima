import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const INSTALLER = resolve(import.meta.dirname, "..", "bin", "init-repo.sh");
const PHASE = resolve(import.meta.dirname, "..", "bin", "lib", "slice", "interactiveslice.sh"), STAGE = resolve(import.meta.dirname, "..", "bin", "lib", "slice", "interactiveslicelib", "stage.sh");
const IBUILD = resolve(import.meta.dirname, "..", "bin", "lib", "image", "interactivebuild.sh");

test("PI_CONFIG_FILES is defined exactly once, with both entries", () => {
  const src = readFileSync(INSTALLER, "utf8");
  const defs = src.match(/^PI_CONFIG_FILES=\(/gm);
  assert.ok(defs, "the array must be defined");
  assert.equal(defs.length, 1, `the list must be defined exactly once (merge residue, M16); found ${defs.length}`);
  const def = src.match(/^PI_CONFIG_FILES=\(([\s\S]*?)^\)/m);
  assert.ok(def, "the surviving definition must parse");
  assert.ok(/"APPEND_SYSTEM\.md"/.test(def[1]), "APPEND_SYSTEM.md must stay in the list");
  assert.ok(/"AGENTS\.md"/.test(def[1]), "AGENTS.md must stay in the list");
});

test("both PI_CONFIG_FILES consumers still read the array", () => {
  const src = readFileSync(PHASE, "utf8") + "\n" + readFileSync(STAGE, "utf8") + "\n" + readFileSync(IBUILD, "utf8");
  const reads = src.match(/\$\{PI_CONFIG_FILES\[@\]\+"\$\{PI_CONFIG_FILES\[@\]\}"/g);
  assert.ok(reads, "consumers must keep the bash-3.2-safe expansion");
  assert.equal(reads.length, 2, "the scaffold context and the image bake both consume the list");
});
