import { spawnSync, execSync } from "node:child_process";
import assert from "node:assert/strict";
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { cpTree } from "../../../../harness/lib/cptree.mjs";

export const repoPath = (parts) => resolve(import.meta.dirname, "..", "..", "..", "..", ...parts);
export const LIB = repoPath(["bin", "lib", "afksync.sh"]);
export const AWKLOG = repoPath(["bin", "lib", "afklog.awk"]);
export const REPORT = repoPath(["bin", "lib", "afkreport.sh"]);
export const AFKLOGROTATE = repoPath(["bin", "lib", "afklogrotate.sh"]);
export const RUNLOG = repoPath(["bin", "lib", "afkrunlog.sh"]);
export const TPL = repoPath(["bin", "lib", "slice", "tpl", "afk.sh.tpl"]);
export const MANIFEST = repoPath(["bin", "lib", "slice", "shipmanifest.sh"]);
export const AFK_SHIPGATE = repoPath(["bin", "lib", "slice", "afkslicelib", "shipgate.sh"]);
export const COMMITTED_LAUNCHER = repoPath(["bin", "afk.sh"]);

export const INCIDENT_WALL = [
  "Worktree removed (no uncommitted changes)",
  "node:internal/modules/run_main:107",
  "    triggerUncaughtException(",
  "    ^",
  "",
  "SyncError: Merge of 'sandcastle/20261021-120510-f63f43' onto 'main' failed. The temporary branch 'sandcastle/20261021-120510-f63f43' has been preserved. To retry: git merge sandcastle/20261021-120510-f63f43, then clean up: git branch -D sandcastle/20261021-120510-f63f43",
  "    at catch (/Users/davidharris/run-pi-in-colima/node_modules/@ai-hero/sandcastle/dist/chunk-VOG34SRF.js:26060:25)",
  "  name: '(FiberFailure) SyncError',",
  "  Symbol(effect/Runtime/FiberFailure): Symbol(effect/Runtime/FiberFailure),",
  "    _tag: 'Fail',",
  "    error: SyncError: Merge of 'sandcastle/20261021-120510-f63f43' onto 'main' failed. The temporary branch 'sandcastle/20261021-120510-f63f43' has been preserved. To retry: git merge sandcastle/20261021-120510-f63f43, then clean up: git branch -D sandcastle/20261021-120510-f63f43",
  "        at catch (/Users/davidharris/run-pi-in-colima/node_modules/@ai-hero/sandcastle/dist/chunk-VOG34SRF.js:26060:25)",
  "      _tag: 'SyncError'",
  "}",
  "",
  "Node.js v26.7.0",
  "",
].join("\n");

export function runAfksyncScript(script) {
  const full = ["set -euo pipefail", `source ${JSON.stringify(LIB)}`, script].join("\n");
  return spawnSync("bash", ["-c", full], { encoding: "utf8" });
}

export function withCapture(body) {
  const dir = mkdtempSync(join(tmpdir(), "afksync-test-"));
  const f = join(dir, "stderr.cap");
  writeFileSync(f, body);
  return { f, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}

export function launcherTail() {
  const src = readFileSync(COMMITTED_LAUNCHER, "utf8");
  const at = src.indexOf("source bin/lib/afksync.sh");
  assert.ok(at > 0, "committed launcher must carry the recovery tail");
  return src.slice(at);
}

const GH_STUB = [
  "#!/usr/bin/env bash",
  "creds=unset",
  '[[ -n "${GH_TOKEN:-}${GITHUB_TOKEN:-}${GH_ENTERPRISE_TOKEN:-}${GITHUB_ENTERPRISE_TOKEN:-}" ]] && creds=SET',
  'printf \'%s\\tconfig=%s\\tcreds=%s\\n\' "$*" "${GH_CONFIG_DIR:-unset}" "$creds" >> "${AFKSYNC_GH_LOG:-/dev/null}"',
  "exit 1",
  "",
].join("\n");

const TRACKER_CREDENTIALS = ["GH_TOKEN", "GITHUB_TOKEN", "GH_ENTERPRISE_TOKEN", "GITHUB_ENTERPRISE_TOKEN"];

function seedHarnessDir(dir, midMerge) {
  mkdirSync(join(dir, "bin", "lib"), { recursive: true });
  mkdirSync(join(dir, "stub"), { recursive: true });
  mkdirSync(join(dir, "tmp"), { recursive: true });
  copyFileSync(LIB, join(dir, "bin", "lib", "afksync.sh"));
  copyFileSync(AWKLOG, join(dir, "bin", "lib", "afklog.awk"));
  copyFileSync(REPORT, join(dir, "bin", "lib", "afkreport.sh"));
  cpTree(repoPath(["bin", "lib", "afkreportlib"]), join(dir, "bin", "lib", "afkreportlib"), { recursive: true });
  copyFileSync(repoPath(["bin", "lib", "boundedrun.sh"]), join(dir, "bin", "lib", "boundedrun.sh"));
  copyFileSync(AFKLOGROTATE, join(dir, "bin", "lib", "afklogrotate.sh"));
  copyFileSync(RUNLOG, join(dir, "bin", "lib", "afkrunlog.sh"));
  execSync("git init -q -b main && git -c user.email=t@t -c user.name=t commit --allow-empty -q -m init", { cwd: dir, stdio: "ignore" });
  if (midMerge) {
    execSync("git rev-parse HEAD > \"$(git rev-parse --git-path MERGE_HEAD)\"", { cwd: dir, stdio: "ignore" });
  }
}

export function failureHarness({ wall, code, fd = 2, midMerge = false }) {
  const dir = mkdtempSync(join(tmpdir(), "afksync-e2e-"));
  seedHarnessDir(dir, midMerge);
  const stub = [
    "#!/usr/bin/env bash",
    wall ? `printf '%s\\n' "$AFKSYNC_STUB_WALL" >&${fd}` : ":",
    `exit "$AFKSYNC_STUB_CODE"`,
    "",
  ].join("\n");
  writeFileSync(join(dir, "stub", "npx"), stub);
  chmodSync(join(dir, "stub", "npx"), 0o755);
  writeFileSync(join(dir, "stub", "gh"), GH_STUB);
  chmodSync(join(dir, "stub", "gh"), 0o755);
  spawnSync("bash", ["-c", "mkdir -p node_modules/.bin && printf '#!/bin/sh\\n' > node_modules/.bin/tsx && chmod +x node_modules/.bin/tsx"], { cwd: dir });
  const script = [
    "set -euo pipefail",
    'G=""; Y=""; R=""; O=""',
    'info() { printf \'%s\\n\' "$*"; }',
    'warn() { printf \'%s\\n\' "$*" >&2; }',
    'die()  { printf \'%s\\n\' "$*" >&2; exit 1; }',
    "ARGS=()",
    'IMG="sandcastle:fixture-afk"',
    launcherTail(),
  ].join("\n");
  const env = {
    ...process.env,
    AFKSYNC_STUB_WALL: INCIDENT_WALL,
    AFKSYNC_STUB_CODE: String(code),
    AFKSYNC_GH_LOG: join(dir, "gh.calls"),
    GH_CONFIG_DIR: join(dir, "ghconfig"),
    PATH: `${join(dir, "stub")}:${process.env.PATH}`,
    TMPDIR: join(dir, "tmp"),
  };
  for (const name of TRACKER_CREDENTIALS) delete env[name];
  return {
    dir,
    run: () =>
      spawnSync("bash", ["-c", script], {
        encoding: "utf8",
        cwd: dir,
        env,
      }),
    cleanup: () => rmSync(dir, { recursive: true, force: true }),
  };
}

export function keptCaptures(dir) {
  const tmp = join(dir, "tmp");
  if (!existsSync(tmp)) return [];
  return readdirSync(tmp).filter((n) => n.startsWith("afkrunlog."));
}

export function preflightRun(repoDir) {
  return runAfksyncScript(
    [
      'die() { printf "REFUSAL: %s\\n" "$*" >&2; exit 9; }',
      `cd ${JSON.stringify(repoDir)}`,
      "afksync_preflight",
    ].join("\n")
  );
}

const writeMergeHead = (dir, g) => writeFileSync(join(dir, ".git", "MERGE_HEAD"), g(["rev-parse", "HEAD"]).stdout);

const REPO_SETUPS = {
  dirty: (dir) => writeFileSync(join(dir, "tracked.txt"), "one\ntwo\n"),
  "mid-merge": writeMergeHead,
  "auto-merge-live": writeMergeHead,
  "cherry-pick": (dir, g) => writeFileSync(join(dir, ".git", "CHERRY_PICK_HEAD"), g(["rev-parse", "HEAD"]).stdout),
  rebase: (dir) => mkdirSync(join(dir, ".git", "rebase-merge"), { recursive: true }),
  "squash-conflict": (dir, g) => {
    g(["checkout", "-q", "-b", "side"]);
    writeFileSync(join(dir, "tracked.txt"), "side\n");
    g(["add", "tracked.txt"]);
    g(["commit", "-q", "-m", "side"]);
    g(["checkout", "-q", "main"]);
    writeFileSync(join(dir, "tracked.txt"), "main\n");
    g(["add", "tracked.txt"]);
    g(["commit", "-q", "-m", "main"]);
    g(["merge", "--squash", "side"]);
  },
  lock: (dir, g) => writeFileSync(join(dir, g(["rev-parse", "--git-path", "index.lock"]).stdout.trim()), ""),
  detached: (dir, g) => g(["checkout", "-q", "--detach"]),
  untracked: (dir) => writeFileSync(join(dir, "scratch.txt"), "untracked\n"),
};

const AUTO_MERGE_STATES = new Set(["auto-merge", "auto-merge-live", "squash-conflict", "cherry-pick", "rebase"]);

export function withAfksyncRepo(state) {
  const dir = mkdtempSync(join(tmpdir(), "afksync-pf-"));
  const g = (args) => spawnSync("git", ["-C", dir, ...args], { encoding: "utf8" });
  const rev = (ref) => {
    const r = g(["rev-parse", "--verify", "--quiet", ref]);
    return r.status === 0 ? r.stdout.trim() : null;
  };
  g(["init", "-q", "-b", "main"]);
  g(["config", "user.email", "pf@test"]);
  g(["config", "user.name", "pf"]);
  writeFileSync(join(dir, "tracked.txt"), "one\n");
  g(["add", "tracked.txt"]);
  g(["commit", "-q", "-m", "seed"]);
  REPO_SETUPS[state]?.(dir, g);
  if (AUTO_MERGE_STATES.has(state)) g(["update-ref", "AUTO_MERGE", "HEAD^{tree}"]);
  return { dir, rev, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}

export function cliPreflight(repoDir) {
  return spawnSync("bash", [LIB, "--preflight"], { cwd: repoDir, encoding: "utf8" });
}

