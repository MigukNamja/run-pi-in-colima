import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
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

export function sourcesDigest({ root = REPO_ROOT, read = (p) => readFileSync(resolve(root, p), "utf8") } = {}) {
  assert(typeof read === "function", `sourcesDigest hashes ${typeof read}, and every source file is read as text the sha256 folds in SOURCE_FILES order`);
  assert(typeof root === "string", `sourcesDigest walks ${typeof root}, and join(root, name) needs the repo root the source paths hang off`);
  const hash = createHash("sha256");
  for (const name of SOURCE_FILES) {
    hash.update(name).update("\0").update(read(join(root, name))).update("\0");
  }
  const digest = hash.digest("hex").slice(0, 16);
  assert(digest.length === 16, `sourcesDigest answers ${JSON.stringify(digest)}, and the image label carries exactly 16 hex chars for a rebuild to compare against`);
  return digest;
}
