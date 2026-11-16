import { spawnSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

const PIMIRROR = resolve(import.meta.dirname, "..", "..", "bin", "lib", "pimirror.sh");

export function writeStampValues(pimirrorlibDir) {
  const r = spawnSync("bash", ["-c", `set -euo pipefail\nsource ${JSON.stringify(PIMIRROR)}\npimirror_stamp_values_print`], { encoding: "utf8" });
  if (r.status !== 0) throw new Error(`stamp derive failed: ${r.stderr}`);
  writeFileSync(join(pimirrorlibDir, "stampvalues.sh"), r.stdout);
}
