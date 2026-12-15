import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { closeSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, openSync, readFileSync, writeFileSync } from "node:fs";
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
  assert(dir?.length > 0, `tagOf read the run's tag out of ${JSON.stringify(dir)}, and every fixture script substitutes that tag for the placeholder branch name — an empty directory yields no tag and the scripts then write to a log no suite reads`);
  const tag = basename(dir).slice(-6);
  assert(tag.length === 6, `tagOf read ${JSON.stringify(tag)} as this run's tag out of ${JSON.stringify(dir)}, and it is the last six characters of the sandbox directory name — a shorter tag leaves the placeholder branch in a script whose log path no suite reads`);
  return tag;
}

export function makeAfkrunlogSandbox() {
  const dir = mkdtempSync(join(tmpdir(), "afkrunlog-"));
  mkdirSync(join(dir, "bin", "lib"), { recursive: true });
  mkdirSync(join(dir, ".sandcastle", "logs"), { recursive: true });
  mkdirSync(join(dir, "tmp"), { recursive: true });
  copyFileSync(AWKLOG, join(dir, "bin", "lib", "afklog.awk"));
  copyFileSync(AFKMARK, join(dir, "bin", "lib", "afkmark.mjs"));
  writeFileSync(join(dir, "child.sh"), CHILD.replaceAll("abcdef", tagOf(dir)), { mode: 0o755 });
  writeFileSync(join(dir, "child-late.sh"), CHILD_LATE.replaceAll("abcdef", tagOf(dir)), { mode: 0o755 });
  assert(existsSync(join(dir, "bin", "lib", "afklog.awk")), `makeAfkrunlogSandbox built ${JSON.stringify(dir)} and bin/lib/afklog.awk is not in it, and the module under test sources the fixture's own copy — a missing filter makes the run fail on the source rather than on the log shape it exists to check`);
  assert(existsSync(join(dir, "child.sh")), `makeAfkrunlogSandbox built ${JSON.stringify(join(dir, "child.sh"))} with this sandbox's run tag substituted in, and it is not there — the run then fails on a missing command and the suite reads that as a logging fault`);
  return dir;
}

export function runAfkrunlogScript(dir, script, extraEnv = {}) {
  assert(dir?.length > 0, `runAfkrunlogScript executed the script under test inside ${JSON.stringify(dir)}, and an empty value runs it in the harness working directory — the module then reads and writes the tree under test instead of the sandbox`);
  assert(script?.length > 0, `runAfkrunlogScript executed ${JSON.stringify(script?.length)} bytes of the script under test, and it is spliced straight into the bash invocation after sourcing the module — an empty script exits 0 having done nothing and the suite reads the log that was never written`);
  const outPath = join(dir, "spawn-stdout.txt");
  const errPath = join(dir, "spawn-stderr.txt");
  const outFd = openSync(outPath, "w");
  const errFd = openSync(errPath, "w");
  try {
    const env = {
      ...process.env,
      AFKRUNLOG_DRAIN_TRIES: "100",
      ...extraEnv,
      TMPDIR: join(dir, "tmp"),
      AFKRUNLOG_POLL: "0.05",
    };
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
  assert(marker?.length > 0, `orphanFollowers looked for processes naming ${JSON.stringify(marker)}, and that string is the only thing a candidate line is matched against — an empty marker matches every shell on the host and the suite reports orphans it never started`);
  const hit = () => {
    const ps = spawnSync("ps", ["axo", "args"], { encoding: "utf8" });
    if (ps.status !== 0) return [];
    assert(typeof ps.stdout === "string", `hit read exit status ${JSON.stringify(ps.status)} out of the process-table query and got ${JSON.stringify(ps.stdout)} as its listing, and it splits that text into lines — a null listing means the process table was never read and an empty answer reads as no orphan survived`);
    const lines = ps.stdout.split("\n").filter((l) => l.includes(marker) && /tail |sh -c /.test(l));
    assert(lines.every((l) => l.includes(marker)), `hit matched the process table against ${JSON.stringify(marker)} and kept ${JSON.stringify(lines.length)} line(s) naming something else, and the marker is what identifies this fixture's followers — a line kept for another process reports an orphan that belongs to no run`);
    return lines;
  };
  const first = hit();
  if (first.length > 0) spawnSync("sleep", ["0.5"]);
  const after = hit();
  assert(after.length <= first.length, `orphanFollowers found ${JSON.stringify(first.length)} follower(s) naming ${JSON.stringify(marker)}, waited and found ${JSON.stringify(after.length)} — a follower that outlives its run does not multiply, so a longer list means each poll saw a different set and the check is reading the host rather than the fixture`);
  return after;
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
  assert(dir?.length > 0, `pairDecorated rendered the hint pair for the run in ${JSON.stringify(dir)}, and the tag it carries comes from that directory's name — an empty value renders a tag that matches no run log the fixture wrote`);
  const log = `sandcastle-20260101-120000-${tagOf(dir)}`;
  const line = `  agent branch: sandcastle/20260101-120000-${tagOf(dir)} · raw run log: tail -F .sandcastle/logs/${log}.log`;
  assert(line.includes(tagOf(dir)), `pairDecorated rendered ${JSON.stringify(line)} for ${JSON.stringify(dir)}, and both the branch and the log name carry the run's tag — a line missing either points the human at a branch or a log that does not exist`);
  return line;
}
