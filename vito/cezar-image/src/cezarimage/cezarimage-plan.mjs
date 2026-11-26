import { PIN_NAMES, requirePins } from "./cezarimage-pins.mjs";
import { CezarImageError, IMAGE_NAME, SHA_LABEL, SOURCES_LABEL } from "./cezarimage-shared.mjs";

const FULL_SHA = /^[0-9a-f]{40}$/;

export function requirePinnedSha(sha) {
  if (typeof sha !== "string" || !FULL_SHA.test(sha)) {
    throw new CezarImageError(`refusing an unpinned cezar-fork commit: need a full 40-hex sha, got ${JSON.stringify(sha)}`);
  }
  return sha;
}

export function requireCleanTree({ head, porcelain, sha }) {
  if (porcelain.trim() !== "") {
    throw new CezarImageError("refusing a dirty cezar-fork tree: commit or stash first");
  }
  if (head.trim() !== sha) {
    throw new CezarImageError(`cezar-fork HEAD ${head.trim()} is not the pinned sha ${sha}`);
  }
}

export function buildArgs({ sha, contextDir, tag, pins, sources }) {
  requirePinnedSha(sha);
  requirePins(pins ?? {});
  return [
    "build",
    "--build-arg", `CEZAR_SHA=${sha}`,
    ...PIN_NAMES.flatMap((name) => ["--build-arg", `${name}=${pins[name]}`]),
    "--label", `${SHA_LABEL}=${sha}`,
    "--label", `${SOURCES_LABEL}=${sources ?? "unknown"}`,
    "--tag", tag ?? `${IMAGE_NAME}:${sha.slice(0, 12)}`,
    contextDir,
  ];
}
