import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ROOT } from "./afkslicefixture.mjs";
import { cpTree } from "./cptree.mjs";

const link = (from, to, skip) => {
  assert(typeof from === "string" && typeof to === "string", `link was told to mirror ${JSON.stringify(from)} into ${JSON.stringify(to)} while skipping ${JSON.stringify(skip)}, and both ends are handed to readdirSync and symlinkSync as paths — a value that is not text is stringified into a path that does not exist`);
  mkdirSync(to, { recursive: true });
  for (const name of readdirSync(from)) if (name !== skip) symlinkSync(join(from, name), join(to, name));
  assert(readdirSync(to).length > 0, `link mirrored ${JSON.stringify(from)} into ${JSON.stringify(to)} and left the mirror holding nothing, and every mutant root is built out of these mirrors — an empty directory reads as a deliberately stripped tree rather than as a mirror that found no entries`);
};

export function mutantRoot(key) {
  assert(typeof key === "string" && key.length > 0, `mutantRoot was asked to drop the wiring line that prints ${JSON.stringify(key)}, and the line is matched as print L("<key>") — an empty key matches no line, so the mutant comes out unmutated and the run reports a mutation that never happened`);
  const root = mkdtempSync(join(tmpdir(), "afkslice-mutant-"));
  link(ROOT, root, "bin");
  link(join(ROOT, "bin"), join(root, "bin"), "lib");
  link(join(ROOT, "bin", "lib"), join(root, "bin", "lib"), "slice");
  link(join(ROOT, "bin", "lib", "slice"), join(root, "bin", "lib", "slice"), "afkslicelib");
  const lib = join(root, "bin", "lib", "slice", "afkslicelib");
  cpTree(join(ROOT, "bin", "lib", "slice", "afkslicelib"), lib, { recursive: true });
  const wiring = join(lib, "wiring.sh");
  const lines = readFileSync(wiring, "utf8").split("\n");
  const kept = lines.filter((l) => l.trim() !== `print L("${key}")`);
  writeFileSync(wiring, kept.join("\n"));
  const dropped = lines.length - kept.length;
  assert(dropped > 0, `mutantRoot rebuilt ${JSON.stringify(wiring)} looking for the line print L("${key}") and dropped ${JSON.stringify(dropped)} of ${JSON.stringify(lines.length)} lines, and a mutant that keeps the line it came to remove is indistinguishable from the unmutated tree — the run would report a mutation it never applied`);
  return { root, dropped };
}
