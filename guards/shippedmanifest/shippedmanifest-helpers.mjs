import { spawnSync } from "node:child_process";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { resolve } from "node:path";

const ROOT = resolve(import.meta.dirname, "..", "..");
const PHASE = resolve(ROOT, "bin", "lib", "launchers.sh");
const MODULE = resolve(import.meta.dirname, "..", "..", "bin", "lib", "slice", "shipmanifest.sh");
const AFK_SHIPGATE = resolve(import.meta.dirname, "..", "..", "bin", "lib", "slice", "afkslicelib", "shipgate.sh");
const CLEAN = resolve(import.meta.dirname, "..", "..", "bin", "lib", "clean.sh");
const README = resolve(import.meta.dirname, "..", "..", "README.md");

export function runModule({ cwd, call }) {
  assert(typeof call === "string" && call.length > 0, `runModule was handed ${JSON.stringify(call)} to run inside a sourced shipmanifest.sh shell, and an empty call exits 0 with no output — a probe that ran nothing would read as a module that answered correctly`);
  assert(existsSync(cwd), `runModule was handed ${JSON.stringify(cwd)} as its working directory and it does not exist, so spawnSync fails with an opaque ENOENT instead of naming the missing fixture`);
  return spawnSync(
    "bash",
    [
      "-c",
      `set -euo pipefail\n` +
        `die() { printf '%s\\n' "ERROR: $*" >&2; exit 1; }\n` +
        `info() { printf '%s\\n' "$*"; }\n` +
        `SCRIPT_DIR="${resolve(MODULE, "..", "..", "..")}"; source "${MODULE}"\n` +
        `${call}`,
    ],
    { encoding: "utf8", cwd },
  );
}

export { ROOT, PHASE, MODULE, AFK_SHIPGATE, CLEAN, README };
