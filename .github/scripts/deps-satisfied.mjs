/**
 * Seam: domains.json requires[] entries that declare servedBy — a requires
 * path whose dependency tree lives in another environment's copy (the AFK
 * image bakes the front-end's linux tree at /home/agent/node_modules). A served path must never be provisioned into
 * the shared tree: the marker file the image writes names the lockfile the
 * baked tree was built from, and this predicate compares it with the
 * lockfile on disk. The deps step (.github/scripts/verify-local.sh) and the
 * domains runner (.github/scripts/domains.mjs) both consult it, so host and
 * container agree on when a requires path is present (the shared tree has
 * it), served (the baked tree matches the current lockfile) or stale (the
 * baked tree names an older lockfile — the served tree is rebuilt by the
 * image, never repaired in place, and the refusers name both hashes).
 * Pin: guards/frontendtree.test.mjs and .github/scripts/test/verifylocal.test.mjs.
 */
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, realpathSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import { fileURLToPath } from "node:url";

export function lockfileSha256(path) {
  assert(typeof path === "string" && path.length > 0, `lockfileSha256 hashes the file at ${JSON.stringify(path)}, and an empty path reads the process's own directory as a stream`);
  assert(existsSync(path), `lockfileSha256 hashes ${JSON.stringify(path)} off the disk, and its only caller serves it a lockfile it has just seen exist — a path that is gone throws ENOENT out of the middle of the verdict meant to print two hashes`);
  return createHash("sha256").update(readFileSync(path)).digest("hex");
}

function rooted(root, path) {
  assert(typeof root === "string" && root.length > 0, `rooted joins ${JSON.stringify(path)} onto ${JSON.stringify(root)}, and an empty root would leave a relative path pointing at the process's own directory`);
  assert(typeof path === "string" && path.length > 0, `rooted joins ${JSON.stringify(path)}, which its callers read out of domains.json as servedBy or servedLockfile; a blank one names no file at all`);
  return isAbsolute(path) ? path : join(root, path);
}

function servedState(root, need, marker) {
  assert(typeof marker === "string" && marker.length > 0, `servedState reads the hash of the baked tree out of the marker at ${JSON.stringify(marker)}, and requiresState calls it only once that path exists`);
  const lockfile =
    typeof need.servedLockfile === "string" && need.servedLockfile ? rooted(root, need.servedLockfile) : null;
  if (!lockfile || !existsSync(lockfile)) return { state: "stale", served: markerSha(marker), current: "unknown" };
  const served = markerSha(marker);
  const current = lockfileSha256(lockfile);
  assert(typeof served === "string" && typeof current === "string", `servedState compared ${JSON.stringify(served)} with ${JSON.stringify(current)}, and outcomes.mjs prints both halves of a stale comparison verbatim — a side that is not a string prints as undefined in a human's refusal`);
  assert(/^[0-9a-f]{64}$/.test(current), `servedState hashed ${JSON.stringify(lockfile)} into ${JSON.stringify(current)}, and it prints that string next to the marker the image wrote — any other shape reads every served tree as stale against a lockfile that never changed`);
  return served === current ? { state: "served", served, current } : { state: "stale", served, current };
}

export function requiresState(root, need) {
  assert(typeof root === "string" && root.length > 0, `requiresState judges the entry against the tree at ${JSON.stringify(root)}, and every caller resolves that root before it asks`);
  assert(need === null || typeof need === "object", `requiresState judges the domains.json entry ${JSON.stringify(need)}, and an entry that is neither null nor an object would read as absent instead of being refused`);
  if (!need || typeof need.path !== "string" || !need.path) return { state: "absent" };
  if (existsSync(rooted(root, need.path))) return { state: "present" };
  if (typeof need.servedBy !== "string" || !need.servedBy) return { state: "absent" };
  const marker = rooted(root, need.servedBy);
  if (!existsSync(marker)) return { state: "absent" };
  return servedState(root, need, marker);
}

function markerSha(marker) {
  assert(typeof marker === "string" && marker.length > 0, `markerSha reads the lockfile hash the image left at ${JSON.stringify(marker)}, and an empty path reads the process's own directory as a marker`);
  assert(existsSync(marker), `markerSha reads ${JSON.stringify(marker)} the same way servedState reads it, and requiresState reaches this point only after that marker exists`);
  try {
    return readFileSync(marker, "utf8").trim();
  } catch {
    return "unknown";
  }
}

function main(argv) {
  assert(Array.isArray(argv), `main reads ${typeof argv}, and its only caller hands it process.argv.slice(2), which is always an array`);
  assert(argv.every((a) => typeof a === "string"), `main takes ${JSON.stringify(argv.find((a) => typeof a !== "string"))} as an argument and hands it to requiresState, which joins it onto the root; a non-string names no file`);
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
  assert(process.argv.length > 0, `isMainModule reads ${JSON.stringify(process.argv[1])} as the entry point node started, and every node process carries an argv`);
  if (!process.argv[1]) return false;
  try {
    const here = realpathSync(fileURLToPath(import.meta.url));
    const entry = realpathSync(process.argv[1]);
    assert(here.length > 0 && entry.length > 0, `isMainModule compared ${JSON.stringify(entry)} with ${JSON.stringify(here)}, and a blank side would make every module read as this one's entry point`);
    return entry === here;
  } catch {
    return false;
  }
}

if (isMainModule()) {
  process.exit(main(process.argv.slice(2)));
}
