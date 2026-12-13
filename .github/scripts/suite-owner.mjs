import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";

export const OWNER_PATH = fileURLToPath(new URL("./suite-owner.cjs", import.meta.url));

export const withOwner = (nodeOptions) => {
  const out = `${nodeOptions} --require ${OWNER_PATH}`.trim();
  assert(existsSync(OWNER_PATH), `withOwner hands node --require ${OWNER_PATH} in NODE_OPTIONS, and node loads a preload before the first test file runs, so a path that is not on disk exits every shard with ERR_MODULE_NOT_FOUND before a single test reports`);
  assert(!/\s/.test(OWNER_PATH), `NODE_OPTIONS carries ${OWNER_PATH} as one --require argument and node splits that string on whitespace, so a preload path holding a space becomes two options and node refuses the run instead of loading the owner`);
  return out;
};
