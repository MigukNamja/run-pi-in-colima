import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { cpTree } from "./cptree.mjs";

export const ROOT = resolve(import.meta.dirname, "..", "..");
export const MODULE = resolve(ROOT, "bin", "lib", "slice", "interactiveslice.sh");
export const ISL_LIB = resolve(ROOT, "bin", "lib", "slice", "interactiveslicelib");
export const TPL_DIR = resolve(ROOT, "bin", "lib", "slice", "tpl");

export const MODEL_REF = "greenpt/glm-5.3-flash";
export const THINKING = "medium";
export const IMAGE = "sandcastle:fixture";
export const KEYS = "GREENPT_API_KEY TENSORX_API_KEY";

export function fixtureRepo({ advisor = "clean", loose = true } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "intslice-")), home = join(dir, "home");
  mkdirSync(join(dir, ".sandcastle"), { recursive: true });
  mkdirSync(join(home, ".pi", "agent", "extensions", "loose-one"), { recursive: true });
  writeFileSync(join(home, ".pi", "agent", "extensions", "loose-one", "ext.ts"), "// loose extension\n");
  writeFileSync(join(home, ".pi", "agent", "APPEND_SYSTEM.md"), "system suffix\n");
  writeFileSync(join(home, ".pi", "agent", "AGENTS.md"), "# agent instructions\n");
  if (advisor === "clean") {
    writeFileSync(join(home, ".pi", "agent", "advisor.json"), JSON.stringify({ models: [{ id: "glm-5.3-flash" }] }, null, 2) + "\n");
  } else if (advisor === "dirty") {
    writeFileSync(join(home, ".pi", "agent", "advisor.json"), JSON.stringify({ apiKey: "sk-0123456789abcdef" }, null, 2) + "\n");
  }
  if (!loose) rmSync(join(home, ".pi", "agent", "extensions", "loose-one"), { recursive: true, force: true });
  mkdirSync(join(dir, "stub"), { recursive: true });
  writeFileSync(join(dir, "stub", "docker"), "#!/bin/sh\nexit 1\n");
  writeFileSync(join(dir, "stub", "gh"), "#!/bin/sh\nexit 1\n");
  writeFileSync(join(dir, "stub", "pi"), "#!/bin/sh\necho 9.9.9\n");
  chmodSync(join(dir, "stub", "docker"), 0o755), chmodSync(join(dir, "stub", "gh"), 0o755), chmodSync(join(dir, "stub", "pi"), 0o755);
  return { dir, home };
}

export const FORK_SRC = resolve(ROOT, ".sandcastle", ".pi", "extensions", "herdr-agent-state.ts");
export const HERDR_SRC_NAMES = [
  "herdr/herdr-working.mjs",
  "herdr-broker/herdr-broker.mjs",
  "herdr-broker/herdr-broker-auth.mjs",
  "herdr-broker/herdr-broker-connection.mjs",
  "herdr-broker/herdr-broker-context.mjs",
  "herdr-broker/herdr-broker-inspect.mjs",
  "herdr-broker/herdr-broker-listen.mjs",
  "herdr-broker/herdr-broker-pause.mjs",
  "herdr-broker/herdr-broker-report.mjs",
  "herdr-broker/herdr-broker-request.mjs",
  "herdr-broker/herdr-broker-resume.mjs",
  "herdr-broker/herdr-broker-session-meta.mjs",
  "herdr-broker/herdr-broker-upstream.mjs",
  "herdr-broker/herdr-broker-watchdog.mjs",
  "herdr-broker/herdr-broker-wire.mjs",
  "herdr/herdr-ladder-channel.mjs",
  "herdr/herdr-ladder-tier.mjs",
  "herdr/herdr-ladder-wire.mjs",
  "herdr/herdr-ladder.mjs",
];
export const TUI_RUN_SRC = resolve(ROOT, "tui-run", "src");
export const TUI_SIBLING_NAMES = ["tui-setup.mts", "tui-attachgate.mts", "tui-herdr.mts", "tui-tailscale.mts", "tui-launch.mts"];
export const tuiSrcName = (name) => (existsSync(join(TUI_RUN_SRC, `${name}.tpl`)) ? `${name}.tpl` : name);

export function fixtureInstallerSkeleton({ dropSrc, dropTui } = {}) {
  const sdir = mkdtempSync(join(tmpdir(), "intslice-inst-")), bin = join(sdir, "bin");
  mkdirSync(join(bin, "lib"), { recursive: true });
  cpTree(join(TPL_DIR), join(bin, "lib", "slice", "tpl"), { recursive: true });
  for (const name of HERDR_SRC_NAMES) cpTree(join(ROOT, "herdr", "src", name), join(sdir, "herdr", "src", name));
  if (dropSrc) rmSync(join(sdir, "herdr", "src", dropSrc));
  for (const name of ["tui.mts.tpl", ...TUI_SIBLING_NAMES]) cpTree(join(TUI_RUN_SRC, tuiSrcName(name)), join(sdir, "tui-run", "src", name));
  if (dropTui) rmSync(join(sdir, "tui-run", "src", dropTui));
  mkdirSync(join(sdir, ".sandcastle", ".pi", "extensions"), { recursive: true });
  cpTree(FORK_SRC, join(sdir, ".sandcastle", ".pi", "extensions", "herdr-agent-state.ts"));
  return sdir;
}

export function runPhase(repo, home) {
  const buckets = join(repo, "buckets.txt"), script = [
    "set -euo pipefail",
    `cd ${JSON.stringify(repo)}`,
    'die() { printf \'%s\\n\' "ERROR: $*" >&2; exit 9; }',
    'info() { :; }',
    'WARNINGS=""',
    'warn() { WARNINGS="$WARNINGS|$*"; }',
    'mkdir -p .sandcastle',
    `SCRIPT_DIR=${JSON.stringify(resolve(ROOT, "bin"))}`,
    `HOME=${JSON.stringify(home)}`,
    `MODEL_REF=${JSON.stringify(MODEL_REF)}`,
    `THINKING=${JSON.stringify(THINKING)}`,
    `IMAGE=${JSON.stringify(IMAGE)}`,
    `PK_REQUIRED_LIST=${JSON.stringify(KEYS)}`,
    'NPM_EXTENSIONS=("pi-advisor-flow")',
    'LOOSE_EXTENSIONS=("loose-one")',
    'PI_CONFIG_FILES=("APPEND_SYSTEM.md" "AGENTS.md")',
    `source ${JSON.stringify(MODULE)}`,
    'phase_interactive_scaffold',
    '{ printf "warnings=%s\\n" "$WARNINGS"; } > ' + JSON.stringify(buckets),
  ].join("\n");
  return { r: spawnSync("bash", ["-c", script], { encoding: "utf8", env: { ...process.env, PATH: `${join(repo, "stub")}:${process.env.PATH}` } }), buckets };
}

export const readBucket = (txt, key) => {
  const line = txt.split("\n").find((l) => l.startsWith(key + "="));
  return line ? line.slice(key.length + 1) : "";
};
export const PAIR_SRC = resolve(ROOT, ".sandcastle", ".pi", "extensions");
