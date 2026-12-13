import assert from "node:assert/strict";
import { IMAGE_NAME, SHA_LABEL, SOURCES_LABEL } from "../../../cezar-image/src/cezarimage/cezarimage-shared.mjs";
import { sourcesDigest } from "../../../cezar-image/src/cezarimage/cezarimage-sources.mjs";
import { requirePinnedSha } from "../../../cezar-image/src/cezarimage/cezarimage-plan.mjs";
import { CezarLaunchError } from "./cezarlaunch-shared.mjs";

export function imageTag(sha) {
  const pinned = requirePinnedSha(sha);
  const tag = `${IMAGE_NAME}:${pinned.slice(0, 12)}`;
  const suffix = tag.slice(tag.indexOf(":") + 1);
  assert(suffix === pinned.slice(0, 12), `imageTag answered ${tag} for the pinned commit ${pinned}, and the 12-character suffix is the tag docker pulls when the launcher names the image`);
  assert(/^[0-9a-f]{12}$/.test(suffix), `imageTag put ${JSON.stringify(suffix)} after the colon, and a tag suffix that is not 12 hex characters names an image nothing ever built`);
  return tag;
}

export function requireImage({ docker, sha, sources = sourcesDigest() }) {
  assert(typeof docker === "function", `requireImage asks ${typeof docker} what the image is labelled with, and every caller hands it the docker runner the launcher built`);
  assert(sources.length > 0, `requireImage compared the image against the sources digest ${JSON.stringify(sources)}, and an empty digest would match an image the build never labelled`);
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
