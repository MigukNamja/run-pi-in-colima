import { IMAGE_NAME, SHA_LABEL } from "../../../cezar-image/src/cezarimage/cezarimage-shared.mjs";
import { requirePinnedSha } from "../../../cezar-image/src/cezarimage/cezarimage-plan.mjs";
import { CezarLaunchError } from "./cezarlaunch-shared.mjs";

export const imageTag = (sha) => `${IMAGE_NAME}:${requirePinnedSha(sha).slice(0, 12)}`;

export function requireImage({ docker, sha }) {
  const tag = imageTag(sha);
  let label;
  try {
    label = docker(["image", "inspect", "--format", `{{index .Config.Labels "${SHA_LABEL}"}}`, tag]).trim();
  } catch {
    throw new CezarLaunchError(`image ${tag} does not exist: build it with vito/cezar-image/build.sh (the launcher never builds)`);
  }
  if (label !== sha) throw new CezarLaunchError(`image ${tag} carries sha label ${JSON.stringify(label)}, not the pinned ${sha}`);
  return tag;
}
