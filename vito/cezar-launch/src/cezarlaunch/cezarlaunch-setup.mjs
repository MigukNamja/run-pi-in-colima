import { join, resolve } from "node:path";
import { CONTAINER_UID, CezarLaunchError } from "./cezarlaunch-shared.mjs";

export const SETUP_ROOT = "/vito";
export const SETUP_CLONE = "/work/clone";

const SOURCES = ["vito/cezar", "bin/lib", "afk-run/src/afksync/afksync-base.mjs"];

export const SETUP_SCRIPT = [
  "set -uo pipefail",
  "umask 022",
  `bash ${SETUP_ROOT}/vito/cezar/install.sh ${SETUP_CLONE}`,
  "rc=$?",
  `chmod -R u+rwX,go+rX ${SETUP_CLONE}/.ai ${SETUP_CLONE}/node_modules 2>/dev/null || true`,
  "exit $rc",
].join("\n");

export function setupMounts({ vitoRoot, cloneDir }) {
  const root = resolve(vitoRoot);
  return [
    ...SOURCES.map((p) => `${join(root, p)}:${SETUP_ROOT}/${p}:ro`),
    `${resolve(cloneDir)}:${SETUP_CLONE}:rw`,
  ];
}

export function setupArgs({ tag, network, proxyEnv, npmEnv, caMount, vitoRoot, cloneDir }) {
  const env = Object.entries({ ...proxyEnv, ...npmEnv, HOME: "/tmp", npm_config_cache: "/tmp/npm-cache", npm_config_audit: "false", npm_config_fund: "false" })
    .flatMap(([k, v]) => ["-e", `${k}=${v}`]);
  return [
    "run", "--rm", "--network", network, "--user", String(CONTAINER_UID),
    "--read-only", "--cap-drop", "ALL", "--security-opt", "no-new-privileges",
    "--tmpfs", "/tmp:mode=1777,size=1g",
    ...env,
    "-v", caMount,
    ...setupMounts({ vitoRoot, cloneDir }).flatMap((m) => ["-v", m]),
    "--entrypoint", "bash", tag, "-c", SETUP_SCRIPT,
  ];
}

export function runRepoSetup({ docker, tag, handle, vitoRoot, cloneDir }) {
  const npmEnv = handle.npmRoute?.env;
  if (!npmEnv?.npm_config_registry) {
    throw new CezarLaunchError("repo setup needs the proxy's npm route (it renders only with the GitHub token present): refusing to run npm ci outside the proxy");
  }
  try {
    docker(setupArgs({ tag, network: handle.network, proxyEnv: handle.env, npmEnv, caMount: handle.sandboxMount, vitoRoot, cloneDir }));
  } catch (err) {
    throw new CezarLaunchError(`repo setup failed: ${err.message}`);
  }
}
