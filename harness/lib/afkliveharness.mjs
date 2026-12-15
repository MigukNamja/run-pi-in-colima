import assert from "node:assert/strict";
import { spawn, spawnSync, execSync } from "node:child_process";
import { closeSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, openSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { seedTsx } from "./tsxstub.mjs";
import { AFK_SH, AFKSYNC, AFKREPORT, AWKLOG, AFKMARK, AFKLOGROTATE, ROOT, STUB_NPX, groupLaunch } from "./afklivestub.mjs";
import { cpTree } from "./cptree.mjs";
import { spawnBackstopMs } from "./spawnbackstop.mjs";

function rmFixtureSync(p) {
  assert(p?.length > 0, `rmFixtureSync removed ${JSON.stringify(p)} and left what was there, and rmSync of an empty path throws into the catch below — the fixture would stay on disk and the next run's logs would mix with this one's`);
  try {
    rmSync(p, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  } catch {
    return;
  }
  assert(!existsSync(p), `rmFixtureSync removed ${JSON.stringify(p)} and it is still there, and the run's log archives live inside it — a fixture that survives holds the files the next run's assertions read as their own`);
}

function launcherTail() {
  const src = readFileSync(AFK_SH, "utf8");
  assert(src.length > 0, `launcherTail read ${JSON.stringify(src.length)} bytes of the committed launcher at ${JSON.stringify(AFK_SH)}, and it cuts the recovery tail out of that text — an empty read assembles a script that sources nothing and the run starts with no watcher`);
  const at = src.indexOf("source bin/lib/afksync.sh");
  assert.ok(at > 0, "committed launcher must carry the recovery tail (the #186 watcher lives inside it)");
  const tail = src.slice(at);
  assert(tail.length > 0, `launcherTail cut ${JSON.stringify(tail.length)} bytes starting at the recovery tail of ${JSON.stringify(AFK_SH)}, and the watcher under test lives in that text — an empty cut assembles a script whose run never starts`);
  return tail;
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
  assert(dir?.length > 0, `liveEnv put the fixture's stub and tmp directories on the run's PATH and TMPDIR at ${JSON.stringify(dir)}, and an empty value puts the harness's own directories there — the run reaches the host's real tools and writes into the tree under test`);
  assert(o.exit !== undefined, `liveEnv put ${JSON.stringify(String(o.exit))} in AFKLIVE_EXIT for the run to exit with, and String of an absent value is the word "undefined" — bash then refuses a non-numeric exit status and every case reports a syntax error rather than the exit it asked for`);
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
  assert(dir?.length > 0, `runGuarded ran the launcher inside ${JSON.stringify(dir)} and read its output back out of that directory, and an empty value runs it in the harness working directory — the launcher then writes its logs into the tree under test`);
  assert(typeof h?.guardedScript === "function", `runGuarded executed ${JSON.stringify(h?.guardedScript)} as the script under test, and it calls that value to get the text — anything else throws before the launcher starts and the case reads that as a failed run`);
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
  assert(dir?.length > 0, `seedFixture built the launcher fixture under ${JSON.stringify(dir)}, and every module it copies lands relative to that directory — an empty value seeds the harness tree with fixture copies of the repository's own scripts`);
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
  writeFileSync(join(dir, "stub", "npx"), STUB_NPX, { mode: 0o755 });
  seedTsx(dir);
  assert(existsSync(join(dir, "stub", "npx")), `seedFixture built ${JSON.stringify(join(dir, "stub", "npx"))} and it is not there, and the launcher's PATH starts with that stub directory — a missing stub lets the run reach the host's npx and install from the network`);
}

function seedStubs(dir) {
  assert(dir?.length > 0, `seedStubs built the tracker stub under ${JSON.stringify(dir)}, and an empty value writes it relative to the harness working directory — a later fixture overwrites the stub while this run is reading it`);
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
  ].join("\n"), { mode: 0o755 });
  assert(existsSync(join(dir, "stub", "gh")), `seedStubs built ${JSON.stringify(join(dir, "stub", "gh"))} and it is not there, and the tracker stub is what the title map reads its issue list from — a missing one fails the run on a command lookup rather than on the behaviour under test`);
}

function buildScript() {
  const tail = launcherTail();
  assert(tail.length > 0, `buildScript appended ${JSON.stringify(tail.length)} bytes of the committed launcher's recovery tail, and the watcher under test lives in that text — an empty tail assembles a run that starts with no watcher and every live-banner assertion waits for bytes nothing writes`);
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
  assert(script.includes(tail), `buildScript assembled ${JSON.stringify(script.length)} bytes of the script under test and the launcher's recovery tail is not in them, and the suites drive the watcher from that text — a script assembled without it runs a launcher no test can observe`);
  return script;
}

function guardedScriptOf(script) {
  assert(script?.length > 0, `guardedScriptOf wrapped ${JSON.stringify(script?.length)} bytes of the script under test, and an empty script exits 0 having launched nothing — the caller then waits for banners that were never written and reads that as a stalled follower`);
  const shq = (s) => {
    assert(typeof s === "string", `shq quoted ${JSON.stringify(s)} for the launcher's command line, and it substitutes into that string — a non-string is interpolated as its own text and the run executes something other than the script under test`);
    const q = `'` + s.replace(/'/g, `'\\''`) + `'`;
    assert(q.length >= s.length + 2, `shq quoted ${JSON.stringify(s)} as ${JSON.stringify(q)}, and quoting adds its two delimiters at minimum — a result no longer than what it quoted lost characters and the run executes a truncated script`);
    return q;
  };
  const guarded = `${groupLaunch()} bash -c ${shq(script)} </dev/null & lpid=$!; rc=0; wait $lpid || rc=$?; kill -- -$lpid 2>/dev/null || true; exit $rc`;
  assert(guarded.startsWith(groupLaunch()), `guardedScriptOf launched the run with ${JSON.stringify(groupLaunch())} and the guarded command starts with something else, and that launcher is what puts the run in its own process group — without it the cleanup kill takes down the caller's group instead of the run`);
  return guarded;
}

function latestArchive(dir) {
  assert(dir?.length > 0, `latestArchive read the finished run's archive out of ${JSON.stringify(dir)}, and an empty value reads the harness's own logs — the assertions then check another run's archive`);
  const logs = join(dir, ".sandcastle", "logs");
  const archives = readdirSync(logs).filter((f) => /^afk-\d{8}-\d{6}(-\d+)?\.log$/.test(f)).sort();
  assert.ok(archives.length > 0, "the success path must leave a timestamped archive of the finished log");
  const text = readFileSync(join(logs, archives[archives.length - 1]), "utf8");
  assert(text.length > 0, `latestArchive read ${JSON.stringify(text.length)} bytes out of ${JSON.stringify(archives[archives.length - 1])}, and the cases assert what the finished log says — an empty archive satisfies every "does not contain" assertion and the run passes on a log nothing wrote`);
  return text;
}

export function afkLiveHarness(opts) {
  assert(opts !== null && typeof opts === "object", `afkLiveHarness built its fixture from ${JSON.stringify(opts)}, and its keys are merged over the defaults — anything else spreads to nothing and every knob reads as unset`);
  const cfg = { ...HARNESS_DEFAULTS, ...opts };
  assert(Object.keys(HARNESS_DEFAULTS).every((k) => cfg[k] !== undefined), `afkLiveHarness built its configuration from ${JSON.stringify(Object.keys(cfg))}, and every knob the environment builder reads has a default — a knob in neither leaves that builder asserting on a value no caller set`);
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
