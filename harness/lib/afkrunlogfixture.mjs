import { spawnSync } from "node:child_process";
import { closeSync, copyFileSync, mkdirSync, mkdtempSync, openSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
import { spawnBackstopMs } from "./spawnbackstop.mjs";

const ROOT = resolve(import.meta.dirname, "..", "..");
export const MODULE = join(ROOT, "bin", "lib", "afkrunlog.sh");
const AWKLOG = join(ROOT, "bin", "lib", "afklog.awk");
const AFKMARK = join(ROOT, "bin", "lib", "afkmark.mjs");

const CHILD = [
  "#!/usr/bin/env bash",
  "set -euo pipefail",
  'rlog="$1"',
  "printf '%s\\n' \"[Agent] Started on branch sandcastle/20260101-120000-abcdef\"",
  "printf '%s\\n' \"  tail -f $rlog\"",
  "printf '%s\\n' \"child-stdout-line\"",
  "printf '%s\\n' \"child-stderr-line\" >&2",
  "printf '%s\\n' \"AFK✔ #9 closed it\" >> \"$rlog\"",
  "printf '%s\\n' \"firehose-one\" >> \"$rlog\"",
  "printf '%s\\n' \"firehose-two\" >> \"$rlog\"",
  'sleep "${AFKRUNLOG_TEST_CHILD_SLEEP:-0.25}"',
  "",
].join("\n");

const CHILD_LATE = [
  "#!/usr/bin/env bash",
  "set -euo pipefail",
  'rlog="$1"',
  "printf '%s\\n' \"[Agent] Started on branch sandcastle/20260101-120000-abcdef\"",
  "printf '%s\\n' \"  tail -f $rlog\"",
  'sleep "${AFKRUNLOG_TEST_LATE_SLEEP:-0.6}"',
  "printf '%s\\n' \"AFK▶ #187 late banners still arrive live\" >> \"$rlog\"",
  "",
].join("\n");

export function tagOf(dir) {
  return basename(dir).slice(-6);
}

export function makeSandbox() {
  const dir = mkdtempSync(join(tmpdir(), "afkrunlog-"));
  mkdirSync(join(dir, "bin", "lib"), { recursive: true });
  mkdirSync(join(dir, ".sandcastle", "logs"), { recursive: true });
  mkdirSync(join(dir, "tmp"), { recursive: true });
  copyFileSync(AWKLOG, join(dir, "bin", "lib", "afklog.awk"));
  copyFileSync(AFKMARK, join(dir, "bin", "lib", "afkmark.mjs"));
  writeFileSync(join(dir, "child.sh"), CHILD.replaceAll("abcdef", tagOf(dir)), { mode: 0o755 });
  writeFileSync(join(dir, "child-late.sh"), CHILD_LATE.replaceAll("abcdef", tagOf(dir)), { mode: 0o755 });
  return dir;
}

export function run(dir, script, extraEnv = {}) {
  const env = {
    ...process.env,
    AFKRUNLOG_DRAIN_TRIES: "100",
    ...extraEnv,
    TMPDIR: join(dir, "tmp"),
    AFKRUNLOG_POLL: "0.05",
  };
  const outPath = join(dir, "spawn-stdout.txt");
  const errPath = join(dir, "spawn-stderr.txt");
  const outFd = openSync(outPath, "w");
  const errFd = openSync(errPath, "w");
  try {
    const r = spawnSync(
      "bash",
      ["-c", `set -euo pipefail\nsource ${JSON.stringify(MODULE)}\n${script.replaceAll("abcdef", tagOf(dir))}`],
      { cwd: dir, encoding: "utf8", env, timeout: spawnBackstopMs(), stdio: ["ignore", outFd, errFd] },
    );
    return {
      status: r.status,
      signal: r.signal,
      stdout: readFileSync(outPath, "utf8"),
      stderr: readFileSync(errPath, "utf8"),
    };
  } finally {
    closeSync(outFd);
    closeSync(errFd);
  }
}

export function orphanFollowers(marker) {
  const hit = () => {
    const ps = spawnSync("ps", ["axo", "args"], { encoding: "utf8" });
    if (ps.status !== 0) return [];
    return ps.stdout
      .split("\n")
      .filter((l) => l.includes(marker) && /tail |sh -c /.test(l));
  };
  if (hit().length > 0) spawnSync("sleep", ["0.5"]);
  return hit();
}

export const FULL_SCRIPT = [
  "afkrunlog_header .sandcastle/logs/afk.log sandcastle:fixture",
  "afk_run_logged .sandcastle/logs/afk.log bin/lib/afklog.awk .sandcastle/logs/titles.tsv bash child.sh .sandcastle/logs/sandcastle-20260101-120000-abcdef.log",
  'rc=$?',
  'printf \'rc=%s\\n\' "$rc"',
  'printf \'work=%s\\n\' "$AFKRUNLOG_WORK"',
  "printf 'capture-begin\\n'",
  'cat "$AFKRUNLOG_ERRCAP"',
  "printf 'capture-end\\n'",
  "afkrunlog_cleanup",
  'test ! -e "$AFKRUNLOG_WORK"',
  "",
].join("\n");

export function pairDecorated(dir) {
  const log = `sandcastle-20260101-120000-${tagOf(dir)}`;
  return `  agent branch: sandcastle/20260101-120000-${tagOf(dir)} · raw run log: tail -F .sandcastle/logs/${log}.log`;
}
