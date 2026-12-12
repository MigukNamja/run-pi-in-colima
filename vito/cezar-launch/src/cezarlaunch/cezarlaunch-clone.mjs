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
  const name = basename(resolve(repo));
  if (!/^[A-Za-z0-9._-]+$/.test(name) || name === "." || name === "..") throw new CezarLaunchError(`repo name ${JSON.stringify(name)} is not usable as a clone folder`);
  return name;
}

export function cloneDir({ home = homedir(), repo }) {
  return join(resolve(home), WORK_DIRNAME, repoName(repo));
}

export function seedArgs({ tag, bundleDir, workDir, branch = "", origin = "" }) {
  return [
    "run", "--rm", "--network", "none", "--user", String(CONTAINER_UID),
    "--read-only", "--cap-drop", "ALL", "--security-opt", "no-new-privileges",
    "--tmpfs", "/tmp:mode=1777,size=16m", "-e", "HOME=/tmp", "-e", `VITO_SEED_BRANCH=${branch}`, "-e", `VITO_SEED_ORIGIN=${origin}`,
    "-v", `${bundleDir}:${SEED_TARGET}:ro`, "-v", `${workDir}:${WORK_TARGET}:rw`,
    "--entrypoint", "bash", tag, "-c", SEED_SCRIPT,
  ];
}

function makeBundle({ repo, git, bundlePath }) {
  const dirty = git(["status", "--porcelain", "--untracked-files=no"], { cwd: repo }).trim() !== "";
  const wip = dirty ? git(["stash", "create"], { cwd: repo }).trim() : "";
  if (wip) git(["update-ref", WIP_REF, wip], { cwd: repo });
  try {
    git(["bundle", "create", bundlePath, "--branches", "--tags", "HEAD", ...(wip ? [WIP_REF] : [])], { cwd: repo });
  } finally {
    if (wip) git(["update-ref", "-d", WIP_REF], { cwd: repo });
  }
  let branch = "";
  try { branch = git(["symbolic-ref", "--short", "HEAD"], { cwd: repo }).trim(); } catch {}
  return { carriedWip: Boolean(wip), branch, origin: hostOrigin({ repo, git }) };
}

function hostOrigin({ repo, git }) {
  let url = "";
  try { url = git(["remote", "get-url", "origin"], { cwd: repo }).trim(); } catch {}
  return url.replace(/^([a-z][a-z0-9+.-]*:\/\/)[^@/]*@/i, "$1");
}

export function ensureClone({ repo, home, tag, docker, git, fs, tmp = tmpdir() }) {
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
