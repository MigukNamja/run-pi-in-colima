import { existsSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { DEFAULT_STORE_DIR, ProxyConfigError, parseEnvText } from "./proxylifecycle.mjs";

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
  return forwards;
}
