import { mkdtempSync, mkdirSync, copyFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { readPins, readTools } from "./cezarimage-pins.mjs";
import { buildArgs, requireCleanTree, requirePinnedSha } from "./cezarimage-plan.mjs";
import { sourcesDigest } from "./cezarimage-sources.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const IMAGE_ROOT = dirname(dirname(HERE));
const REPO_ROOT = dirname(dirname(IMAGE_ROOT));

export const contextCopies = () => [
  ["vito/cezar-image/Dockerfile", "Dockerfile"],
  ["vito/cezar-image/src/cezarimage/cezarimage-entry.mjs", "src/cezarimage/cezarimage-entry.mjs"],
  ["vito/cezar-image/src/cezarimage/cezarimage-forward.mjs", "src/cezarimage/cezarimage-forward.mjs"],
  ["vito/cezar-image/src/cezarimage/cezarimage-shared.mjs", "src/cezarimage/cezarimage-shared.mjs"],
  ["vito/cezar/image-install.sh", "image/image-install.sh"],
  ["vito/cezar/lib/tools.sh", "image/lib/tools.sh"],
  ["vito/cezar/lib/release.sh", "image/lib/release.sh"],
  ["vito/cezar/lib/tools.list", "image/lib/tools.list"],
];

export function prepareContext({ tree, sha, git, run, makeDir = () => mkdtempSync(join(tmpdir(), "cezarimage-")) }) {
  requirePinnedSha(sha);
  const head = git(tree, ["rev-parse", "HEAD"]);
  const porcelain = git(tree, ["status", "--porcelain"]);
  requireCleanTree({ head, porcelain, sha });
  const dir = makeDir();
  mkdirSync(join(dir, "cezar"), { recursive: true });
  for (const [, dst] of contextCopies()) mkdirSync(dirname(join(dir, dst)), { recursive: true });
  run("sh", ["-c", `git -C "$1" archive "$2" | tar -x -C "$3"`, "sh", tree, sha, join(dir, "cezar")]);
  for (const [src, dst] of contextCopies()) copyFileSync(join(REPO_ROOT, src), join(dir, dst));
  return dir;
}

export function buildImage({ tree, sha, tag, docker, git, run, makeDir, pins }) {
  const resolved = pins ?? readPins({ repoRoot: REPO_ROOT, run });
  readTools({ repoRoot: REPO_ROOT });
  const dir = prepareContext({ tree, sha, git, run, makeDir });
  try {
    const args = buildArgs({ sha, contextDir: dir, tag, pins: resolved, sources: sourcesDigest() });
    docker(args);
    return { args, contextDir: dir };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
