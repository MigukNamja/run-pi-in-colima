import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { cpTree } from "./cptree.mjs";

export const ROOT = resolve(import.meta.dirname, "..", "..");
export const STAMP = "bin/lib/image/pimirrorlib/stampvalues.sh";
export const HEX_A = "a".repeat(64);
export const HEX_B = "b".repeat(64);
export const STALE = `PIMIRROR_TPL_SHA_DOCKERFILE="${HEX_A}"\nPIMIRROR_TPL_SHA_DOCKERFILE_AFK="${HEX_B}"\n`;

export function sourceTree() {
  const dir = mkdtempSync(join(tmpdir(), "shiptopo-src-"));
  cpTree(join(ROOT, "bin"), join(dir, "bin"), { recursive: true });
  rmSync(join(dir, STAMP), { force: true });
  mkdirSync(join(dir, "tui-run", "src"), { recursive: true });
  cpTree(join(ROOT, "tui-run", "src", "pipatch-cli.mjs"), join(dir, "tui-run", "src", "pipatch-cli.mjs"));
  spawnSync("git", ["init", "-q", dir]);
  return dir;
}

export function consumer() {
  const dir = mkdtempSync(join(tmpdir(), "shiptopo-con-"));
  spawnSync("git", ["init", "-q", dir]);
  return dir;
}

export function run({ cwd, target = ".", srcDir, calls }) {
  const script = [
    "set -euo pipefail",
    `die() { printf '%s\\n' "ERROR: $*" >&2; exit 1; }`,
    `info() { printf '%s\\n' "$*"; }`,
    `SCRIPT_DIR=${JSON.stringify(srcDir)}`,
    `source "$SCRIPT_DIR/lib/slice/shipmanifest.sh"`,
    `cd ${JSON.stringify(target)}`,
    ...calls,
  ].join("\n");
  return spawnSync("bash", ["-c", script], { encoding: "utf8", cwd });
}

export const launchers = "mkdir -p bin && touch bin/afk.sh bin/tui.sh";
export const provision = ["shipmanifest_ship \"$SCRIPT_DIR\"", launchers, "shipmanifest_verify"];
