import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";

export const SOCK_ROOT_ENV = "SUITE_SOCK_ROOT";
export const SOCK_DIR_BUDGET = 80;

const sockBases = () => [process.env.XDG_RUNTIME_DIR, "/tmp"].filter(Boolean);

export function makeSockRoot(bases = sockBases()) {
  for (const base of bases) {
    if (base.length + "/ss-XXXXXX".length > SOCK_DIR_BUDGET) continue;
    try {
      mkdirSync(base, { recursive: true });
      return mkdtempSync(join(base, "ss-"));
    } catch {
      continue;
    }
  }
  throw new Error(`no short writable base for unix sockets among ${bases.join(", ")}: sun_path allows ~104 bytes`);
}

let lazyRoot = null;

export function sockRoot() {
  if (process.env[SOCK_ROOT_ENV]) return process.env[SOCK_ROOT_ENV];
  if (!lazyRoot) {
    lazyRoot = makeSockRoot();
    process.on("exit", () => rmSync(lazyRoot, { recursive: true, force: true }));
  }
  return lazyRoot;
}

export function sockDir(prefix) {
  const dir = mkdtempSync(join(sockRoot(), prefix));
  if (dir.length > SOCK_DIR_BUDGET) throw new Error(`socket dir ${dir} is ${dir.length} bytes, over the ${SOCK_DIR_BUDGET}-byte budget that keeps <dir>/<leaf> inside sun_path`);
  return dir;
}
