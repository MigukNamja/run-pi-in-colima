import { requireImage } from "./cezarlaunch-image.mjs";
import { withKeyFile } from "./cezarlaunch-key.mjs";
import { createArgs } from "./cezarlaunch-args.mjs";
import { dataMounts } from "./cezarlaunch-mounts.mjs";
import { decideMode } from "./cezarlaunch-mode.mjs";

export async function launchContainer({ sha, argv, runId, docker, readKey, withProxyCa, proxyOptions, home, forbidden, keyBase, fs }) {
  const tag = requireImage({ docker, sha });
  const mounts = dataMounts({ home, forbidden });
  return withKeyFile({ readKey, base: keyBase, fs }, (keyFile, dropKey) =>
    withProxyCa({ runId, ...proxyOptions }, async ({ network, env, sandboxMount }) => {
      const name = `vito-cezar-${runId}`;
      const id = docker(createArgs({ name, tag, network, proxyEnv: env, caMount: sandboxMount, dataMounts: mounts, keyFile, argv })).trim();
      try {
        docker(["start", id]);
        dropKey();
        return docker(["attach", id]);
      } finally {
        docker(["rm", "-f", id]);
      }
    }));
}

export async function launch({ platform, inSandbox, requested, ...rest }) {
  const mode = decideMode({ platform, inSandbox, requested });
  return mode === "bare" ? { mode } : { mode, out: await launchContainer(rest) };
}
