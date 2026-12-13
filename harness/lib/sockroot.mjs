import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";

export const SOCK_ROOT_ENV = "SUITE_SOCK_ROOT";
export const SOCK_DIR_BUDGET = 80;

const sockBases = () => {
  const bases = [process.env.XDG_RUNTIME_DIR, "/tmp"].filter(Boolean);
  assert(Array.isArray(bases), `sockBases listed ${JSON.stringify(bases)} as the directories unix sockets may live in, and makeSockRoot walks that list in order — a non-array throws instead of reaching the refusal that names the sun_path budget`);
  assert(bases.every((b) => b.length > 0), `sockBases listed ${JSON.stringify(bases)} as the directories unix sockets may live in, and an empty entry joins to a relative socket path the kernel resolves against the working directory — the socket lands somewhere no other part of the run looks for it`);
  return bases;
};

export function makeSockRoot(bases = sockBases()) {
  assert(Array.isArray(bases), `makeSockRoot was handed ${JSON.stringify(bases)} as the directories to try for a short socket root, and it walks them in order — a non-array throws instead of refusing with the message that names the budget`);
  assert(bases.every((b) => b.length > 0), `makeSockRoot was handed ${JSON.stringify(bases)} as the directories to try, and an empty entry joins to a path that mkdirSync creates relative to the working directory — a socket root appears inside the tree the run is testing`);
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
  const forced = process.env[SOCK_ROOT_ENV];
  assert(forced === undefined || forced.length > 0, `sockRoot read ${JSON.stringify(forced)} out of ${SOCK_ROOT_ENV}, and an empty value is falsy — the root would be built fresh instead of the one this run named, and its sockets land where the rest of the run is not looking`);
  if (forced) return forced;
  if (!lazyRoot) {
    lazyRoot = makeSockRoot();
    process.on("exit", () => rmSync(lazyRoot, { recursive: true, force: true }));
  }
  assert(existsSync(lazyRoot), `sockRoot settled on ${JSON.stringify(lazyRoot)} as the directory every socket in the run shares, and it is not there — each socket directory then fails to bind and the failure reads as a refused connection rather than as a missing root`);
  return lazyRoot;
}

export function sockDir(prefix) {
  assert(prefix?.length > 0, `sockDir made a socket directory for ${JSON.stringify(prefix)} inside the run's socket root, and mkdtemp with an empty prefix names it after the prefix alone — two suites sharing the root would collide on one name and one would bind over the other's socket`);
  const dir = mkdtempSync(join(sockRoot(), prefix));
  assert(existsSync(dir), `sockDir made ${JSON.stringify(dir)} for ${JSON.stringify(prefix)} and it is not there, and every socket in the run binds under it — the bind fails with ENOENT and reads as a refused connection rather than as a directory that was never created`);
  if (dir.length > SOCK_DIR_BUDGET) throw new Error(`socket dir ${dir} is ${dir.length} bytes, over the ${SOCK_DIR_BUDGET}-byte budget that keeps <dir>/<leaf> inside sun_path`);
  return dir;
}
