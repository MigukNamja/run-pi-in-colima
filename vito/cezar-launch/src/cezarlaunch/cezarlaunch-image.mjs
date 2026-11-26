import { resolve } from "node:path";
import { IMAGE_NAME, SHA_LABEL, SOURCES_LABEL } from "../../../cezar-image/src/cezarimage/cezarimage-shared.mjs";
import { sourcesDigest } from "../../../cezar-image/src/cezarimage/cezarimage-sources.mjs";
import { requirePinnedSha } from "../../../cezar-image/src/cezarimage/cezarimage-plan.mjs";
import { CezarLaunchError } from "./cezarlaunch-shared.mjs";

export const imageTag = (sha) => `${IMAGE_NAME}:${requirePinnedSha(sha).slice(0, 12)}`;

export const imageRoot = () => resolve(import.meta.dirname, "../../../cezar-image");

export function requireImage({ docker, sha, sources = sourcesDigest({ root: imageRoot() }) }) {
  const tag = imageTag(sha);
  let label;
  try {
    label = docker(["image", "inspect", "--format", `{{index .Config.Labels "${SHA_LABEL}"}}`, tag]).trim();
  } catch {
    throw new CezarLaunchError(`image ${tag} does not exist: build it with vito/cezar-image/build.sh (the launcher never builds)`);
  }
  if (label !== sha) throw new CezarLaunchError(`image ${tag} carries sha label ${JSON.stringify(label)}, not the pinned ${sha}`);
  const built = docker(["image", "inspect", "--format", `{{index .Config.Labels "${SOURCES_LABEL}"}}`, tag]).trim();
  if (built !== sources) {
    throw new CezarLaunchError(`image ${tag} was built from different cezar-image sources (${JSON.stringify(built)}, this tree has ${sources}): rebuild it with vito/cezar-image/build.sh`);
  }
  return tag;
}
