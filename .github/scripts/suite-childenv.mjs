import assert from "node:assert/strict";
import { guardNodeOptions } from "./suite-guard.mjs";

export const STRIP_KEYS = ["NODE_TEST_CONTEXT", "NODE_V8_COVERAGE"];

export function assertNoRepoLocation(env) {
  assert(Object(env) === env, `assertNoRepoLocation was handed ${JSON.stringify(env)} to check, and the check reads the environment of the child a runner is about to spawn — a non-object would answer that the child names no git location while the spawn carries whatever the runner's own environment held`);
  assert(
    !("GIT_DIR" in env) && !("GIT_WORK_TREE" in env) && !("GIT_INDEX_FILE" in env),
    `the domain child starts with ${Object.keys(env).length} variables and still names a git location: the runner was started by the hook that pushed, and git hands a hook its own repository, so every fixture in the domain would aim its git at the tree running the suite and write there instead of into its own fixture`,
  );
}

export function suiteChildEnv(spec = {}) {
  const { env = process.env, nodeOptions = null } = spec;
  assert(Object(env) === env, `suiteChildEnv was handed ${JSON.stringify(env)} to compose the child's environment from, and spreading anything else fills the child's environment with the characters of a string`);
  assert(nodeOptions === null || Object(nodeOptions) === nodeOptions, `suiteChildEnv routes ${JSON.stringify(nodeOptions)} to guardNodeOptions as the child's NODE_OPTIONS spec, and a spec that is neither null nor an object interpolates into a token node refuses, so the child dies before its first test`);
  const out = { ...env };
  for (const key of STRIP_KEYS) delete out[key];
  out.DO_NOT_TRACK = "1";
  if (nodeOptions) out.NODE_OPTIONS = guardNodeOptions({ ...nodeOptions, env: out });
  assert(!("NODE_TEST_CONTEXT" in out) && !("NODE_V8_COVERAGE" in out), `the child inherits ${Object.keys(out).length} variables from the runner, and a NODE_TEST_CONTEXT or NODE_V8_COVERAGE left in them points the child's own run at the parent's context or coverage directory`);
  return out;
}