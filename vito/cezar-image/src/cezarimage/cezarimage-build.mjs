import { mkdtempSync, mkdirSync, copyFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { buildArgs, requireCleanTree, requirePinnedSha } from "./cezarimage-plan.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const IMAGE_ROOT = dirname(dirname(HERE));

export function prepareContext({ tree, sha, git, run, makeDir = () => mkdtempSync(join(tmpdir(), "cezarimage-")) }) {
  requirePinnedSha(sha);
  const head = git(tree, ["rev-parse", "HEAD"]);
  const porcelain = git(tree, ["status", "--porcelain"]);
  requireCleanTree({ head, porcelain, sha });
  const dir = makeDir();
  mkdirSync(join(dir, "cezar"), { recursive: true });
  mkdirSync(join(dir, "src", "cezarimage"), { recursive: true });
  run("sh", ["-c", `git -C "$1" archive "$2" | tar -x -C "$3"`, "sh", tree, sha, join(dir, "cezar")]);
  copyFileSync(join(IMAGE_ROOT, "Dockerfile"), join(dir, "Dockerfile"));
  for (const f of ["cezarimage-entry.mjs", "cezarimage-shared.mjs"]) {
    copyFileSync(join(HERE, f), join(dir, "src", "cezarimage", f));
  }
  return dir;
}

export function buildImage({ tree, sha, tag, docker, git, run, makeDir }) {
  const dir = prepareContext({ tree, sha, git, run, makeDir });
  try {
    const args = buildArgs({ sha, contextDir: dir, tag });
    docker(args);
    return { args, contextDir: dir };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
