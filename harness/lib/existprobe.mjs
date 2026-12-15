import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";

export function existAll(root, relPaths) {
  assert(typeof root === "string" && root.length > 0, `existAll probed for ${JSON.stringify(relPaths?.length)} paths under ${JSON.stringify(root)}, and an empty root probes relative to wherever the suite happens to run — the set it answers names files of the wrong tree`);
  assert(Array.isArray(relPaths) && relPaths.length > 0, `existAll probed for no paths at all, and its answer is the set of paths that exist — an empty request answers the empty set, which a caller reads as "none of the entries survived" rather than as a probe that was never asked`);
  const uniq = [...new Set(relPaths)];
  const r = spawnSync("bash", ["-c", 'for p in "$@"; do [ -e "$p" ] && printf \'%s\\0\' "$p"; done\nexit 0', "exist-all", ...uniq], { cwd: root, encoding: "utf8" });
  assert.equal(r.status, 0, `existence probe over ${uniq.length} paths failed: ${r.stderr}`);
  const present = new Set(r.stdout.split("\0").filter(Boolean));
  assert([...present].every((p) => uniq.includes(p)), `the existence probe answered ${JSON.stringify([...present].find((p) => !uniq.includes(p)))}, which was never one of the ${uniq.length} paths it was given — a caller testing existSet.has(entry) is then answered by a path from somewhere else`);
  return present;
}
