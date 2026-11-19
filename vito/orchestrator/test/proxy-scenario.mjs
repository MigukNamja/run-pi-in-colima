import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { KEYLESS_SENTINEL, NETWORK_ALIAS } from "../../../.sandcastle/proxylifecycle/proxylifecycle.mjs";

export const SENTINEL_KEY_NAME = "SENTINEL_PROVIDER_KEY";
export const SENTINEL_KEY_VALUE = "sk-sentinel-NEVER-IN-THE-SANDBOX-9f2c1a";
export const FORWARD_TOKEN = "gho-forward-only-4d119e";
export const STORE = {
  version: 1,
  image: "haproxy:3.4-alpine",
  portBase: 8081,
  providers: {
    greenpt: { port: 8081, upstream: "https://api.greenpt.example/v1", apiKeyEnv: SENTINEL_KEY_NAME, local: false },
  },
};

export function writeStore(storeDir, keyLine = `${SENTINEL_KEY_NAME}=${SENTINEL_KEY_VALUE}`) {
  mkdirSync(storeDir, { recursive: true, mode: 0o700 });
  writeFileSync(join(storeDir, "providers.json"), JSON.stringify(STORE, null, 2) + "\n", { mode: 0o600 });
  if (keyLine !== null) writeFileSync(join(storeDir, "provider-keys.env"), `${keyLine}\n`, { mode: 0o600 });
  writeFileSync(join(storeDir, "forwards.env"), `GH_TOKEN=${FORWARD_TOKEN}\n`, { mode: 0o600 });
}

export function initTempRepo() {
  const repo = mkdtempSync(join(tmpdir(), "vito-proxy-repo-"));
  execFileSync("git", ["init", "-q", "-b", "main", repo]);
  execFileSync("git", ["-C", repo, "config", "user.email", "test@example.invalid"]);
  execFileSync("git", ["-C", repo, "config", "user.name", "test"]);
  writeFileSync(join(repo, "seed.txt"), "seed\n");
  execFileSync("git", ["-C", repo, "add", "seed.txt"]);
  execFileSync("git", ["-C", repo, "commit", "-qm", "seed"]);
  mkdirSync(join(repo, ".sandcastle"), { recursive: true });
  writeFileSync(
    join(repo, ".sandcastle", "models.json"),
    JSON.stringify({
      providers: {
        greenpt: {
          api: "openai-completions",
          baseUrl: `http://${NETWORK_ALIAS}:8081/v1`,
          apiKey: KEYLESS_SENTINEL,
          models: [{ id: "glm-5.3-flash" }],
        },
      },
    }) + "\n",
  );
  return repo;
}
