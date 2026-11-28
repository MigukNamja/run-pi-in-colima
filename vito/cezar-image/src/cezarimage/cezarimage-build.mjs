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
const IMAGE_TOOLS = [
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
  mkdirSync(join(dir, "src", "cezarimage"), { recursive: true });
  mkdirSync(join(dir, "image", "lib"), { recursive: true });
  run("sh", ["-c", `git -C "$1" archive "$2" | tar -x -C "$3"`, "sh", tree, sha, join(dir, "cezar")]);
  copyFileSync(join(IMAGE_ROOT, "Dockerfile"), join(dir, "Dockerfile"));
  for (const f of ["cezarimage-entry.mjs", "cezarimage-forward.mjs", "cezarimage-shared.mjs"]) {
    copyFileSync(join(HERE, f), join(dir, "src", "cezarimage", f));
  }
  for (const [src, dst] of IMAGE_TOOLS) {
    copyFileSync(join(REPO_ROOT, src), join(dir, dst));
  }
  return dir;
}

export function buildImage({ tree, sha, tag, docker, git, run, makeDir, pins }) {
  const resolved = pins ?? readPins({ repoRoot: REPO_ROOT, run });
  readTools({ repoRoot: REPO_ROOT });
  const dir = prepareContext({ tree, sha, git, run, makeDir });
  try {
    const args = buildArgs({ sha, contextDir: dir, tag, pins: resolved, sources: sourcesDigest({ root: dir }) });
    docker(args);
    return { args, contextDir: dir };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
