import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export function buildFixture(dir) {
  assert(dir?.length > 0, `buildFixture built the regeneration fixture under ${JSON.stringify(dir)}, and join() with an empty value builds it relative to the harness working directory — a second run reuses the first run's fixture and the parity comparison reads stale output`);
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
  for (const name of ["docker", "gh"]) writeFileSync(join(stub, name), "#!/bin/sh\nexit 1\n", { mode: 0o755 });
  writeFileSync(join(stub, "pi"), "#!/bin/sh\necho 9.9.9\n", { mode: 0o755 });
  assert(existsSync(join(repo, ".sandcastle")), `buildFixture built ${JSON.stringify(join(repo, ".sandcastle"))} and it is not there, and the phase under test writes its rendered entry into that directory — a missing one fails the phase on the write rather than on the output the fixture exists to compare`);
  return { repo, initDir, stub, env: { ...process.env, PATH: `${stub}:${process.env.PATH}` } };
}

export function stockInit({ initDir, scCli, template, tracker, model, env }) {
  assert(initDir?.length > 0, `stockInit ran the pinned installer in ${JSON.stringify(initDir)}, and an empty value runs it in the harness directory — the installed tree then lands beside the tree under test`);
  assert(scCli?.length > 0, `stockInit ran ${JSON.stringify(process.execPath)} with the installer at ${JSON.stringify(scCli)}, and an empty path runs node with no script — it exits 0 having installed nothing and the run compares an empty install`);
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
  assert(modelsSrc?.length > 0, `deriveOwner parsed ${JSON.stringify(modelsSrc)} for the model reference the fixture renders with, and pk_parse takes that file as its input — an empty path sources nothing and the derivation reports a model it never read`);
  assert(model?.length > 0, `deriveOwner asked ${JSON.stringify(providerKeys)} for the model reference of ${JSON.stringify(model)}, and pk_model_ref resolves that name against the file — an empty name resolves to the first model listed rather than the one the fixture renders`);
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
  assert(repo?.length > 0, `runAfkSlicePhase ran the real phase inside ${JSON.stringify(repo)}, and an empty value runs it inside the harness working directory — the phase rewrites the tree under test instead of the fixture`);
  assert(slicePath?.length > 0, `runAfkSlicePhase sourced ${JSON.stringify(slicePath)} and called the phase it defines, and an empty path sources nothing — the call then fails on an unbound function rather than reporting the phase's behaviour`);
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
