import { requireImage } from "./cezarlaunch-image.mjs";
import { createArgs } from "./cezarlaunch-args.mjs";
import { dataMounts } from "./cezarlaunch-mounts.mjs";
import { runExport } from "./cezarlaunch-export.mjs";
import { decideMode } from "./cezarlaunch-mode.mjs";
import { runRepoSetup } from "./cezarlaunch-setup.mjs";

export async function launchContainer({ sha, argv, runId, docker, withProxyCa, proxyOptions, home, forbidden, readdir, readFile, vitoRoot, cloneDir }) {
  const tag = requireImage({ docker, sha });
  const mounts = dataMounts({ home, forbidden });
  runExport({ docker, tag, home, readdir, readFile });
  const resolved = typeof proxyOptions === "function" ? await proxyOptions() : proxyOptions;
  return withProxyCa({ runId, ...resolved }, async (handle) => {
    const { network, env, sandboxMount } = handle;
    if (cloneDir) runRepoSetup({ docker, tag, handle, vitoRoot, cloneDir });
    const name = `vito-cezar-${runId}`;
    const id = docker(createArgs({ name, tag, network, proxyEnv: env, caMount: sandboxMount, dataMounts: mounts, argv })).trim();
    try {
      docker(["start", id]);
      return docker(["attach", id]);
    } finally {
      docker(["rm", "-f", id]);
    }
  });
}

export async function launch({ platform, inSandbox, requested, ...rest }) {
  const mode = decideMode({ platform, inSandbox, requested });
  return mode === "bare" ? { mode } : { mode, out: await launchContainer(rest) };
}
