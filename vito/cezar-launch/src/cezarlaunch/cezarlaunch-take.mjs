import assert from "node:assert/strict";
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
  assert(typeof tag === "string", `bundleArgs runs the bundler out of the image ${JSON.stringify(tag)}, and takeCommits hands it the tag requireImage verified`);
  const args = [
    "run", "--rm", "--network", "none", "--user", String(CONTAINER_UID),
    "--read-only", "--cap-drop", "ALL", "--security-opt", "no-new-privileges",
    "--tmpfs", "/tmp:mode=1777,size=16m", "-e", "HOME=/tmp",
    "-v", `${cloneRoot}:${WORK_TARGET}:ro`, "-v", `${outDir}:${OUT_TARGET}:rw`,
    "--entrypoint", "bash", tag, "-c", BUNDLE_SCRIPT,
  ];
  assert(args.some((a, i) => i > 0 && args[i - 1] === "-v" && a === `${cloneRoot}:${WORK_TARGET}:ro`), `bundleArgs assembled ${JSON.stringify(args)} without mounting the clone root read-only at ${WORK_TARGET}, and the bundle script reads the clone from that path`);
  return args;
}

export function fetchArgs({ bundlePath }) {
  assert(typeof bundlePath === "string", `fetchArgs fetches ${JSON.stringify(bundlePath)}, and takeCommits hands it the bundle it copied out of the container`);
  const args = [
    "-c", "fetch.fsckObjects=true", "-c", "transfer.fsckObjects=true",
    "-c", "core.fsmonitor=false", "-c", "fetch.recurseSubmodules=false",
    "fetch", "--quiet", "--no-tags", "--no-recurse-submodules", bundlePath,
    `+refs/heads/*:${TAKE_NAMESPACE}/heads/*`, `+refs/tags/*:${TAKE_NAMESPACE}/tags/*`,
  ];
  assert(args.includes(bundlePath), `fetchArgs assembled ${JSON.stringify(args)} without the bundle path, so the fetch would have read the repository instead of the container's bundle`);
  return args;
}

const HEADER = /^# v[23] git bundle\n/;
const COPY_CHUNK = 1024 * 1024;

function copyWhole({ fs, fd, to, size }) {
  assert(typeof size === "number" && Number.isFinite(size), `copyWhole copies ${JSON.stringify(size)} bytes out of the container's bundle, and safeCopy hands it the size the file reported`);
  const out = fs.openSync(to, "w", 0o600);
  let copied = 0;
  try {
    const chunk = Buffer.alloc(COPY_CHUNK);
    for (let at = 0; at < size; ) {
      const n = fs.readSync(fd, chunk, 0, Math.min(chunk.length, size - at), at);
      if (n === 0) break;
      fs.writeSync(out, chunk, 0, n);
      copied += n;
      at += n;
    }
  } finally { fs.closeSync(out); }
  assert(copied === size, `copyWhole wrote ${copied} of the ${size} bytes into ${to}, and a short copy leaves a bundle the host's git will not accept`);
}

function safeCopy({ fs, from, to }) {
  assert(typeof from === "string", `safeCopy reads the bundle ${JSON.stringify(from)} out of the container's output directory, and takeCommits hands it the file docker wrote there`);
  assert(to !== from, `safeCopy was asked to copy ${JSON.stringify(from)} onto itself, and the take reads the plain file the container wrote instead of whatever it was replaced with`);
  let fd;
  try {
    fd = fs.openSync(from, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0) | (fs.constants.O_NONBLOCK || 0));
  } catch (err) {
    if (err.code === "ENOENT") throw new CezarLaunchError(`the container produced no bundle: ${from} is missing, so the take's container exited without writing take.bundle — rerun launch.sh take and read the container's output above`);
    throw new CezarLaunchError(`the container's bundle could not be read: ${from} ${err.code === "ELOOP" ? "is a symlink, so it is not a regular file" : `would not open (${err.code})`}, and the take reads only the plain file the container wrote — rerun the take and check the image's bundle script`);
  }
  try {
    const st = fs.fstatSync(fd);
    if (!st.isFile()) throw new CezarLaunchError(`the bundle is not a regular file: ${from} is ${st.isDirectory() ? "a directory" : "a special file"}, and the take reads only the regular file the container wrote — rerun the take and check the image's bundle script`);
    const head = Buffer.alloc(20);
    fs.readSync(fd, head, 0, head.length, 0);
    if (!HEADER.test(head.toString("latin1"))) throw new CezarLaunchError(`the file is not a git bundle: ${from} does not open with the git bundle header git writes, so the container's bundle script produced something else — rerun the take and read the container's output`);
    copyWhole({ fs, fd, to, size: st.size });
  } finally { fs.closeSync(fd); }
}

export function takeCommits({ repo, home, tag, docker, git, fs, tmp = tmpdir() }) {
  assert(typeof docker === "function", `takeCommits bundles the agent's work through ${typeof docker}, and the caller hands it the runner that starts the take container`);
  assert(typeof git === "function", `takeCommits fetches ${typeof repo} with ${typeof git}, and the caller hands it the git wrapper the host runs`);
  const root = cloneDir({ home, repo });
  if (!fs.existsSync(join(root, "clone", ".git"))) throw new CezarLaunchError(`no agent clone at ${join(root, "clone")}`);
  const outDir = fs.mkdtempSync(join(root, ".take-"));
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
