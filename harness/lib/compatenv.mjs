import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import assert from "node:assert/strict";

export const ROOT = resolve(import.meta.dirname, "..", "..");
export const INSTALLER = resolve(ROOT, "bin", "init-repo.sh");
export const RENDER = resolve(ROOT, "bin", "lib", "slice", "render.sh");
export const SENTENCES = resolve(ROOT, "bin", "lib", "sentences.sh");
export const SHIPMANIFEST = resolve(ROOT, "bin", "lib", "slice", "shipmanifest.sh");
export const PROVIDERKEYS = resolve(ROOT, "bin", "lib", "providerkeys.sh");
export const PIMIRROR = resolve(ROOT, "bin", "lib", "image", "pimirror.sh");
export const TPL_DIR = resolve(ROOT, "bin", "lib", "slice", "tpl");
export const FIXTURE = resolve(ROOT, "harness", "fixtures", "compatroundtrip");
export const SCAFFOLD = join(FIXTURE, "scaffold");
export const HOST_STATE = join(FIXTURE, "host-state");

export const PIN = "066e1e5c61a79365496a62b7a9b812f4c43aba6d";
export const ERA_MODEL_REF = "greenpt/glm-5.3-flash";
export const CANARY = "COMPAT_CANARY=keep-me";
export const SPAWN_TIMEOUT = 120000;
export const LAUNCHERS = ["bin/afk.sh", "bin/tui.sh"];

export const NPM_EXTENSIONS = [
  "@shuhaowu/pi-tps-report",
  "pi-agentsmd",
  "pi-context-tools",
  "pi-web-access",
];

export const TOOLS = [
  "awk", "basename", "bash", "cat", "chmod", "cmp", "comm", "cp", "cut", "date", "diff", "dirname", "du", "env",
  "expr", "false", "find", "git", "grep", "head", "id", "jq", "ln", "ls", "mkdir", "mktemp", "mv", "node",
  "paste", "printf", "readlink", "rm", "rmdir", "sed", "sh", "sha256sum", "shasum", "sleep", "sort", "stat",
  "tail", "tee", "test", "touch", "tr", "true", "uname", "uniq", "wc", "xargs",
];

export function sh(script, { cwd = ROOT, home = process.env.HOME, path = process.env.PATH } = {}) {
  const r = spawnSync("bash", ["-c", script], {
    encoding: "utf8",
    cwd,
    timeout: SPAWN_TIMEOUT,
    env: { PATH: path, HOME: home, TMPDIR: tmpdir() },
  });
  return { status: r.status, stdout: r.stdout ?? "", stderr: r.stderr ?? "" };
}

export function fixtureEnvBytes() {
  return readFileSync(join(HOST_STATE, "sandcastle.env"));
}

export function existAll(root, relPaths) {
  const uniq = [...new Set(relPaths)];
  const r = spawnSync("bash", ["-c", 'for p in "$@"; do [ -e "$p" ] && printf \'%s\\0\' "$p"; done\nexit 0', "exist-all", ...uniq], { cwd: root, encoding: "utf8" });
  assert.equal(r.status, 0, `existence probe over ${uniq.length} paths failed: ${r.stderr}`);
  return new Set(r.stdout.split("\0").filter(Boolean));
}

export function eraScaffoldFile(relative) {
  return readFileSync(join(SCAFFOLD, relative));
}
