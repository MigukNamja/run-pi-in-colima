/**
 * Seam: harness/lib/launchertail.mjs — the committed launcher's recovery tail, the text after
 * `source bin/lib/afksync.sh` that carries the #186 watcher. The live harness assembles a script
 * from it and the afksync suites assert on it, so the cut lives once.
 */

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { AFK_SH } from "./afklivestub.mjs";

export function launcherTail() {
  const src = readFileSync(AFK_SH, "utf8");
  assert(src.length > 0, `launcherTail read ${JSON.stringify(src.length)} bytes of the committed launcher at ${JSON.stringify(AFK_SH)}, and it cuts the recovery tail out of that text — an empty read assembles a script that sources nothing and the run starts with no watcher`);
  const at = src.indexOf("source bin/lib/afksync.sh");
  assert.ok(at > 0, "committed launcher must carry the recovery tail (the #186 watcher lives inside it)");
  const tail = src.slice(at);
  assert(tail.length > 0, `launcherTail cut ${JSON.stringify(tail.length)} bytes starting at the recovery tail of ${JSON.stringify(AFK_SH)}, and the watcher under test lives in that text — an empty cut assembles a script whose run never starts`);
  return tail;
}