import assert from "node:assert/strict";
import { spawn, spawnSync, execSync } from "node:child_process";
import { chmodSync, closeSync, copyFileSync, mkdirSync, mkdtempSync, openSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { seedTsx } from "./tsxstub.mjs";
import { AFK_SH, AFKSYNC, AFKREPORT, AWKLOG, AFKMARK, AFKLOGROTATE, ROOT, STUB_NPX, groupLaunch } from "./afklivestub.mjs";
import { cpTree } from "./cptree.mjs";
import { spawnBackstopMs } from "./spawnbackstop.mjs";

function rmFixtureSync(p) {
  try {
    rmSync(p, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  } catch {
    return;
  }
}

function launcherTail() {
  const src = readFileSync(AFK_SH, "utf8");
  const at = src.indexOf("source bin/lib/afksync.sh");
  assert.ok(at > 0, "committed launcher must carry the recovery tail (the #186 watcher lives inside it)");
  return src.slice(at);
}

const LIVE_ENV_KEYS = {
  pairDelay: "AFKLIVE_PAIR_DELAY",
  noPair: "AFKLIVE_NO_PAIR",
  wall: "AFKLIVE_WALL",
  ghMode: "AFKLIVE_GH_MODE",
  ghTimeout: "AFKLOG_TITLEMAP_TIMEOUT",
  late: "AFKLIVE_LATE",
  fused: "AFKLIVE_FUSED",
  fusedDelay: "AFKLIVE_FUSED_DELAY",
};

function liveEnv(dir, o) {
  const set = Object.entries(LIVE_ENV_KEYS)
    .filter(([k]) => o[k] && (k !== "fusedDelay" || o.fused))
    .map(([k]) => [LIVE_ENV_KEYS[k], o[k] === true ? "1" : o[k]]);
  return {
    ...process.env,
    ...Object.fromEntries(set),
    AFKLIVE_EXIT: String(o.exit),
    AFKRUNLOG_POLL: "0.05",
    PATH: `${join(dir, "stub")}:${process.env.PATH}`,
    TMPDIR: join(dir, "tmp"),
  };
}

const HARNESS_DEFAULTS = { pairDelay: "", exit: "0", noPair: false, wall: "", ghMode: "", ghTimeout: "", late: false, fused: false, fusedDelay: "" };

function runGuarded(dir, h) {
  const outPath = join(dir, "spawn-stdout.txt");
  const errPath = join(dir, "spawn-stderr.txt");
  const outFd = openSync(outPath, "w");
  const errFd = openSync(errPath, "w");
  let r;
  try {
    r = spawnSync("bash", ["-c", h.guardedScript()], {
      encoding: "utf8",
      cwd: dir,
      env: h.env(),
      timeout: spawnBackstopMs(),
      stdio: ["ignore", outFd, errFd],
    });
  } finally {
    closeSync(outFd);
    closeSync(errFd);
  }
  r.stdout = readFileSync(outPath, "utf8");
  r.stderr = readFileSync(errPath, "utf8");
  return r;
}

function seedFixture(dir) {
  mkdirSync(join(dir, "bin", "lib"), { recursive: true });
  mkdirSync(join(dir, "stub"), { recursive: true });
  mkdirSync(join(dir, "tmp"), { recursive: true });
  copyFileSync(AFKSYNC, join(dir, "bin", "lib", "afksync.sh"));
  copyFileSync(AFKREPORT, join(dir, "bin", "lib", "afkreport.sh")); cpTree(join(ROOT, "bin", "lib", "afkreportlib"), join(dir, "bin", "lib", "afkreportlib"), { recursive: true });
  copyFileSync(resolve(ROOT, "bin", "lib", "boundedrun.sh"), join(dir, "bin", "lib", "boundedrun.sh"));
  copyFileSync(AWKLOG, join(dir, "bin", "lib", "afklog.awk"));
  copyFileSync(AFKLOGROTATE, join(dir, "bin", "lib", "afklogrotate.sh"));
  copyFileSync(resolve(ROOT, "bin", "lib", "afkrunlog.sh"), join(dir, "bin", "lib", "afkrunlog.sh"));
  copyFileSync(AFKMARK, join(dir, "bin", "lib", "afkmark.mjs"));
  execSync("git init -q -b main && git -c user.email=t@t -c user.name=t commit --allow-empty -q -m init", { cwd: dir, stdio: "ignore" });
  writeFileSync(join(dir, "stub", "npx"), STUB_NPX);
  chmodSync(join(dir, "stub", "npx"), 0o755);
  seedTsx(dir);
}

function seedStubs(dir) {
  const GH_MODE_DEFAULT = "ok";
  writeFileSync(join(dir, "stub", "gh"), [
    "#!/usr/bin/env bash",
    'case "${AFKLIVE_GH_MODE:-' + GH_MODE_DEFAULT + '}" in',
    "  fail) exit 1 ;;",
    "  hang) sleep 30 </dev/null >/dev/null 2>&1 ;;",
    "  *) printf '%s\\n' $'186\\tlive banners reach the human log (tracker)' ; printf '%s\\n' $'187\\tlate banners still arrive live' ;",
    "     if [[ -n \"${AFKLIVE_FUSED:-}\" ]]; then printf \'%s\\n\' $'188\\tfused-marker banner lands live (tracker)'; fi ;;",
    "esac",
    "",
  ].join("\n"));
  chmodSync(join(dir, "stub", "gh"), 0o755);
}

function buildScript() {
  return [
    "set -euo pipefail",
    'G=""; Y=""; R=""; O=""',
    'info() { printf \'%s\\n\' "$*"; }',
    'warn() { printf \'%s\\n\' "$*" >&2; }',
    'die()  { printf \'%s\\n\' "$*" >&2; exit 1; }',
    "ARGS=()",
    'IMG="sandcastle:fixture-afk"',
    launcherTail(),
  ].join("\n");
}

function guardedScriptOf(script) {
  const shq = (s) => `'` + s.replace(/'/g, `'\\''`) + `'`;
  return `${groupLaunch()} bash -c ${shq(script)} </dev/null & lpid=$!; rc=0; wait $lpid || rc=$?; kill -- -$lpid 2>/dev/null || true; exit $rc`;
}

function latestArchive(dir) {
  const logs = join(dir, ".sandcastle", "logs");
  const archives = readdirSync(logs).filter((f) => /^afk-\d{8}-\d{6}(-\d+)?\.log$/.test(f)).sort();
  assert.ok(archives.length > 0, "the success path must leave a timestamped archive of the finished log");
  return readFileSync(join(logs, archives[archives.length - 1]), "utf8");
}

export function harness(opts) {
  const cfg = { ...HARNESS_DEFAULTS, ...opts };
  const dir = mkdtempSync(join(tmpdir(), "afklive-e2e-"));
  seedFixture(dir);
  seedStubs(dir);
  const script = buildScript();
  const h = {
    dir,
    env: () => liveEnv(dir, cfg),
    script,
    guardedScript: () => guardedScriptOf(script),
    run: () => runGuarded(dir, h),
    runAsync: () => spawn("bash", ["-c", h.guardedScript()], { cwd: dir, env: h.env() }),
    afklog: () => readFileSync(join(dir, ".sandcastle", "logs", "afk.log"), "utf8"),
    archive: () => latestArchive(dir),
    cleanup: () => rmFixtureSync(dir),
  };
  return h;
}
