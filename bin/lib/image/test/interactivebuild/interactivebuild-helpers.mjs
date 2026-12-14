import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createHash } from "node:crypto";

const ROOT = resolve(import.meta.dirname, "..", "..", "..", "..", "..");
export const MODULE = resolve(ROOT, "bin", "lib", "image", "interactivebuild.sh");
export const INSTALLER = resolve(ROOT, "bin", "init-repo.sh");

export const IMAGE = "sandcastle:c4fixture";

const DF_LOOP = 'RUN cd /home/agent && for p in pkg-a pkg-b ; do pi install "npm:$p" --no-approve || exit 1; done';
const DF_BYTES = Buffer.from(`FROM node:22-bookworm\n${DF_LOOP}\nCMD ["sleep", "infinity"]\n`);
const EP_BYTES = Buffer.from("#!/bin/sh\nexec sleep infinity\n");

export const EXPECTED_HASH = createHash("sha256").update(DF_BYTES).update(EP_BYTES).digest("hex");
export const EXPECTED_MANIFEST = "pi-core 1.2.3\npkg pkg-a 9.9.9\npkg pkg-b absent";

export function interactivebuildFixture() {
  const dir = mkdtempSync(join(tmpdir(), "ibuild-"));
  mkdirSync(join(dir, ".sandcastle"), { recursive: true });
  writeFileSync(join(dir, ".sandcastle", "Dockerfile"), DF_BYTES);
  writeFileSync(join(dir, ".sandcastle", "entrypoint.sh"), EP_BYTES);
  writeFileSync(join(dir, ".sandcastle", "tui.mts"), "export const config = { model: 'x' };\n");
  mkdirSync(join(dir, "stub"), { recursive: true });
  mkdirSync(join(dir, ".tmp"), { recursive: true });
  writeFileSync(
    join(dir, "stub", "docker"),
    [
      "#!/usr/bin/env bash",
      'line="docker $*"; printf \'%s\\n\' "${line//$\'\\n\'/ }" >> "$DOCKER_LOG"',
      'if [ "$1" = "image" ] && [ "$2" = "inspect" ]; then exit 0; fi',
      'if [ "$1" = "inspect" ] && [ "$2" = "--format={{.State.ExitCode}}" ]; then printf "0\\n"; exit 0; fi',
      'if [ "$1" = "run" ] && [ -n "${DOCKER_RUN_FAIL:-}" ]; then',
      '  for a in "$@"; do case "$a" in *"$DOCKER_RUN_FAIL"*) exit 1 ;; esac; done',
      "fi",
      "exit 0",
    ].join("\n"),
  );
  writeFileSync(join(dir, "stub", "npx"), '#!/usr/bin/env bash\nprintf \'%s\\n\' "npx $*" >> "$NPX_LOG"\nexit 0\n');
  writeFileSync(
    join(dir, "stub", "pi"),
    '#!/usr/bin/env bash\nif [ -n "${PI_FAIL:-}" ]; then exit 1; fi\nprintf \'%s\\n\' "${PI_VERSION:-1.2.3}"\n',
  );
  for (const b of ["docker", "npx", "pi"]) chmodSync(join(dir, "stub", b), 0o755);
  return dir;
}

export function piAgentHome() {
  const dir = mkdtempSync(join(tmpdir(), "ibuild-home-"));
  mkdirSync(join(dir, ".pi", "agent", "npm", "node_modules", "pkg-a"), { recursive: true });
  writeFileSync(join(dir, ".pi", "agent", "APPEND_SYSTEM.md"), "system notes\n");
  writeFileSync(join(dir, ".pi", "agent", "AGENTS.md"), "agent rules\n");
  writeFileSync(join(dir, ".pi", "agent", "npm", "node_modules", "pkg-a", "package.json"), '{"name":"pkg-a","version":"9.9.9"}\n');
  return dir;
}

export function interactivebuildPhase(repoDir, { env = {}, globals = {} } = {}) {
  const home = piAgentHome();
  try {
    const script = [
      "set -euo pipefail",
      `cd ${JSON.stringify(repoDir)}`,
      'die() { printf \'%s\\n\' "ERROR: $*" >&2; exit 9; }',
      'info() { printf \'==> %s\\n\' "$*"; }',
      'warn() { printf \'WARN: %s\\n\' "$*" >&2; }',
      "DF=.sandcastle/Dockerfile",
      `IMAGE=${JSON.stringify(IMAGE)}`,
      "ENV_FILE=.env",
      `SKIP_BUILD=${globals.skipBuild ?? 0}`,
      "NPM_EXTENSIONS=(pkg-a pkg-b)",
      "LOOSE_EXTENSIONS=(ext.js)",
      "PI_CONFIG_FILES=(APPEND_SYSTEM.md AGENTS.md)",
      `source ${JSON.stringify(MODULE)}`,
      "phase_interactive_build",
    ].join("\n");
    return spawnSync("bash", ["-c", script], {
      encoding: "utf8",
      cwd: repoDir,
      env: {
        ...process.env,
        HOME: home,
        TMPDIR: join(repoDir, ".tmp"),
        PATH: `${join(repoDir, "stub")}:${process.env.PATH}`,
        DOCKER_LOG: join(repoDir, "docker.log"),
        NPX_LOG: join(repoDir, "npx.log"),
        ...env,
      },
    });
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
}

export const dockerCalls = (repoDir) =>
  existsSync(join(repoDir, "docker.log")) ? readFileSync(join(repoDir, "docker.log"), "utf8").trim().split("\n").filter(Boolean) : [];
export const npxCalls = (repoDir) =>
  existsSync(join(repoDir, "npx.log")) ? readFileSync(join(repoDir, "npx.log"), "utf8").trim().split("\n").filter(Boolean) : [];
export const readIf = (p) => (existsSync(p) ? readFileSync(p, "utf8") : null);
export const seedHash = (repoDir, content) => writeFileSync(join(repoDir, ".sandcastle", ".image-build-hash"), content);
export const seedState = (repoDir, content) => writeFileSync(join(repoDir, ".sandcastle", ".pi-state"), content);
