/**
 * Seam: bin/lib/test/gitleakspin-launchers.mjs — the launcher sandbox: the provisioned bin/lib
 * tree (installLauncherModules), the pi/docker/npx/gh/curl stubs, the .sandcastle assets
 * (writeSandboxAssets), the secrets store and pi-state seeds, launcherSandbox() as the
 * assembled git repo, and launchLauncher() driving bin/tui.sh or bin/afk.sh in it.
 */

import { execSync, spawnSync } from "node:child_process";
import assert from "node:assert/strict";
import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { copyProxyFamily } from "../../../harness/lib/proxymodules.mjs";
import { BASH, ROOT } from "./gitleakspin-helpers.mjs";
import { CURL_STUB, GH_STUB, sha256, TUI_MTS, MAIN_MTS, stamp, DF, DF_AFK, EPI, MODELS } from "./gitleakspin-stubs.mjs";
import { writeStampValues } from "../../../harness/lib/stampvalues.mjs";
import { seedTsx } from "../../../harness/lib/tsxstub.mjs";
import { cpTree } from "../../../harness/lib/cptree.mjs";

const AFK_SH = resolve(ROOT, "bin", "afk.sh");
const TUI_SH = resolve(ROOT, "bin", "tui.sh");

/**
 * Launcher-level harness: the same sandbox launcherexit uses (stubbed
 * docker/npx/pi, seeded .sandcastle fixtures, pi-state, secret store) plus
 * this suite's gh/curl stubs on PATH and an npx stub that can dump the child
 * environment and the bytes pushed to the child's stdin.
 */
const LAUNCHER_MODULES = ["boundedrun", "envcheck", "gitleakspin", "herdrrelease", "repowisepin", "image/imagebuild", "image/pimirror", "nodedeps", "tsname", "launcherlib", "afksync", "afkreport", "afklogrotate", "afkrunlog", "advisorstage", "secretgate", "seamcontract", "verdicts"];

function installLauncherModules(dir) {
  mkdirSync(join(dir, "bin", "lib", "image"), { recursive: true });
  mkdirSync(join(dir, "bin", "lib"), { recursive: true });
  LAUNCHER_MODULES.forEach((m) => {
    copyFileSync(resolve(ROOT, "bin", "lib", `${m}.sh`), join(dir, "bin", "lib", `${m}.sh`));
  });
  for (const lib of ["envchecklib", "image/pimirrorlib", "afkreportlib", "image/imagebuildlib"]) cpTree(resolve(ROOT, "bin", "lib", lib), join(dir, "bin", "lib", lib), { recursive: true });
  writeStampValues(join(dir, "bin", "lib", "image", "pimirrorlib"));
  copyFileSync(resolve(ROOT, "bin", "lib", "afklog.awk"), join(dir, "bin", "lib", "afklog.awk"));
  copyFileSync(resolve(ROOT, "bin", "lib", "afkmark.mjs"), join(dir, "bin", "lib", "afkmark.mjs"));
  copyFileSync(TUI_SH, join(dir, "bin", "tui.sh"));
  copyFileSync(AFK_SH, join(dir, "bin", "afk.sh"));
  chmodSync(join(dir, "bin", "tui.sh"), 0o755);
  chmodSync(join(dir, "bin", "afk.sh"), 0o755);
}

function writeLauncherStubs(dir) {
  mkdirSync(join(dir, "stub"));
  writeFileSync(join(dir, "stub", "pi"), '#!/usr/bin/env bash\nprintf "%s\\n" "9.9.9"\n', { mode: 0o755 });
  writeFileSync(
    join(dir, "stub", "docker"),
    '#!/usr/bin/env bash\nprintf "%s\\n" "$*" >> "$DOCKER_LOG"\n[[ "$1" == "run" ]] && exit 1\nexit 0\n',
    { mode: 0o755 },
  );
  writeFileSync(
    join(dir, "stub", "npx"),
    '#!/usr/bin/env bash\nprintf "%s\\n" "$*" >> "$NPX_LOG"\n[[ -n "${NPX_ENV_DUMP:-}" ]] && env > "$NPX_ENV_DUMP"\n[[ -n "${NPX_STDIN_DUMP:-}" ]] && cat > "$NPX_STDIN_DUMP"\n[[ -n "${NPX_EXIT:-}" ]] && exit "$NPX_EXIT"\nexit 0\n',
    { mode: 0o755 },
  );
  writeFileSync(join(dir, "stub", "gh"), GH_STUB, { mode: 0o755 });
  writeFileSync(join(dir, "stub", "curl"), CURL_STUB, { mode: 0o755 });
  writeFileSync(join(dir, "stub", "tailscale"), '#!/usr/bin/env bash\nprintf \'%s\\n\' \'{"BackendState": "Running"}\'\n', { mode: 0o755 });
}

function writeSandboxAssets(dir) {
  mkdirSync(join(dir, ".sandcastle"), { recursive: true });
  writeFileSync(join(dir, ".sandcastle", "tui.mts"), TUI_MTS);
  writeFileSync(join(dir, ".sandcastle", "main.mts"), MAIN_MTS);
  writeFileSync(join(dir, ".sandcastle", "Dockerfile"), DF);
  writeFileSync(join(dir, ".sandcastle", "Dockerfile.afk"), DF_AFK);
  writeFileSync(join(dir, ".sandcastle", "entrypoint.sh"), EPI);
  chmodSync(join(dir, ".sandcastle", "entrypoint.sh"), 0o755);
  for (const mod of ["afklock.mjs", "afksync.mjs"]) copyFileSync(resolve(ROOT, ".sandcastle", mod), join(dir, ".sandcastle", mod));
  copyProxyFamily(join(dir, ".sandcastle"));
  writeFileSync(join(dir, ".sandcastle", "models.json"), MODELS);
  writeFileSync(join(dir, ".sandcastle", "prompt.md"), "gh issue list\n");
  writeFileSync(join(dir, ".sandcastle", ".image-build-hash"), sha256(DF + EPI) + "\n");
  writeFileSync(join(dir, ".sandcastle", ".image-build-hash-afk"), sha256(DF_AFK + EPI) + "\n");
}

function writeSecretsStore(home) {
  const store = join(home, ".sandcastle-secrets");
  mkdirSync(store, { recursive: true });
  writeFileSync(join(store, "providers.json"), JSON.stringify({
    version: 1,
    providers: {
      greenpt: { upstream: "https://example.invalid/v1", port: 18434, apiKeyEnv: "GREENPT_API_KEY" },
      kapitsa: { upstream: "https://example.invalid/v1", port: 18435, apiKeyEnv: "KAPITSA_API_KEY" },
      tensorx: { upstream: "https://example.invalid/v1", port: 18436, apiKeyEnv: "TENSORX_API_KEY" },
    },
  }));
  writeFileSync(join(store, "provider-keys.env"), "GREENPT_API_KEY=sk_valid_key\nKAPITSA_API_KEY=sk_valid_kapitsa_key\nTENSORX_API_KEY=sk_valid_tensorx_key\n", { mode: 0o600 });
  writeFileSync(join(store, "forwards.env"), "GH_TOKEN=ghp_valid_token\n", { mode: 0o600 });
}

function seedPiState(dir, home) {
  mkdirSync(join(home, ".pi", "agent", "npm", "node_modules", "pi-web-access"), { recursive: true });
  writeFileSync(join(home, ".pi", "agent", "npm", "node_modules", "pi-web-access", "package.json"), JSON.stringify({ name: "pi-web-access", version: "9.9.9" }) + "\n");
  const seed = spawnSync(
    "bash",
    [
      "-c",
      'source "$LIB" && ' +
        'pi_state_write .sandcastle/.pi-state "$(pi_state_manifest .sandcastle/Dockerfile)" && ' +
        'pi_state_write .sandcastle/.pi-state-afk "$(pi_state_manifest .sandcastle/Dockerfile.afk)"',
      "fixture-pi-state",
    ],
    { cwd: dir, env: { ...process.env, LIB: resolve(ROOT, "bin", "lib", "image", "imagebuild.sh"), PATH: `${join(dir, "stub")}:${process.env.PATH}`, HOME: home } },
  );
  assert.equal(seed.status, 0, `pi-state seeding failed: ${seed.stderr}`);
}

function launcherSandbox() {
  const dir = mkdtempSync(join(tmpdir(), "gitleakspin-launch-"));
  execSync("git init -q -b main && git -c user.email=t@t -c user.name=t commit --allow-empty -q -m init", { cwd: dir, stdio: "ignore" });
  installLauncherModules(dir);
  writeLauncherStubs(dir);
  seedTsx(dir);
  writeSandboxAssets(dir);
  const home = join(dir, "home");
  mkdirSync(home, { recursive: true });
  writeSecretsStore(home);
  seedPiState(dir, home);
  return dir;
}

function launchLauncher(dir, script, { args = [], env = {}, input } = {}) {
  return spawnSync(BASH, [join(dir, "bin", script), ...args], {
    encoding: "utf8",
    cwd: dir,
    input,
    env: {
      ...process.env,
      HOME: join(dir, "home"),
      PATH: `${join(dir, "stub")}:${process.env.PATH}`,
      DOCKER_LOG: join(dir, "docker.log"),
      NPX_LOG: join(dir, "npx.log"),
      GH_LOG: join(dir, "gh.log"),
      GL_LOG: join(dir, "gl.log"),
      HERDR_PANE_ID: "",
      HERDR_ENV: "",
      ...env,
    },
  });
}

export {
  AFK_SH, TUI_SH, LAUNCHER_MODULES, installLauncherModules, writeLauncherStubs, writeSandboxAssets,
  writeSecretsStore, seedPiState, launcherSandbox, launchLauncher,
};