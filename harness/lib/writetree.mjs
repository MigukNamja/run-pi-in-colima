import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

export function writeTree(root, files) {
  assert(typeof root === "string" && root.length > 0, `writeTree was told to write the ${Object.keys(files ?? {}).length} file(s) of a fixture tree into ${JSON.stringify(root)}, and an empty root writes them into wherever the suite happens to run — the scanner then reads a tree nobody built`);
  assert(files !== null && typeof files === "object" && !Array.isArray(files), `writeTree was handed ${JSON.stringify(files)} as the fixture tree, and only a name-to-text map says which path each file's bytes belong at`);
  for (const [name, text] of Object.entries(files)) {
    assert(typeof name === "string" && name.length > 0, `writeTree put a file of the fixture tree at ${JSON.stringify(name)}, and a blank name joins to the root itself — the write then replaces the directory the suite built`);
    mkdirSync(dirname(join(root, name)), { recursive: true });
    writeFileSync(join(root, name), text);
  }
}
