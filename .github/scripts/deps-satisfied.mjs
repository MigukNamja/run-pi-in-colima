/**
 * Seam: domains.json requires[] entries that declare servedBy — a requires
 * path whose dependency tree lives in another environment's copy (the AFK
 * image bakes the front-end's linux tree at /home/agent/node_modules, the
 * ADR-0049 row-8 amendment). A served path must never be provisioned into
 * the shared tree: the marker file the image writes names the lockfile the
 * baked tree was built from, and this predicate compares it with the
 * lockfile on disk. The deps step (.github/scripts/verify-local.sh) and the
 * domains runner (.github/scripts/domains.mjs) both consult it, so host and
 * container agree on when a requires path is present (the shared tree has
 * it), served (the baked tree matches the current lockfile) or stale (the
 * baked tree names an older lockfile — the served tree is rebuilt by the
 * image, never repaired in place, and the refusers name both hashes).
 * Pin: test/frontendtree.test.mjs and test/verifylocal.test.mjs.
 */
import { createHash } from "node:crypto";
import { existsSync, readFileSync, realpathSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import { fileURLToPath } from "node:url";

export function lockfileSha256(path) {
  return createHash("sha256").update(readFileSync(path)).digest("hex");
}

function rooted(root, path) {
  return isAbsolute(path) ? path : join(root, path);
}

function servedState(root, need, marker) {
  const lockfile =
    typeof need.servedLockfile === "string" && need.servedLockfile ? rooted(root, need.servedLockfile) : null;
  if (!lockfile || !existsSync(lockfile)) return { state: "stale", served: markerSha(marker), current: "unknown" };
  const served = markerSha(marker);
  const current = lockfileSha256(lockfile);
  return served === current ? { state: "served", served, current } : { state: "stale", served, current };
}

export function requiresState(root, need) {
  if (!need || typeof need.path !== "string" || !need.path) return { state: "absent" };
  if (existsSync(rooted(root, need.path))) return { state: "present" };
  if (typeof need.servedBy !== "string" || !need.servedBy) return { state: "absent" };
  const marker = rooted(root, need.servedBy);
  if (!existsSync(marker)) return { state: "absent" };
  return servedState(root, need, marker);
}

function markerSha(marker) {
  try {
    return readFileSync(marker, "utf8").trim();
  } catch {
    return "unknown";
  }
}

function main(argv) {
  const [root, path, servedBy, servedLockfile] = argv;
  if (!root || !path) {
    process.stderr.write("usage: node deps-satisfied.mjs <repo-root> <path> [servedBy-marker] [servedLockfile]\n");
    return 2;
  }
  const st = requiresState(root, { path, servedBy, servedLockfile });
  process.stdout.write(st.state === "stale" ? `stale ${st.served} ${st.current}\n` : `${st.state}\n`);
  if (st.state === "present" || st.state === "served") return 0;
  if (st.state === "stale") return 4;
  return 1;
}

function isMainModule() {
  if (!process.argv[1]) return false;
  try {
    return realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

if (isMainModule()) {
  process.exit(main(process.argv.slice(2)));
}
