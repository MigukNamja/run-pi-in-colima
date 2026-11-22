import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { FORWARDABLE_NAMES, loadForwards, planEnv } from "../.sandcastle/forwards.mjs";
import { resolveStoreDir } from "../.sandcastle/proxylifecycle/proxylifecycle-shared.mjs";

const PLACEHOLDER = "placeholder-not-a-credential";
const GITHUB_CREDENTIAL_NAMES = ["GH_TOKEN", "GH_ENTERPRISE_TOKEN"];
const AFK_EXCLUDE = ["TAILSCALE_AUTHKEY", "OBSIDIAN_API_KEY"];

const containerEnv = (forwards) => planEnv({ declared: Object.keys(forwards), forwards, exclude: AFK_EXCLUDE }).forwarded;
const offenders = (env) => GITHUB_CREDENTIAL_NAMES.filter((n) => Object.hasOwn(env, n) && env[n] !== PLACEHOLDER);

test("#956: the env the AFK container receives holds no real GitHub credential", () => {
  const storeDir = resolveStoreDir();
  const forwards = existsSync(join(storeDir, "forwards.env")) ? loadForwards() : {};
  assert.deepEqual(offenders(containerEnv(forwards)), [], "GH_TOKEN / GH_ENTERPRISE_TOKEN must be absent or the placeholder in the forwarded env");
});

test("#956: the guard bites — a real value under either name is an offender, the placeholder is not", () => {
  assert.deepEqual(offenders(containerEnv({ GH_TOKEN: "ghp_real", GH_ENTERPRISE_TOKEN: "ghe_real" })), GITHUB_CREDENTIAL_NAMES);
  assert.deepEqual(offenders(containerEnv({ GH_TOKEN: PLACEHOLDER })), []);
  assert.deepEqual(offenders({}), []);
});

test("#956: GH_ENTERPRISE_TOKEN is not on the forwardable allowlist", () => {
  assert.ok(!FORWARDABLE_NAMES.includes("GH_ENTERPRISE_TOKEN"));
});
