import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

export function makeFixtureTree(prefix, subdir, files) {
  assert(
    typeof prefix === "string" && prefix.length > 0,
    `makeFixtureTree made its scratch under ${JSON.stringify(prefix)}, and the prefix is the only thing tying a leftover directory to the suite that made it — an empty one leaves the residue anonymous and the sweep cannot name it`,
  );
  assert(
    typeof subdir === "string" && subdir.length > 0,
    `makeFixtureTree was told to put the tree's files in ${JSON.stringify(subdir)}, and the caller hands that same name to the runner as a glob — an empty one scatters the files at the tree root, where the runner's glob matches nothing and the suite passes on an empty run`,
  );
  assert(
    typeof files === "object" && files !== null && !Array.isArray(files),
    `makeFixtureTree writes ${JSON.stringify(files)} as the tree's files, keyed by file name and valued by file body, and an array is iterated by index while a string is iterated by character — the tree fills with single-character names the runner never globs`,
  );
  const dir = mkdtempSync(join(tmpdir(), prefix));
  mkdirSync(join(dir, subdir));
  for (const [name, body] of Object.entries(files)) writeFileSync(join(dir, subdir, name), body);
  return dir;
}