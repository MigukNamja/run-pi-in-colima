import { copyFileSync, mkdirSync, readdirSync } from "node:fs";
import { join, resolve } from "node:path";

const ROOT = resolve(import.meta.dirname, "..", "..");

export const PROXY_FAMILY = [
  "forwards.mjs",
  ...readdirSync(join(ROOT, ".sandcastle", "proxylifecycle")).map((n) => `proxylifecycle/${n}`),
];

export function copyProxyFamily(destDir) {
  mkdirSync(join(destDir, "proxylifecycle"), { recursive: true });
  for (const f of PROXY_FAMILY) copyFileSync(join(ROOT, ".sandcastle", f), join(destDir, f));
}
