import { spawnSync } from "node:child_process";

export function readAllFiles(root, relPaths) {
  const r = spawnSync(
    "bash",
    [
      "-c",
      'while [ $# -gt 0 ]; do IFS= read -r -d "" c < "$1" || true; printf "%s\\0%s\\0" "$1" "$c"; shift; done',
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
