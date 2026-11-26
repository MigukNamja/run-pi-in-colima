import { requireImage } from "./cezarlaunch-image.mjs";
import { ensureClone } from "./cezarlaunch-clone.mjs";
import { launchContainer } from "./cezarlaunch-launch.mjs";

export async function startCockpit({ repo, sha, home, vitoRoot, docker, git, fs, tmp, ...launchDeps }) {
  const tag = requireImage({ docker, sha });
  const clone = ensureClone({ repo, home, tag, docker, git, fs, tmp });
  const out = await launchContainer({ sha, docker, home, vitoRoot, cloneDir: clone.dir, ...launchDeps });
  return { clone, out };
}
