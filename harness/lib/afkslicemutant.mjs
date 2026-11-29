import { mkdirSync, mkdtempSync, readdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ROOT } from "./afkslicefixture.mjs";
import { cpTree } from "./cptree.mjs";

const link = (from, to, skip) => {
  mkdirSync(to, { recursive: true });
  for (const name of readdirSync(from)) if (name !== skip) symlinkSync(join(from, name), join(to, name));
};

export function mutantRoot(key) {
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
  return { root, dropped: lines.length - kept.length };
}
