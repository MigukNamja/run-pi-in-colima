import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";

export function committedBytes(root, rel) {
  const r = spawnSync("git", ["show", `HEAD:${rel}`], { cwd: root, encoding: "buffer", maxBuffer: 1 << 26 });
  if (r.status === 0) return r.stdout;
  return readFileSync(join(root, rel));
}
