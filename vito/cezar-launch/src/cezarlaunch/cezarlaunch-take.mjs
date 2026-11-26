import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { CezarLaunchError, CONTAINER_UID } from "./cezarlaunch-shared.mjs";
import { cloneDir, WORK_TARGET } from "./cezarlaunch-clone.mjs";

export const OUT_TARGET = "/out";
export const TAKE_NAMESPACE = "refs/vito/agent";

const BUNDLE_SCRIPT = [
  "set -euo pipefail",
  `export GIT_CONFIG_NOSYSTEM=1 GIT_CONFIG_GLOBAL=/dev/null`,
  `git -c safe.directory='*' -C ${WORK_TARGET}/clone bundle create ${OUT_TARGET}/take.bundle --branches --tags`,
].join("\n");

export function bundleArgs({ tag, cloneRoot, outDir }) {
  return [
    "run", "--rm", "--network", "none", "--user", String(CONTAINER_UID),
    "--read-only", "--cap-drop", "ALL", "--security-opt", "no-new-privileges",
    "--tmpfs", "/tmp:mode=1777,size=16m", "-e", "HOME=/tmp",
    "-v", `${cloneRoot}:${WORK_TARGET}:ro`, "-v", `${outDir}:${OUT_TARGET}:rw`,
    "--entrypoint", "bash", tag, "-c", BUNDLE_SCRIPT,
  ];
}

export function fetchArgs({ bundlePath }) {
  return [
    "-c", "fetch.fsckObjects=true", "-c", "transfer.fsckObjects=true",
    "-c", "core.fsmonitor=false", "-c", "fetch.recurseSubmodules=false",
    "fetch", "--quiet", "--no-tags", "--no-recurse-submodules", bundlePath,
    `+refs/heads/*:${TAKE_NAMESPACE}/heads/*`, `+refs/tags/*:${TAKE_NAMESPACE}/tags/*`,
  ];
}

const HEADER = /^# v[23] git bundle\n/;

function safeCopy({ fs, from, to }) {
  const st = fs.lstatSync(from, { throwIfNoEntry: false });
  if (!st) throw new CezarLaunchError("the container produced no bundle");
  if (!st.isFile()) throw new CezarLaunchError("the bundle is not a regular file");
  const head = Buffer.alloc(20);
  const fd = fs.openSync(from, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0));
  try { fs.readSync(fd, head, 0, 20, 0); } finally { fs.closeSync(fd); }
  if (!HEADER.test(head.toString("latin1"))) throw new CezarLaunchError("the file is not a git bundle");
  fs.copyFileSync(from, to);
}

export function takeCommits({ repo, home, tag, docker, git, fs, tmp = tmpdir() }) {
  const root = cloneDir({ home, repo });
  if (!fs.existsSync(join(root, "clone", ".git"))) throw new CezarLaunchError(`no agent clone at ${join(root, "clone")}`);
  const outDir = fs.mkdtempSync(join(tmp, "vito-take-"));
  const safeDir = fs.mkdtempSync(join(tmp, "vito-take-safe-"));
  try {
    docker(bundleArgs({ tag, cloneRoot: root, outDir }));
    const bundlePath = join(safeDir, "take.bundle");
    safeCopy({ fs, from: join(outDir, "take.bundle"), to: bundlePath });
    git(["bundle", "verify", bundlePath], { cwd: resolve(repo) });
    git(fetchArgs({ bundlePath }), { cwd: resolve(repo) });
    return { namespace: TAKE_NAMESPACE };
  } finally {
    fs.rmSync(outDir, { recursive: true, force: true });
    fs.rmSync(safeDir, { recursive: true, force: true });
  }
}
