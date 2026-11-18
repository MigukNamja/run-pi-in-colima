import { copyFileSync, readdirSync } from "node:fs";
import { join, resolve } from "node:path";

const ROOT = resolve(import.meta.dirname, "..", "..");

export const PROXY_FAMILY = readdirSync(join(ROOT, ".sandcastle")).filter((n) => n === "forwards.mjs" || n === "proxylifecycle.mjs" || n.startsWith("proxylifecycle-"));

export function copyProxyFamily(destDir) {
  for (const f of PROXY_FAMILY) copyFileSync(join(ROOT, ".sandcastle", f), join(destDir, f));
}
