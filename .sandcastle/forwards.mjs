import { existsSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { DEFAULT_STORE_DIR, ProxyConfigError, parseEnvText } from "./proxylifecycle.mjs";

export const FORWARDABLE_NAMES = ["GH_TOKEN", "TAILSCALE_AUTHKEY", "OBSIDIAN_API_KEY"];

export function loadForwards(opts = {}) {
  const storeDir = opts.storeDir || process.env.RPI_PROXY_STORE_DIR || DEFAULT_STORE_DIR;
  const file = join(storeDir, "forwards.env");
  if (!existsSync(file)) return {};
  const mode = statSync(file).mode & 0o777;
  if (mode !== 0o600) {
    throw new ProxyConfigError(`${file} is not 0600 (got ${mode.toString(8)}) — chmod 600 ${file}, then re-run`);
  }
  const forwards = parseEnvText(readFileSync(file, "utf8"));
  for (const [k, v] of Object.entries(forwards)) {
    if (!v) {
      throw new ProxyConfigError(
        `${file}: ${k} has an empty value — a declared forward must carry its value in ${file} (add ${k}=value there, or remove the ${k}= line from it and from .sandcastle/.env)`,
      );
    }
  }
  for (const name of opts.exclude || []) delete forwards[name];
  const allow = new Set(FORWARDABLE_NAMES);
  const dropped = [];
  for (const k of Object.keys(forwards)) {
    if (!allow.has(k)) {
      dropped.push(k);
      delete forwards[k];
    }
  }
  if (dropped.length) {
    process.stderr.write(
      `credential-proxy forwards: dropped ${dropped.join(", ")} from ${file} — not on the forwardable allowlist (${FORWARDABLE_NAMES.join(", ")}). Provider keys belong in provider-keys.env (0600, the per-run sidecar alone holds them); any other forward needs a deliberate allowlist change in .sandcastle/forwards.mjs.\n`,
    );
  }
  return forwards;
}
