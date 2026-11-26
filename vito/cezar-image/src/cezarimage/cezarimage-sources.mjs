import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));

export const IMAGE_ROOT = dirname(dirname(HERE));

export const SOURCE_FILES = [
  "Dockerfile",
  "src/cezarimage/cezarimage-entry.mjs",
  "src/cezarimage/cezarimage-forward.mjs",
  "src/cezarimage/cezarimage-shared.mjs",
];

export function sourcesDigest({ root = IMAGE_ROOT, read = (p) => readFileSync(p, "utf8") } = {}) {
  const hash = createHash("sha256");
  for (const name of SOURCE_FILES) {
    hash.update(name).update("\0").update(read(join(root, name))).update("\0");
  }
  return hash.digest("hex").slice(0, 16);
}
