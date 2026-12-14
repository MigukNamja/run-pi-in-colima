import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { KEYLESS_SENTINEL } from "../../../credential-proxy/src/proxylifecycle/proxylifecycle.mjs";
import { cpTree } from "../../../harness/lib/cptree.mjs";

export const ROOT = resolve(import.meta.dirname, "..", "..", "..");
export const LIB = join(ROOT, "bin", "lib", "storebootstrap.sh");

export const MODELS = {
  providers: {
    greenpt: { baseUrl: "https://api.eu.greenpt.ai/v1", api: "openai-completions", apiKey: "${GREENPT_API_KEY}", models: [{ id: "glm-5.3-flash" }] },
    splash: { baseUrl: "http://host.docker.internal:8001/v1", api: "openai-completions", apiKey: KEYLESS_SENTINEL, models: [{ id: "splash" }] },
  },
};

export const KEY_VALUE = "sk-greenpt-fresh-host-secret";
export const GH_VALUE = "gho-fresh-host-secret";
export const OBS_VALUE = "obs-fresh-host-secret";
export const INPUT = [KEY_VALUE, GH_VALUE, OBS_VALUE].join("\n") + "\n";
export const SECRETS = [KEY_VALUE, GH_VALUE, OBS_VALUE];

export function storeRepoFixture(models = MODELS) {
  const root = mkdtempSync(join(tmpdir(), "sb-repo-"));
  mkdirSync(join(root, ".sandcastle"), { recursive: true });
  mkdirSync(join(root, "bin", "lib"), { recursive: true });
  for (const f of ["forwards.mjs", "proxylifecycle"]) cpTree(join(ROOT, ".sandcastle", f), join(root, ".sandcastle", f), { recursive: true });
  copyFileSync(join(ROOT, "bin", "bootstrap-store.sh"), join(root, "bin", "bootstrap-store.sh"));
  copyFileSync(LIB, join(root, "bin", "lib", "storebootstrap.sh"));
  copyFileSync(join(ROOT, "bin", "lib", "envcheck.sh"), join(root, "bin", "lib", "envcheck.sh"));
  cpTree(join(ROOT, "bin", "lib", "envchecklib"), join(root, "bin", "lib", "envchecklib"), { recursive: true });
  writeFileSync(join(root, ".sandcastle", "models.json"), JSON.stringify(models, null, 2) + "\n");
  assert.ok(existsSync(join(root, "bin", "lib", "storebootstrap.sh")), `the fixture repo stages the library under test at ${join(root, "bin", "lib")}`);
  return root;
}

export function storeDir(root, { loose = false } = {}) {
  const dir = join(root, "store");
  mkdirSync(dir, { recursive: true, mode: loose ? 0o755 : 0o700 });
  assert.ok(dir.endsWith("store"), `the store under test is ${dir}, and a directory that is not the repo's store would stage nothing to bootstrap`);
  return dir;
}

export function runBootstrap(root, { store, input = INPUT, args = [], stubNode } = {}) {
  const env = { ...process.env, RPI_PROXY_STORE_DIR: store };
  let argvLog = null;
  if (stubNode) {
    const dir = mkdtempSync(join(tmpdir(), "sb-node-"));
    writeFileSync(join(dir, "node"), `#!/bin/sh\nprintf '%s\\n' "$@" >> "$SB_ARGV_LOG"\nexec "${process.execPath}" "$@"\n`, { mode: 0o755 });
    env.PATH = `${dir}:${env.PATH}`;
    argvLog = join(dir, "argv.log");
    env.SB_ARGV_LOG = argvLog;
  }
  const r = spawnSync("bash", [join(root, "bin", "bootstrap-store.sh"), ...args], { encoding: "utf8", input, env });
  assert.ok(typeof r.status === "number", `the bootstrap under test answered status ${JSON.stringify(r.status)}, and a run that never answered is a crash rather than a verdict`);
  return { r, argvLog };
}

export function storeSnapshot(paths) {
  return Object.fromEntries(paths.map((p) => [p, readFileSync(p, "utf8")]));
}
