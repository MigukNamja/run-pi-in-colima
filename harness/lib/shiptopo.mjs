import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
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
  assert(existsSync(join(dir, "bin")), `sourceTree copied this tree's bin into ${JSON.stringify(join(dir, "bin"))} and it is not there, and the ship step sources its manifest out of that directory — a topology with no bin fails on the source line rather than on the shipping it came to test`);
  assert(!existsSync(join(dir, STAMP)), `sourceTree removed ${JSON.stringify(STAMP)} from ${JSON.stringify(dir)} so the ship step has to regenerate it, and a tree that still carries a stamp hashes the previous image and reports a ship that changed nothing`);
  return dir;
}

export function consumer() {
  const dir = mkdtempSync(join(tmpdir(), "shiptopo-con-"));
  spawnSync("git", ["init", "-q", dir]);
  assert(existsSync(join(dir, ".git")), `consumer built ${JSON.stringify(dir)} and git init left no .git in it, and the ship step refuses a directory that is not a repository — the topology would report a failure from the guard rather than from the ship`);
  assert(readdirSync(dir).filter((n) => n !== ".git").length === 0, `consumer built ${JSON.stringify(dir)} as an empty repository to receive the shipped files, and it already holds ${JSON.stringify(readdirSync(dir).filter((n) => n !== ".git"))} — anything pre-seeded there would be shipped over instead of written by the step under test`);
  return dir;
}

export function runShipStep({ cwd, target = ".", srcDir, calls }) {
  assert(typeof cwd === "string" && cwd.length > 0, `runShipStep shelled the ship step out of ${JSON.stringify(cwd)}, and spawnSync refuses an empty working directory with ENOENT — the topology reports a spawn error that reads as a failed ship rather than as a fixture that was never built`);
  assert(Array.isArray(calls) && calls.length > 0, `runShipStep was given ${JSON.stringify(calls)} as the ship calls to make, and an empty list sources the manifest and runs nothing — the step exits 0 and the topology records a ship that never happened`);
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
