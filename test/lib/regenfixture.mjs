import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export function buildFixture(dir) {
  const repo = join(dir, "repo");
  const initDir = join(dir, "init");
  const stub = join(dir, "stub");
  mkdirSync(join(repo, ".sandcastle"), { recursive: true });
  mkdirSync(initDir, { recursive: true });
  mkdirSync(stub, { recursive: true });
  writeFileSync(join(repo, "package.json"), JSON.stringify({ name: "regenparity-fixture", version: "0.0.0", private: true }, null, 2) + "\n");
  const gi = spawnSync("git", ["init", "-q"], { cwd: repo });
  if (gi.status !== 0) {
    throw new Error(
      "the fixture repo must be a git repo — init-repo.sh refuses a non-git directory (line 204) and the #279 comment-strip post-pass inside phase_afk_slice rides repoRoot(), so a non-git fixture no longer models the real path",
    );
  }
  for (const name of ["docker", "gh"]) writeFileSync(join(stub, name), "#!/bin/sh\nexit 1\n");
  writeFileSync(join(stub, "pi"), "#!/bin/sh\necho 9.9.9\n");
  for (const name of ["docker", "gh", "pi"]) chmodSync(join(stub, name), 0o755);
  return { repo, initDir, stub, env: { ...process.env, PATH: `${stub}:${process.env.PATH}` } };
}

export function stockInit({ initDir, scCli, template, tracker, model, env }) {
  const init = spawnSync(process.execPath, [
    scCli, "init",
    "--agent", "pi", "--sandbox", "docker",
    "--template", template, "--issue-tracker", tracker, "--model", model,
    "--create-label", "true", "--build-image", "false", "--install-template-deps", "false",
  ], { cwd: initDir, encoding: "utf8", env });
  if (init.status !== 0) throw new Error(`pinned stock init failed (offline flags): ${init.stderr || init.stdout}`);
  const initSc = join(initDir, ".sandcastle");
  for (const f of ["Dockerfile", "main.mts", "prompt.md"]) {
    if (!existsSync(join(initSc, f))) throw new Error(`stock init output incomplete (missing ${f}) — the installer refuses this same shape`);
  }
  return initSc;
}

export function deriveOwner({ providerKeys, modelsSrc, model }) {
  const pk = spawnSync("bash", ["-c", [
    "set -euo pipefail",
    `source ${JSON.stringify(providerKeys)}`,
    `pk_parse ${JSON.stringify(modelsSrc)} || exit 3`,
    '[[ -z "$PK_REFUSAL_TEXT" ]] || { printf \'%s\\n\' "$PK_REFUSAL_TEXT" >&2; exit 4; }',
    `pk_model_ref ${JSON.stringify(modelsSrc)} ${JSON.stringify(model)} || { printf '%s\\n' "$PK_MODEL_ERR" >&2; exit 5; }`,
    'printf \'MODEL_REF=%s\\n\' "$PK_MODEL_REF"',
    'printf \'KEYS=%s\\n\' "$PK_REQUIRED_LIST"',
  ].join("\n")], { encoding: "utf8" });
  if (pk.status !== 0) throw new Error(`parse-owner derivation failed (pk_parse/pk_model_ref): ${pk.stderr}`);
  const modelRef = /^MODEL_REF=(.*)$/m.exec(pk.stdout)?.[1];
  const keys = /^KEYS=(.*)$/m.exec(pk.stdout)?.[1];
  if (!modelRef || keys === undefined) throw new Error(`parse-owner output unreadable: ${pk.stdout}`);
  return { modelRef, keys };
}

export function runAfkSlicePhase(options) {
  const { repo, initSc, initDir, slicePath, scriptDir, model, thinking, imageAfk, tracker, env } = options;
  const phase = spawnSync("bash", ["-c", [
    "set -euo pipefail",
    `cd ${JSON.stringify(repo)}`,
    'die() { printf \'%s\\n\' "ERROR: $*" >&2; exit 9; }',
    "info() { :; }",
    "warn() { :; }",
    "ensure_dockerignore() { :; }",
    'dockerignore_entries() { printf "%s\\n" "node_modules" ".git" ".sandcastle/.env"; }',
    `SCRIPT_DIR=${JSON.stringify(scriptDir)}`,
    `MODEL=${JSON.stringify(model)}`,
    `MODEL_REF=${JSON.stringify(options.modelRef)}`,
    `THINKING=${JSON.stringify(thinking)}`,
    `IMAGE_AFK=${JSON.stringify(imageAfk)}`,
    `PK_REQUIRED_LIST=${JSON.stringify(options.keys)}`,
    `TRACKER=${JSON.stringify(tracker)}`,
    "SKIP_BUILD=1",
    `source ${JSON.stringify(slicePath)}`,
    `phase_afk_slice ${JSON.stringify(initSc)} ${JSON.stringify(initDir)}`,
  ].join("\n")], { encoding: "utf8", env });
  if (phase.status !== 0) throw new Error(`phase_afk_slice failed over the real init output: ${phase.stderr}`);
}
