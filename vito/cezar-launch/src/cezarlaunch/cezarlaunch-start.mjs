import { requireImage } from "./cezarlaunch-image.mjs";
import { ensureClone } from "./cezarlaunch-clone.mjs";
import { launchContainer } from "./cezarlaunch-launch.mjs";

export async function startCockpit({ repo, sha, tag, home, vitoRoot, docker, git, fs, tmp, ...launchDeps }) {
  const image = tag ?? requireImage({ docker, sha });
  const clone = ensureClone({ repo, home, tag: image, docker, git, fs, tmp });
  const out = await launchContainer({ sha, docker, home, vitoRoot, cloneDir: clone.dir, ...launchDeps });
  return { clone, out };
}
