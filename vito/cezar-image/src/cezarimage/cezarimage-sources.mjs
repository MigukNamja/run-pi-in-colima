import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));

export const IMAGE_ROOT = dirname(dirname(HERE));

export const REPO_ROOT = dirname(dirname(IMAGE_ROOT));

export const SOURCE_FILES = [
  "vito/cezar-image/Dockerfile",
  "vito/cezar-image/src/cezarimage/cezarimage-entry.mjs",
  "vito/cezar-image/src/cezarimage/cezarimage-forward.mjs",
  "vito/cezar-image/src/cezarimage/cezarimage-shared.mjs",
  "vito/cezar/image-install.sh",
  "vito/cezar/lib/tools.sh",
  "vito/cezar/lib/release.sh",
  "vito/cezar/lib/tools.list",
  "vito/cezar/md2html.sh",
];

export function sourcesDigest({ root = REPO_ROOT, read = (p) => readFileSync(p, "utf8") } = {}) {
  const hash = createHash("sha256");
  for (const name of SOURCE_FILES) {
    hash.update(name).update("\0").update(read(join(root, name))).update("\0");
  }
  return hash.digest("hex").slice(0, 16);
}
