import assert from "node:assert/strict";
import { join, resolve } from "node:path";
import { CONTAINER_UID, CezarLaunchError } from "./cezarlaunch-shared.mjs";
import { WORK_TARGET, repoName } from "./cezarlaunch-clone.mjs";

export const SETUP_ROOT = "/vito";

export const RESERVED_WORK_NAMES = new Set(["work", "default", "new", "settings", "api", "p", "assets"]);

export function workPath(repo) {
  const name = repoName(repo);
  if (RESERVED_WORK_NAMES.has(name.toLowerCase())) throw new CezarLaunchError(`repo name ${JSON.stringify(name)} is reserved (the Cezar UI would mis-route or mislabel the project): rename the folder`);
  const path = `${WORK_TARGET}/${name}`;
  assert(path.startsWith(`${WORK_TARGET}/`), `workPath answered ${path}, and repo setup mounts the clone at the target it returns, so a path outside the work target would be written somewhere the container cannot see`);
  assert(!path.includes("//"), `workPath answered ${JSON.stringify(path)} for the repo ${JSON.stringify(repo)}, and a doubled slash in the mount target does not name the folder repo setup writes to`);
  return path;
}

const SOURCES = ["vito/cezar", "bin/lib", "afk-run/src/afksync/afksync-base.mjs"];

export const setupScript = (target) => {
  assert(typeof target === "string", `setupScript installs into ${JSON.stringify(target)}, and setupArgs hands it the container path the clone is mounted at`);
  const script = [
    "set -uo pipefail",
    "umask 022",
    `bash ${SETUP_ROOT}/vito/cezar/install.sh ${target}`,
    "rc=$?",
    `chmod -R u+rwX,go+rX ${target}/.ai ${target}/node_modules 2>/dev/null || true`,
    "exit $rc",
  ].join("\n");
  assert(script.includes(`bash ${SETUP_ROOT}/vito/cezar/install.sh ${target}`), `setupScript wrote ${JSON.stringify(script)}, and the install it runs has to be handed the very target the clone is mounted at`);
  return script;
};

export function setupMounts({ vitoRoot, cloneDir, cloneTarget }) {
  assert(typeof vitoRoot === "string", `setupMounts binds the setup sources out of ${JSON.stringify(vitoRoot)}, and the caller hands it the tree this launcher lives in`);
  const root = resolve(vitoRoot);
  const mounts = [
    ...SOURCES.map((p) => `${join(root, p)}:${SETUP_ROOT}/${p}:ro`),
    `${resolve(cloneDir)}:${cloneTarget}:rw`,
  ];
  assert(mounts.every((m) => m.split(":").length === 3), `setupMounts assembled ${JSON.stringify(mounts)}, and docker reads a bind as host path, container path and mode, so a mount that lost one of them is refused by the runtime`);
  return mounts;
}

export function setupArgs({ tag, network, proxyEnv, npmEnv, caMount, vitoRoot, cloneDir, cloneTarget }) {
  assert(typeof tag === "string", `setupArgs runs the installer out of the image ${JSON.stringify(tag)}, and the caller hands it the tag requireImage verified`);
  const env = Object.entries({ ...proxyEnv, ...npmEnv, HOME: "/tmp", npm_config_cache: "/tmp/npm-cache", npm_config_audit: "false", npm_config_fund: "false" })
    .flatMap(([k, v]) => ["-e", `${k}=${v}`]);
  const args = [
    "run", "--rm", "--network", network, "--user", String(CONTAINER_UID),
    "--read-only", "--cap-drop", "ALL", "--security-opt", "no-new-privileges",
    "--tmpfs", "/tmp:mode=1777,size=1g",
    ...env,
    "-v", caMount,
    ...setupMounts({ vitoRoot, cloneDir, cloneTarget }).flatMap((m) => ["-v", m]),
    "--entrypoint", "bash", tag, "-c", setupScript(cloneTarget),
  ];
  assert(args.includes(network), `setupArgs assembled ${JSON.stringify(args)} without the network ${JSON.stringify(network)}, and npm ci only reaches the proxy's route on that network`);
  return args;
}

export function runRepoSetup({ docker, tag, handle, vitoRoot, cloneDir, cloneTarget }) {
  assert(typeof docker === "function", `runRepoSetup installs through ${typeof docker}, and the caller hands it the runner that starts the setup container`);
  assert(typeof handle === "object", `runRepoSetup takes the proxy's ${typeof handle} as its network and environment, and start hands it the handle withProxyCa returned`);
  const npmEnv = handle.npmRoute?.env;
  if (!npmEnv?.npm_config_registry) {
    throw new CezarLaunchError("repo setup needs the proxy's npm route (it renders only with the GitHub token present): refusing to run npm ci outside the proxy");
  }
  try {
    docker(setupArgs({ tag, network: handle.network, proxyEnv: handle.env, npmEnv, caMount: handle.sandboxMount, vitoRoot, cloneDir, cloneTarget }));
  } catch (err) {
    throw new CezarLaunchError(`repo setup failed: ${err.message}`);
  }
}
