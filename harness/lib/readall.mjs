import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";

export function readAllFiles(root, relPaths) {
  assert(typeof root === "string" && root.length > 0, `readAllFiles ran its reader with cwd ${JSON.stringify(root)}, and an empty cwd resolves every relative path against the process's own working directory — the run would read another tree's files and report them as this one's`);
  assert(Array.isArray(relPaths) && relPaths.every((p) => typeof p === "string"), `readAllFiles was asked to read ${JSON.stringify(relPaths)} under ${JSON.stringify(root)}, and the list is spread straight into the reader's argv — a value that is not a list would be spread as its characters or throw, and the caller would read that as an empty map where every file agrees`);
  const r = spawnSync(
    "bash",
    [
      "-c",
      'while [ $# -gt 0 ]; do if [ ! -f "$1" ] || [ ! -r "$1" ]; then printf "read-all: cannot read %s\\n" "$1" >&2; exit 1; fi; c=""; IFS= read -r -d "" c < "$1" || true; printf "%s\\0%s\\0" "$1" "$c"; shift; done',
      "read-all",
      ...relPaths,
    ],
    { cwd: root, encoding: "buffer", maxBuffer: 1 << 26 },
  );
  if (r.status !== 0) {
    throw new Error(`read-all failed over ${relPaths.length} files under ${root}: ${r.stderr}`);
  }
  const files = new Map();
  let i = 0;
  const b = r.stdout;
  while (i < b.length) {
    const z1 = b.indexOf(0, i);
    const z2 = b.indexOf(0, z1 + 1);
    files.set(b.subarray(i, z1).toString("utf8"), b.subarray(z1 + 1, z2));
    i = z2 + 1;
  }
  return files;
}
