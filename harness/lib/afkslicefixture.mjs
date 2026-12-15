import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { MODEL, STOCK_MAIN } from "./afkslicemain.mjs";

export const ROOT = resolve(import.meta.dirname, "..", "..");
export const MODULE = resolve(ROOT, "bin", "lib", "slice", "afkslice.sh");
export const SHIPMANIFEST = resolve(ROOT, "bin", "lib", "slice", "shipmanifest.sh");
export const GOLDEN = resolve(ROOT, "harness", "fixtures", "templates", "Dockerfile.afk.golden");
export const TPL = resolve(ROOT, "bin", "lib", "slice", "tpl", "Dockerfile.afk.tpl");

const MODEL_REF = "greenpt/glm-5.3-flash";
const THINKING = "medium";
export const IMAGE = "sandcastle:fixture-afk";
export const KEYS = "GREENPT_API_KEY TENSORX_API_KEY";

export function makeAfksliceRepo() {
  const dir = mkdtempSync(join(tmpdir(), "afkslice-"));
  mkdirSync(join(dir, ".sandcastle"), { recursive: true });
  mkdirSync(join(dir, "stock"), { recursive: true });
  mkdirSync(join(dir, "stub"), { recursive: true });
  writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "afkslice-fixture", version: "0.0.0", private: true }, null, 2) + "\n");
  writeFileSync(join(dir, "stock", "main.mts"), STOCK_MAIN);
  writeFileSync(join(dir, "stock", "prompt.md"), "work the queue\n");
  writeFileSync(join(dir, "stock", "Dockerfile"), "FROM node:22-bookworm\n");
  writeFileSync(join(dir, ".sandcastle", "models.json"), JSON.stringify({ providers: {} }, null, 2) + "\n");
  for (const name of ["docker", "gh"]) writeFileSync(join(dir, "stub", name), "#!/bin/sh\nexit 1\n");
  writeFileSync(join(dir, "stub", "pi"), "#!/bin/sh\necho 9.9.9\n");
  chmodSync(join(dir, "stub", "docker"), 0o755);
  chmodSync(join(dir, "stub", "gh"), 0o755);
  chmodSync(join(dir, "stub", "pi"), 0o755);
  const gi = spawnSync("git", ["init", "-q"], { cwd: dir });
  assert.equal(gi.status, 0,
    "the fixture must be a git repo — init-repo.sh refuses a non-git directory and the #279 comment-strip post-pass rides repoRoot(), so a non-git fixture no longer models the phase's contract");
  assert(existsSync(join(dir, ".sandcastle", "models.json")), `makeAfksliceRepo wrote the provider list the slice phase reads at ${JSON.stringify(join(dir, ".sandcastle", "models.json"))}, and the phase resolves every model reference through it — a fixture without it fails inside the slice with the phase's own error rather than at setup`);
  assert(existsSync(join(dir, "stub", "docker")) && (statSync(join(dir, "stub", "docker")).mode & 0o111) !== 0, `makeAfksliceRepo built the docker stub at ${JSON.stringify(join(dir, "stub", "docker"))} and it is not executable, so the fixture's PATH falls through to the host's docker — a phase run that reaches a real daemon no longer tests the offline contract the stub stands in for`);
  return dir;
}

export function runAfkslicePhase(repoDir, { root = ROOT } = {}) {
  assert(typeof repoDir === "string" && repoDir.length > 0, `runAfkslicePhase was told to run the slice phase in ${JSON.stringify(repoDir)}, and the directory is interpolated into the script's cd — an empty value cds to the harness working directory and the phase would then write its buckets over this tree`);
  assert(typeof root === "string" && root.length > 0, `runAfkslicePhase sources bin/lib/slice/afkslice.sh from ${JSON.stringify(root)}, and an empty root resolves to the phase script relative to wherever the suite happens to run — a phase sourced from the wrong tree tests a different contract than the one named`);
  const buckets = join(repoDir, "buckets.txt");
  const script = [
    "set -euo pipefail",
    `cd ${JSON.stringify(repoDir)}`,
    'die() { printf \'%s\\n\' "ERROR: $*" >&2; exit 9; }',
    'info() { :; }',
    'warn() { WARN_CALLS="$WARN_CALLS|$1"; }',
    'WARN_CALLS=""',
    'ENSURE_DI_CALLS=0',
    'ensure_dockerignore() { ENSURE_DI_CALLS=$((ENSURE_DI_CALLS+1)); }',
    'SECRET_GATE_CALLS=""',
    `SCRIPT_DIR=${JSON.stringify(resolve(root, "bin"))}`,
    `MODEL=${JSON.stringify(MODEL)}`,
    `MODEL_REF=${JSON.stringify(MODEL_REF)}`,
    `THINKING=${JSON.stringify(THINKING)}`,
    `IMAGE_AFK=${JSON.stringify(IMAGE)}`,
    `PK_REQUIRED_LIST=${JSON.stringify(KEYS)}`,
    'TRACKER=github-issues',
    'SKIP_BUILD=1',
    'dockerignore_entries() { printf "%s\\n" "node_modules" ".git" ".sandcastle/.env"; }',
    `source ${JSON.stringify(resolve(root, "bin", "lib", "slice", "afkslice.sh"))}`,
    'secret_literal_in() { SECRET_GATE_CALLS="$SECRET_GATE_CALLS|$1"; return 1; }',
    'phase_afk_slice stock afktmp',
    '{ printf "guard_pats=%s\\n" "${AFK_GUARD_PATS[*]}"; (IFS=$\'\\x1f\'; printf "main_pins=%s\\n" "${AFK_MAIN_PINS[*]}"); } > ' + JSON.stringify(buckets),
    '{ printf "secret_gate=%s\\n" "$SECRET_GATE_CALLS"; printf "ensure_di=%s\\n" "$ENSURE_DI_CALLS"; printf "warn_calls=%s\\n" "$WARN_CALLS"; } >> ' + JSON.stringify(buckets),
  ].join("\n");
  return { r: spawnSync("bash", ["-c", script], { encoding: "utf8", env: { ...process.env, PATH: `${join(repoDir, "stub")}:${process.env.PATH}` } }), buckets };
}

export const readBucket = (txt, key) => {
  assert(typeof txt === "string", `readBucket was handed ${JSON.stringify(txt)} as the buckets file the phase wrote, and it splits that on newlines — a non-string has no split and every lookup reads as absent rather than as a failure`);
  assert(typeof key === "string" && key.length > 0, `readBucket looked for ${JSON.stringify(key)} in the phase's buckets, and the key prefixes the line it matches — an empty key matches the first line of the file whatever it holds`);
  const line = txt.split("\n").find((l) => l.startsWith(key + "="));
  return line ? line.slice(key.length + 1) : "";
};
