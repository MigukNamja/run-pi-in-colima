import assert from "node:assert/strict";
import { join, resolve, basename } from "node:path";
import { homedir, tmpdir } from "node:os";
import { CezarLaunchError, CONTAINER_UID } from "./cezarlaunch-shared.mjs";

export const WORK_DIRNAME = "cezar-work";
export const WIP_REF = "refs/vito/wip";
export const SEED_TARGET = "/seed";
export const WORK_TARGET = "/work";

const SEED_SCRIPT = [
  "set -euo pipefail",
  `git clone --quiet --no-hardlinks \${VITO_SEED_BRANCH:+--branch "$VITO_SEED_BRANCH"} ${SEED_TARGET}/seed.bundle ${WORK_TARGET}/clone`,
  `git -C ${WORK_TARGET}/clone fetch --quiet ${SEED_TARGET}/seed.bundle '+refs/vito/*:refs/heads/vito/*'`,
  `if [ -n "$VITO_SEED_ORIGIN" ]; then git -C ${WORK_TARGET}/clone remote set-url origin "$VITO_SEED_ORIGIN"; else git -C ${WORK_TARGET}/clone remote remove origin; fi`,
].join("\n");

export function repoName(repo) {
  assert(typeof repo === "string", `repoName derives the clone folder from ${typeof repo}, and every caller hands it the repo path it was started with`);
  const name = basename(resolve(repo));
  if (!/^[A-Za-z0-9._-]+$/.test(name) || name === "." || name === "..") throw new CezarLaunchError(`repo name ${JSON.stringify(name)} is not usable as a clone folder`);
  assert(!name.includes("/") && !name.includes("\\"), `repoName answered ${JSON.stringify(name)} out of ${repo}, and a clone folder carrying a separator would resolve to a different directory than the one the seed container mounts`);
  return name;
}

export function cloneDir({ home = homedir(), repo }) {
  assert(typeof repo === "string", `cloneDir builds the work tree for ${typeof repo}, and the caller hands it the repo path the launcher was given`);
  const dir = join(resolve(home), WORK_DIRNAME, repoName(repo));
  assert(dir.startsWith(resolve(home)), `cloneDir answered ${dir}, and the work tree has to stay under the home it derives the folder from`);
  return dir;
}

export function seedArgs({ tag, bundleDir, workDir, branch = "", origin = "" }) {
  assert(typeof tag === "string", `seedArgs seeds the clone from the image ${JSON.stringify(tag)}, and ensureClone hands it the cockpit tag it just required`);
  assert(bundleDir !== workDir, `seedArgs mounts the seed at ${JSON.stringify(bundleDir)} and the work tree at ${JSON.stringify(workDir)}, and one path for both would put the bundle over the clone it is written into`);
  return [
    "run", "--rm", "--network", "none", "--user", String(CONTAINER_UID),
    "--read-only", "--cap-drop", "ALL", "--security-opt", "no-new-privileges",
    "--tmpfs", "/tmp:mode=1777,size=16m", "-e", "HOME=/tmp", "-e", `VITO_SEED_BRANCH=${branch}`, "-e", `VITO_SEED_ORIGIN=${origin}`,
    "-v", `${bundleDir}:${SEED_TARGET}:ro`, "-v", `${workDir}:${WORK_TARGET}:rw`,
    "--entrypoint", "bash", tag, "-c", SEED_SCRIPT,
  ];
}

function makeBundle({ repo, git, bundlePath }) {
  assert(typeof git === "function", `makeBundle asks ${typeof git} to bundle the repo, and ensureClone hands it the git wrapper that runs inside the repo`);
  const dirty = git(["status", "--porcelain", "--untracked-files=no"], { cwd: repo }).trim() !== "";
  const wip = dirty ? git(["stash", "create"], { cwd: repo }).trim() : "";
  if (wip) git(["update-ref", WIP_REF, wip], { cwd: repo });
  try {
    git(["bundle", "create", bundlePath, "--branches", "--tags", "HEAD", ...(wip ? [WIP_REF] : [])], { cwd: repo });
  } finally {
    if (wip) git(["update-ref", "-d", WIP_REF], { cwd: repo });
  }
  let branch = "";
  try {
    branch = git(["symbolic-ref", "--short", "HEAD"], { cwd: repo }).trim();
  } catch (err) {
    if (!Number.isInteger(err?.status)) throw err;
  }
  const out = { carriedWip: Boolean(wip), branch, origin: hostOrigin({ repo, git }) };
  assert(typeof out.branch === "string", `makeBundle reports the seed's branch as ${JSON.stringify(out.branch)}, and seedArgs exports that string into the container's clone script`);
  return out;
}

function hostOrigin({ repo, git }) {
  assert(typeof repo === "string", `hostOrigin reads the origin of ${typeof repo}, and makeBundle asks about the resolved repo path`);
  let url = "";
  try {
    url = git(["remote", "get-url", "origin"], { cwd: repo }).trim();
  } catch (err) {
    if (!Number.isInteger(err?.status)) throw err;
  }
  const origin = url.replace(/^([a-z][a-z0-9+.-]*:\/\/)[^@/]*@/i, "$1");
  assert(origin.length <= url.length, `hostOrigin turned ${JSON.stringify(url)} into ${JSON.stringify(origin)}, and dropping credentials can only shorten the origin it returns`);
  return origin;
}

export function ensureClone({ repo, home, tag, docker, git, fs, tmp = tmpdir() }) {
  assert(typeof docker === "function", `ensureClone seeds the clone through ${typeof docker}, and the caller hands it the runner that starts the seed container`);
  assert(typeof git === "function", `ensureClone bundles ${typeof repo} with ${typeof git}, and the caller hands it the git wrapper that runs inside the repo`);
  const dir = cloneDir({ home, repo });
  const clone = join(dir, "clone");
  if (fs.existsSync(join(clone, ".git"))) return { created: false, dir: clone, carriedWip: false };
  fs.mkdirSync(dir, { recursive: true, mode: 0o755 });
  const bundleDir = fs.mkdtempSync(join(dir, ".seed-"));
  try {
    const { carriedWip, branch, origin } = makeBundle({ repo: resolve(repo), git, bundlePath: join(bundleDir, "seed.bundle") });
    docker(seedArgs({ tag, bundleDir, workDir: dir, branch, origin }));
    return { created: true, dir: clone, carriedWip };
  } catch (err) {
    try { fs.rmSync(clone, { recursive: true, force: true }); }
    catch (cleanup) { err.message += `; the partial clone could not be removed: ${cleanup.message}`; }
    throw err;
  } finally {
    fs.rmSync(bundleDir, { recursive: true, force: true });
  }
}
