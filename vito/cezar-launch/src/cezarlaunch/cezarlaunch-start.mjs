import { requireImage } from "./cezarlaunch-image.mjs";
import { ensureClone } from "./cezarlaunch-clone.mjs";
import { gitConfigParameters } from "./cezarlaunch-gitenv.mjs";
import { SETUP_CLONE } from "./cezarlaunch-setup.mjs";
import { launchContainer } from "./cezarlaunch-launch.mjs";

export async function startCockpit({ repo, sha, tag, home, vitoRoot, docker, git, fs, tmp, ...launchDeps }) {
  const image = tag ?? requireImage({ docker, sha });
  const clone = ensureClone({ repo, home, tag: image, docker, git, fs, tmp });
  let remote = "";
  try { remote = git(["remote", "get-url", "origin"], { cwd: repo }); } catch {}
  const gitConfig = gitConfigParameters({ cloneTarget: SETUP_CLONE, remote });
  const out = await launchContainer({ sha, docker, home, vitoRoot, cloneDir: clone.dir, gitConfig, ...launchDeps });
  return { clone, out };
}
