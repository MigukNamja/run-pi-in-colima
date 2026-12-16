import assert from "node:assert/strict";
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync } from "node:fs";
import { join, resolve } from "node:path";

const ROOT = resolve(import.meta.dirname, "..", "..");

export const PROXY_FAMILY = [
  "forwards.mjs",
  ...readdirSync(join(ROOT, ".sandcastle", "proxylifecycle")).map((n) => `proxylifecycle/${n}`),
];

const ABOVE_RE = /\bfrom "\.\.\/([^"]+)"/g;

const ABOVE = [...new Set(
  PROXY_FAMILY
    .filter((f) => f.startsWith("proxylifecycle/"))
    .flatMap((f) => [...readFileSync(join(ROOT, ".sandcastle", f), "utf8").matchAll(ABOVE_RE)].map((m) => m[1]))
    .filter((f) => !PROXY_FAMILY.includes(f)),
)];

export const STAGED_FAMILY = [...PROXY_FAMILY, ...ABOVE];

export function copyProxyFamily(destDir) {
  assert(typeof destDir === "string" && destDir.length > 0, `copyProxyFamily was asked to stage the proxy lifecycle into ${JSON.stringify(destDir)}, and an empty destination joins every family member onto a relative proxylifecycle/ — the copy would land in whichever tree the process sits in rather than in the sandbox under test`);
  mkdirSync(join(destDir, "proxylifecycle"), { recursive: true });
  for (const f of STAGED_FAMILY) copyFileSync(join(ROOT, ".sandcastle", f), join(destDir, f));
  const missing = STAGED_FAMILY.filter((f) => !existsSync(join(destDir, f)));
  assert(missing.length === 0, `copyProxyFamily was told to stage the proxy lifecycle into ${JSON.stringify(destDir)} and left ${JSON.stringify(missing)} uncopied, and the sandbox sources proxylifecycle/ at startup — a half-staged family starts a proxy that half works, which reads as a lifecycle fault rather than as a staging fault`);
}
