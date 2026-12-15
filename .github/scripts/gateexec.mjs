/**
 * Seam: .github/scripts/gateexec.mjs — how the gates that judge a tree spawn git and gh: the argv,
 * cwd and repository-scoping preconditions every gate call owes, and nothing else, so a gate reads
 * the spawn's own status, stdout and stderr instead of a second vocabulary for them.
 */

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";

export function spawnGit(args, { cwd = process.cwd(), maxBuffer } = {}) {
  assert(Array.isArray(args) && args.length > 0 && args.every((a) => typeof a === "string" && a.length > 0), `git ran ${JSON.stringify(args)}, and an empty argv or a blank word prints git's usage or reads a ref as something else`);
  assert(typeof cwd === "string" && cwd.length > 0 && (maxBuffer === undefined || (Number.isInteger(maxBuffer) && maxBuffer > 0)), `git ran in ${JSON.stringify(cwd)} with a read ceiling of ${JSON.stringify(maxBuffer)}, and an empty cwd or a non-positive ceiling answers for another tree or reads a truncation as the whole answer`);
  return spawnSync("git", args, { cwd, encoding: "utf8", maxBuffer });
}

export function gh(binary, root, words) {
  assert(typeof binary === "string" && binary.length > 0, `gh ran ${JSON.stringify(binary)}, and a blank binary spawns nothing at all`);
  assert(Array.isArray(words) && words.length > 0, `gh ran ${JSON.stringify(words)}, and an empty argv prints gh's usage instead of answering the query the gate reads`);
  assert(words.every((a) => typeof a === "string" && a.length > 0), `gh ran ${JSON.stringify(words)}, and a blank argument reaches gh as an empty flag rather than the value the caller meant`);
  assert(typeof root === "string" && root.length > 0, `gh ran in ${JSON.stringify(root)}, and an empty cwd resolves the repository gh defaults to`);
  assert(words.every((a, i) => a !== "-R" || (i + 1 < words.length && typeof words[i + 1] === "string" && words[i + 1].length > 0)), `gh is told which repository to read or write with -R ${JSON.stringify(words)}, and a call whose -R names nothing touches whatever repository gh falls back to`);
  const r = spawnSync(binary, words, { cwd: root, encoding: "utf8" });
  assert(Number.isInteger(r.status), `gh answered status ${JSON.stringify(r.status)} for ${JSON.stringify(words)}, and a null status means the spawn never ran, which must not read as a failure the gate can act on`);
  return r.status === 0 ? { ok: true, out: r.stdout } : { ok: false, out: r.stderr };
}
