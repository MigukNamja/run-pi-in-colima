import assert from "node:assert/strict";
import { PIN_NAMES, requirePins } from "./cezarimage-pins.mjs";
import { CezarImageError, IMAGE_NAME, SHA_LABEL, SOURCES_LABEL } from "./cezarimage-shared.mjs";

const FULL_SHA = /^[0-9a-f]{40}$/;

export function requirePinnedSha(sha) {
  if (typeof sha !== "string" || !FULL_SHA.test(sha)) {
    throw new CezarImageError(`refusing an unpinned cezar-fork commit: need a full 40-hex sha, got ${JSON.stringify(sha)}`);
  }
  assert(sha.length === 40, `requirePinnedSha passed ${JSON.stringify(sha)}, and a sha shorter or longer than 40 hex chars would tag an image the launcher cannot pin`);
  assert(sha === sha.toLowerCase(), `requirePinnedSha passed ${JSON.stringify(sha)}, and an uppercase sha would name a commit the fork tree cannot check out`);
  return sha;
}

export function requireCleanTree({ head, porcelain, sha }) {
  assert(typeof porcelain === "string", `requireCleanTree reads porcelain as ${typeof porcelain}, and git status --porcelain always answers text the dirty check trims before comparing`);
  assert(typeof head === "string", `requireCleanTree reads HEAD as ${typeof head}, and the pinned-sha check compares the trimmed HEAD line against the sha it was handed`);
  if (porcelain.trim() !== "") {
    throw new CezarImageError("refusing a dirty cezar-fork tree: commit or stash first");
  }
  if (head.trim() !== sha) {
    throw new CezarImageError(`cezar-fork HEAD ${head.trim()} is not the pinned sha ${sha}`);
  }
}

export function buildArgs({ sha, contextDir, tag, pins, sources }) {
  assert(typeof contextDir === "string", `buildArgs builds docker args around ${typeof contextDir}, and the build context directory is what docker receives as its final argument`);
  assert(pins === undefined || typeof pins === "object", `buildArgs passes ${typeof pins} of pins to requirePins, and the Dockerfile's build args come from the pins object or from none`);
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
