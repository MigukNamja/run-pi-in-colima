import { requireImage } from "./cezarlaunch-image.mjs";
import { createArgs, publishArgs } from "./cezarlaunch-args.mjs";
import { dataMounts } from "./cezarlaunch-mounts.mjs";
import { runExport } from "./cezarlaunch-export.mjs";
import { decideMode } from "./cezarlaunch-mode.mjs";
import { runRepoSetup } from "./cezarlaunch-setup.mjs";
import { COCKPIT_PORT } from "../../../cezar-image/src/cezarimage/cezarimage-shared.mjs";

function interfaceAddress({ docker, id, network }) {
  const address = docker(["inspect", id, "--format", `{{(index .NetworkSettings.Networks "${network}").IPAddress}}`]).trim();
  if (!address) throw new Error(`the cockpit container ${id} has no address on ${network}: nothing can forward to it`);
  return address;
}

function startPublish({ docker, tag, name, pubNetwork, runNetwork, target, port }) {
  docker(publishArgs({ name, tag, network: pubNetwork, target, port }));
  docker(["start", name]);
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
    docker(["network", "create", pubNetwork]);
    try {
      const id = docker(createArgs({ name, tag, network, proxyEnv: env, caMount: sandboxMount, dataMounts: mounts, argv })).trim();
      try {
        docker(["start", id]);
        startPublish({ docker, tag, name: publishName, pubNetwork, runNetwork: network, target: interfaceAddress({ docker, id, network }), port });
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
