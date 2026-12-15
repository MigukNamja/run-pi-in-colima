import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import assert from "node:assert/strict";

export const ROOT = resolve(import.meta.dirname, "..", "..");
export const INSTALLER = resolve(ROOT, "bin", "init-repo.sh");
export const RENDER = resolve(ROOT, "bin", "lib", "slice", "render.sh");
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
  assert(script?.length > 0, `sh ran ${JSON.stringify(script)} through bash -c, and an empty script exits 0 having done nothing — a caller asserting a refusal would read the success of a command that never ran`);
  assert(cwd?.length > 0, `sh ran its script out of ${JSON.stringify(cwd)}, and spawnSync falls back to the harness directory for an empty one — the script then reads and writes the tree under test instead of the fixture`);
  const r = spawnSync("bash", ["-c", script], {
    encoding: "utf8",
    cwd,
    timeout: SPAWN_TIMEOUT,
    env: { PATH: path, HOME: home, TMPDIR: tmpdir() },
  });
  return { status: r.status, stdout: r.stdout ?? "", stderr: r.stderr ?? "" };
}

export function fixtureEnvBytes() {
  assert(existsSync(join(HOST_STATE, "sandcastle.env")), `fixtureEnvBytes read the pinned-era host state at ${JSON.stringify(join(HOST_STATE, "sandcastle.env"))}, and it is not there — the round-trip comparison would run against a fixture whose environment was never captured`);
  const bytes = readFileSync(join(HOST_STATE, "sandcastle.env"));
  assert(bytes.length > 0, `fixtureEnvBytes read ${JSON.stringify(bytes.length)} bytes of the pinned-era host environment, and the round-trip compares what the installer wrote against these bytes — an empty capture matches any output and the comparison passes without testing anything`);
  return bytes;
}

export function existUnder(root, relPaths) {
  assert(root?.length > 0, `existUnder probed for ${JSON.stringify(relPaths?.length)} paths under ${JSON.stringify(root)}, and an empty root probes relative to the harness directory — the set it returns names files of the tree under test rather than of the fixture`);
  assert(relPaths.length > 0, `existUnder probed for no paths at all, and the answer is the set of paths that exist — an empty request answers an empty set that a caller reads as "none of the fixture's files survived" rather than as a probe that was never asked`);
  const uniq = [...new Set(relPaths)];
  const r = spawnSync("bash", ["-c", 'for p in "$@"; do [ -e "$p" ] && printf \'%s\\0\' "$p"; done\nexit 0', "exist-all", ...uniq], { cwd: root, encoding: "utf8" });
  assert.equal(r.status, 0, `existence probe over ${uniq.length} paths failed: ${r.stderr}`);
  return new Set(r.stdout.split("\0").filter(Boolean));
}

export function eraScaffoldFile(relative) {
  assert(relative?.length > 0, `eraScaffoldFile read ${JSON.stringify(relative)} out of the pinned-era scaffold, and join() with an empty name returns the scaffold directory itself — readFileSync then throws EISDIR and the suite reports a read failure rather than the file's bytes`);
  assert(existsSync(join(SCAFFOLD, relative)), `eraScaffoldFile read ${JSON.stringify(join(SCAFFOLD, relative))} from the pinned-era scaffold, and it is not there — the round-trip compares the installer's output against a scaffold file that does not exist in this era`);
  return readFileSync(join(SCAFFOLD, relative));
}
