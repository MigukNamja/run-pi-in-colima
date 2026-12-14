import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, copyFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { readPins, readTools } from "./cezarimage-pins.mjs";
import { buildArgs, requireCleanTree, requirePinnedSha } from "./cezarimage-plan.mjs";
import { REPO_ROOT, sourcesDigest } from "./cezarimage-sources.mjs";

export function contextCopies() {
  const copies = [
    ["vito/cezar-image/Dockerfile", "Dockerfile"],
    ["vito/cezar-image/src/cezarimage/cezarimage-entry.mjs", "src/cezarimage/cezarimage-entry.mjs"],
    ["vito/cezar-image/src/cezarimage/cezarimage-forward.mjs", "src/cezarimage/cezarimage-forward.mjs"],
    ["vito/cezar-image/src/cezarimage/cezarimage-shared.mjs", "src/cezarimage/cezarimage-shared.mjs"],
    ["vito/cezar/image-install.sh", "image/image-install.sh"],
    ["vito/cezar/lib/tools.sh", "image/lib/tools.sh"],
    ["vito/cezar/lib/release.sh", "image/lib/release.sh"],
    ["vito/cezar/lib/tools.list", "image/lib/tools.list"],
    ["vito/cezar/md2html.sh", "image/md2html.sh"],
  ];
  assert(copies.every((pair) => Array.isArray(pair) && pair.length === 2), `every context copy pairs a repo source with a context destination (got ${JSON.stringify(copies)}), and copyFileSync needs both halves of each pair`);
  assert(new Set(copies.map(([, dst]) => dst)).size === copies.length, `the ${copies.length} context copies land on distinct destinations, and two pairs onto one path would drop a file from the build context`);
  return copies;
}

export function prepareContext({ tree, sha, git, run, makeDir = () => mkdtempSync(join(tmpdir(), "cezarimage-")) }) {
  assert(typeof git === "function", `prepareContext asks ${typeof git} about the fork tree, and every caller hands it a runner that shells git -C <tree>`);
  assert(typeof makeDir === "function", `prepareContext builds its context in ${typeof makeDir}, and the default mkdtempSync lands the tree under the system tmpdir`);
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
  assert(typeof tree === "string", `buildImage builds ${typeof tree} as the fork tree, and git archive reads it as the checkout the pinned sha comes from`);
  assert(typeof docker === "function", `buildImage builds ${typeof docker} as its docker runner, and the CLI hands it the spawnSync wrapper that surfaces the failing step`);
  readTools({ repoRoot: REPO_ROOT });
  const dir = prepareContext({ tree, sha, git, run, makeDir });
  try {
    const resolved = pins ?? readPins({ repoRoot: REPO_ROOT, run });
    const args = buildArgs({ sha, contextDir: dir, tag, pins: resolved, sources: sourcesDigest() });
    docker(args);
    return { args, contextDir: dir };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
