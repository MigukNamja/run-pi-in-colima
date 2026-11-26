import { requireImage } from "./cezarlaunch-image.mjs";
import { createArgs, publishArgs } from "./cezarlaunch-args.mjs";
import { dataMounts } from "./cezarlaunch-mounts.mjs";
import { runExport } from "./cezarlaunch-export.mjs";
import { decideMode } from "./cezarlaunch-mode.mjs";
import { runRepoSetup } from "./cezarlaunch-setup.mjs";
import { COCKPIT_PORT } from "../../../cezar-image/src/cezarimage/cezarimage-shared.mjs";
import { CezarLaunchError, PUBLISH_LABEL } from "./cezarlaunch-shared.mjs";

function sweepPublish({ docker, network }) {
  const containers = docker(["ps", "-aq", "--filter", `label=${PUBLISH_LABEL}`]).trim();
  for (const id of containers ? containers.split(/\s+/) : []) docker(["rm", "-f", id]);
  const networks = docker(["network", "ls", "--filter", `label=${PUBLISH_LABEL}`, "--format", "{{.Name}}"]).trim();
  for (const name of networks ? networks.split(/\s+/) : []) {
    if (name === network) continue;
    try { docker(["network", "rm", name]); } catch (e) { if (!/in use|not found/i.test(e.message)) throw e; }
  }
}

function startPublish({ docker, tag, name, runId, pubNetwork, runNetwork, target, port }) {
  docker(publishArgs({ name, tag, network: pubNetwork, target, runId, port }));
  docker(["start", name]);
  if (docker(["inspect", name, "--format", "{{.State.Running}}"]).trim() !== "true") {
    throw new CezarLaunchError(`the publish container ${name} is not running: the image ${tag} predates ${COCKPIT_PORT}'s forwarder, so rebuild it before the cockpit can be opened`);
  }
  docker(["network", "connect", runNetwork, name]);
}

export async function launchContainer({ sha, argv, runId, docker, withProxyCa, proxyOptions, home, forbidden, readdir, readFile, vitoRoot, cloneDir, port = COCKPIT_PORT }) {
  const tag = requireImage({ docker, sha });
  const mounts = dataMounts({ home, forbidden });
  runExport({ docker, tag, home, readdir, readFile });
  const resolved = typeof proxyOptions === "function" ? await proxyOptions() : proxyOptions;
  return withProxyCa({ runId, ...resolved }, async (handle) => {
    const { network, env, sandboxMount } = handle;
    const pubNetwork = `vito-pub-${runId}`;
    const name = `vito-cezar-${runId}`;
    const publishName = `vito-cezar-pub-${runId}`;
    if (cloneDir) runRepoSetup({ docker, tag, handle, vitoRoot, cloneDir });
    sweepPublish({ docker, network: pubNetwork });
    docker(["network", "create", "--label", `${PUBLISH_LABEL}=${runId}`, pubNetwork]);
    try {
      const id = docker(createArgs({ name, tag, network, proxyEnv: env, caMount: sandboxMount, dataMounts: mounts, argv })).trim();
      try {
        docker(["start", id]);
        startPublish({ docker, tag, name: publishName, runId, pubNetwork, runNetwork: network, target: name, port });
        return docker(["attach", id]);
      } finally {
        docker(["rm", "-f", id]);
        docker(["rm", "-f", publishName]);
      }
    } finally {
      docker(["network", "rm", pubNetwork]);
    }
  });
}

export async function launch({ platform, inSandbox, requested, ...rest }) {
  const mode = decideMode({ platform, inSandbox, requested });
  return mode === "bare" ? { mode } : { mode, out: await launchContainer(rest) };
}
