import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";

export function followerLines(marker) {
  assert(marker?.length > 0, `followerLines looked for processes naming ${JSON.stringify(marker)}, and that string is the only thing a candidate line is matched against — an empty marker matches every shell on the host and the caller reports processes it never started`);
  const ps = spawnSync("ps", ["axo", "args"], { encoding: "utf8" });
  if (ps.status !== 0) return [];
  assert(typeof ps.stdout === "string", `followerLines read exit status ${JSON.stringify(ps.status)} out of the process-table query and got ${JSON.stringify(ps.stdout)} as its listing, and it splits that text into lines — a null listing means the table was never read and an empty answer reads as no follower survived`);
  const lines = ps.stdout
    .split("\n")
    .filter((l) => /(^|\/)tail /.test(l) || /(^|\/)sh -c /.test(l))
    .filter((l) => l.includes(marker));
  return lines;
}