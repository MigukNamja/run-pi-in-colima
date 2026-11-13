import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, closeSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, openSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

/**
 * Seam: #287 moved the decorated-log run pipeline (run header, capture, both
 * tee chains, select-tail watcher, echo-since, cleanup) out of the launcher
 * into bin/lib/afkrunlog.sh. These pins are composition-level (module
 * distance): child rc passthrough, all-sinks-drained-before-return ordering,
 * the watcher's lifecycle, the env-overridable tunables, and cleanup
 * idempotence. The end-to-end launcher contract stays in test/afklive.test.mjs.
 */
const ROOT = resolve(import.meta.dirname, "..");
const MODULE = join(ROOT, "bin", "lib", "afkrunlog.sh");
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

function makeSandbox() {
  const dir = mkdtempSync(join(tmpdir(), "afkrunlog-"));
  mkdirSync(join(dir, "bin", "lib"), { recursive: true });
  mkdirSync(join(dir, ".sandcastle", "logs"), { recursive: true });
  mkdirSync(join(dir, "tmp"), { recursive: true });
  copyFileSync(AWKLOG, join(dir, "bin", "lib", "afklog.awk"));
  copyFileSync(AFKMARK, join(dir, "bin", "lib", "afkmark.mjs"));
  writeFileSync(join(dir, "child.sh"), CHILD, { mode: 0o755 });
  writeFileSync(join(dir, "child-late.sh"), CHILD_LATE, { mode: 0o755 });
  return dir;
}

function run(dir, script, extraEnv = {}) {
  const env = {
    ...process.env,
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
      ["-c", `set -euo pipefail\nsource ${JSON.stringify(MODULE)}\n${script}`],
      { cwd: dir, encoding: "utf8", env, timeout: 30000, stdio: ["ignore", outFd, errFd] },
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

function orphanFollowers(marker) {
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

function laggedTailStub(dir, lag = "0.3", lagF = "6") {
  const real = spawnSync("bash", ["-c", "command -v tail"], { encoding: "utf8" }).stdout.trim();
  assert.ok(real, "the delegation target (the unstubbed PATH's tail) must resolve");
  const stubDir = join(dir, "lagtail");
  mkdirSync(stubDir);
  writeFileSync(join(stubDir, "tail"), [
    "#!/usr/bin/env sh",
    `real=${JSON.stringify(real)}`,
    `lag=${JSON.stringify(lag)}`,
    `lagF=${JSON.stringify(lagF)}`,
    "prev=",
    "file=",
    "off=",
    "dd=0",
    "for a in \"$@\"; do",
    '  if [ "$dd" = "1" ] && [ -z "$file" ]; then file=$a; fi',
    '  if [ "$prev" = "-c" ]; then off=$a; fi',
    '  if [ "$a" = "--" ]; then dd=1; fi',
    '  prev=$a',
    "done",
    '[ -n "$off" ] || off=1',
    'case " $* " in',
    '  *" -F "*)',
    '    while :; do',
    '      if [ -f "$file" ]; then',
    '        sz=$(wc -c 2>/dev/null <"$file") || sz=0',
    '        if [ "$sz" -gt "$((off - 1))" ]; then',
    '          "$real" tail -c +"$off" -- "$file" 2>/dev/null',
    '          off=$((sz + 1))',
    '        fi',
    '      fi',
    '      sleep "$lagF"',
    '    done',
    '    ;;',
    "  *)",
    '    sleep "$lag"',
    '    exec "$real" "$@"',
    "    ;;",
    "esac",
    "",
  ].join("\n"), { mode: 0o755 });
  return stubDir;
}

/**
 * Seam: BSD/macOS `wc` right-aligns its count in a fixed-width field and prints
 * it that way even for a stdin redirect ("    1543"), where GNU wc prints
 * "1543". The follower's growth check reads that size as a string, so this shim
 * reproduces a BSD host on Linux: every numeric field is padded to width 8,
 * exactly as the three macOS samples do. Verified against macOS output widths,
 * and it changes nothing else about the run.
 */
function paddedWcStub(dir) {
  const real = spawnSync("bash", ["-c", "command -v wc"], { encoding: "utf8" }).stdout.trim();
  assert.ok(real, "the delegation target (the unstubbed PATH's wc) must resolve");
  const stubDir = join(dir, "padwc");
  mkdirSync(stubDir);
  writeFileSync(join(stubDir, "wc"), `#!/usr/bin/env sh
real=${real}
"$real" "$@" | awk '{ for (i = 1; i <= NF; i++) { if ($i ~ /^[0-9]+$/) printf "%8d", $i; else if (i == 1) printf "%s", $i; else printf " %s", $i } print "" }'
`, { mode: 0o755 });
  return stubDir;
}

const FULL_SCRIPT = [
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

const PAIR_DECORATED = "  agent branch: sandcastle/20260101-120000-abcdef · raw run log: tail -F .sandcastle/logs/sandcastle-20260101-120000-abcdef.log";

test("#287 afk_run_logged: child rc, both tee chains drained into log + capture, select-tail banners live, firehose dropped, no orphan tail, cleanup empties the work dir", () => {
  const dir = makeSandbox();
  try {
    const r = run(dir, FULL_SCRIPT);
    assert.equal(r.status, 0, `stderr:\n${r.stderr}`);
    assert.match(r.stdout, /^rc=0$/m, `stdout:\n${r.stdout}`);
    const work = r.stdout.match(/^work=(.*)$/m)?.[1] ?? "";
    assert.ok(work.length > 0, "afk_run_logged must export the scratch work dir");
    const capBlob = r.stdout.match(/^capture-begin\n([\s\S]*)\ncapture-end$/m)?.[1] ?? "";
    const log = readFileSync(join(dir, ".sandcastle", "logs", "afk.log"), "utf8");
    assert.match(log, /^▶ AFK RUN — image sandcastle:fixture$/m, "the run header must be in the log");
    assert.match(log, /^  agent branch: .+ · raw run log: tail -F .+$/m, "the startup pair must reach the log through the stdout chain's decorator");
    assert.match(log, /^child-stdout-line$/m, "the stdout chain must drain into the log before return");
    assert.match(log, /^child-stderr-line$/m, "the stderr chain must drain into the log before return");
    assert.match(log, /^✓ ISSUE #9 : \[title unresolved\]$/m, "the select tail must decorate the per-run marker into the log live");
    assert.ok(!log.includes("firehose-one") && !log.includes("firehose-two"), "the select tail must drop the per-run firehose");
    assert.ok(!log.includes("[Agent] Started on branch"), "the select tail must not leak the raw pair");
    assert.match(capBlob, /^child-stdout-line$/m);
    assert.match(capBlob, /^child-stderr-line$/m);
    assert.match(capBlob, /^\[Agent\] Started on branch sandcastle\/20260101-120000-abcdef$/m, "the capture must hold the raw child bytes (teed before the decorator)");
    const ps = spawnSync("ps", ["axo", "args"], { encoding: "utf8" });
    const orphans = ps.status === 0
      ? ps.stdout.split("\n").filter((l) => l.includes("sandcastle-20260101-120000-abcdef") && /tail |sh -c /.test(l))
      : [];
    if (orphans.length > 0) {
      spawnSync("sleep", ["0.5"]);
    }
    const ps2 = spawnSync("ps", ["axo", "args"], { encoding: "utf8" });
    const orphans2 = ps2.status === 0
      ? ps2.stdout.split("\n").filter((l) => l.includes("sandcastle-20260101-120000-abcdef") && /tail |sh -c /.test(l))
      : [];
    assert.deepEqual(orphans2, [], "no tail may outlive afk_run_logged's return (a brief unreaped zombie gets one reap window)");
    assert.equal(existsSync(work), false, "afkrunlog_cleanup must remove the work dir (the 130/143 path calls it, not rm -rf)");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

/**
 * Seam: #403 — the follower's teardown must drain it to EOF before stopping
 * it. This pin lags the follower through a portable `tail` shim on PATH (a
 * lagged one-shot emulation for the -F invocation, a plain sleep before exec
 * for the follower's own one-shot window reads — no GNU-only flags), so the
 * child's LAST-act marker (written and immediately followed by exit, no read
 * window) can only reach the log through teardown-time draining. The lag
 * stays inside the drain bound: AFKRUNLOG_DRAIN_TRIES is widened via env
 * (30 × 0.1s) and the lag (0.3s) is an order below it — this pin covers the
 * DRAIN path only; the fallback-kill path (lag > tries × tick) is exempt
 * from its silence assertions. On bash-3.2 macOS the shim and every
 * construct it and the follower use are POSIX (sh, tail -c +N, head -c,
 * wc -c, sleep).
 */
test("#403 afk_run_logged drains a lagged follower to EOF before stopping it: the child's last-act banner lands exactly once on both sinks, no Terminated notice, prompt teardown (drain path; the fallback-kill path is exempt from the silence assertions)", () => {
  const dir = makeSandbox();
  try {
    const stubDir = laggedTailStub(dir, "0.3");
    const script = [
      "afkrunlog_header .sandcastle/logs/afk.log sandcastle:fixture",
      "afk_run_logged .sandcastle/logs/afk.log bin/lib/afklog.awk .sandcastle/logs/titles.tsv bash child-late.sh .sandcastle/logs/sandcastle-20260101-120000-abcdef.log",
      'rc=$?',
      'printf \'rc=%s\\n\' "$rc"',
      "afkrunlog_cleanup",
      'test ! -e "$AFKRUNLOG_WORK"',
      "",
    ].join("\n");
    const t0 = Date.now();
    const r = run(dir, script, {
      PATH: `${stubDir}:${process.env.PATH}`,
      AFKRUNLOG_TEST_LATE_SLEEP: "0.6",
      AFKRUNLOG_DRAIN_TRIES: "30",
    });
    const elapsed = Date.now() - t0;
    assert.equal(r.status, 0, `stderr:\n${r.stderr}`);
    assert.match(r.stdout, /^rc=0$/m, `stdout:\n${r.stdout}`);
    const log = readFileSync(join(dir, ".sandcastle", "logs", "afk.log"), "utf8");
    assert.equal(log.split("▶ ISSUE #187").length - 1, 1, `the last-act banner must land in the human log exactly once — the drain must not drop it:\n${log}`);
    assert.equal(r.stdout.split("▶ ISSUE #187").length - 1, 1, `the last-act banner must be echoed on the console exactly once:\n${r.stdout}`);
    assert.ok(!log.includes("AFK▶"), "the raw marker must never leak into the human log");
    assert.ok(!log.includes("Terminated"), `no bash job-death notice may reach the human log on the drained path (#320/#403):\n${log}`);
    assert.equal(r.stderr, "", `no job-death noise may reach the launcher's stderr: ${r.stderr}`);
    assert.ok(elapsed < 15000, `teardown must stay prompt (took ${elapsed}ms)`);
    assert.deepEqual(orphanFollowers("sandcastle-20260101-120000-abcdef"), [], "no follower may outlive afk_run_logged's return");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

/**
 * Seam: the follower decides whether to read the run log by comparing
 * `wc -c`'s output against the previous integer, and it rejects the value
 * outright when it is not all digits. BSD wc right-aligns the count in a
 * fixed-width field, so on macOS every legitimate size arrived as
 * "    1543", matched the garbage guard, and reset the offset — the follower
 * then never read a byte and no live banner could reach the human log. This
 * pin runs the same pipeline with that padding on PATH, so the class stays
 * guarded on Linux, where GNU wc never exposes it.
 */
test("#186 the follower reads a run log whose size wc pads with leading blanks (BSD wc): padding must not read as garbage", () => {
  const dir = makeSandbox();
  try {
    const stubDir = paddedWcStub(dir);
    const r = run(dir, FULL_SCRIPT, { PATH: `${stubDir}:${process.env.PATH}` });
    assert.equal(r.status, 0, `stderr:\n${r.stderr}`);
    assert.match(r.stdout, /^rc=0$/m, `stdout:\n${r.stdout}`);
    const log = readFileSync(join(dir, ".sandcastle", "logs", "afk.log"), "utf8");
    assert.match(log, /^  agent branch: .+ · raw run log: tail -F .+$/m, `the startup pair must still reach the log through the stdout chain:\n${log}`);
    assert.match(log, /^✓ ISSUE #9 : \[title unresolved\]$/m, `the follower must read the run log and decorate its marker into the human log:\n${log}`);
    assert.ok(!log.includes("AFK✔"), `the raw marker must never leak into the human log:\n${log}`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("#287 afk_run_logged passes the child's exit code through untouched", () => {
  const dir = makeSandbox();
  try {
    for (const [child, want] of [
      ["exit 0", 0],
      ["exit 7", 7],
      ["exit 130", 130],
    ]) {
      const script = `rc=0; afk_run_logged out.log bin/lib/afklog.awk titles.tsv bash -c ${JSON.stringify(child)} || rc=$?; printf 'rc=%s\\n' "$rc"`;
      const r = run(dir, script);
      assert.equal(r.status, 0, `stderr:\n${r.stderr}`);
      assert.match(r.stdout, new RegExp(`^rc=${want}$`, "m"), `stdout:\n${r.stdout}`);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

/**
 * Seam: #320 — macOS bash 3.2 prints a multi-line "Terminated: 15" job-death
 * notice for a signal-killed background job, emitted by the parent shell past
 * every tee/awk filter chain, so the #263 four-signal console contract breaks.
 * The watcher traps TERM to a clean exit 0 and the teardown kill only fires
 * while kill -0 still accepts the PID; on bash 5.x these tests are the
 * silence + rc-passthrough regression guard, on bash 3.2 the source pins are
 * the differential guard (no bash 3.2 in CI).
 */
test("#320 the watcher traps TERM to a clean exit and the teardown kill is kill -0-guarded", () => {
  const src = readFileSync(MODULE, "utf8");
  const watcherAt = src.indexOf("afkrunlog_follower_launch() {\n  trap 'exit 0' TERM\n");
  assert.ok(watcherAt > 0, "the watcher entry point must open with trap 'exit 0' TERM as its first command (converts the teardown kill into a normal exit — no job notice owed on any bash)");
  const teardownAt = src.indexOf("  if kill -0 \"$watch_pid\" 2>/dev/null; then\n    kill \"$watch_pid\" 2>/dev/null || true\n  fi");
  assert.ok(teardownAt > watcherAt, "the teardown kill must fire only while kill -0 still accepts the watcher PID (the watcher usually self-exits once the tail is killed)");
});

/**
 * Seam: #322 — a warn-but-exit-0 awk (gawk on the mawk-style flush flag) must
 * never be handed the flag: the source-time probe adopts it only when the
 * probe is silent AND exits 0. The stub delegates to the real awk resolved on
 * the unstubbed PATH (absolute — no recursion) and reproduces the exact CI
 * warning. These tests assert the SILENCE contract ONLY — never drain timing
 * or flush latency: on a flag-rejecting host the delegation target may hold
 * pipe output (the mawk failure mode), and conflating the classes makes the
 * test host-fragile.
 */
function awkWarnStub(dir) {
  const real = spawnSync("bash", ["-c", "command -v awk"], { encoding: "utf8" }).stdout.trim();
  assert.ok(real, "the delegation target (the unstubbed PATH's awk) must resolve");
  const stubDir = join(dir, "stubbin");
  mkdirSync(stubDir);
  writeFileSync(join(stubDir, "awk"), [
    "#!/usr/bin/env bash",
    `real=${JSON.stringify(real)}`,
    "pending=\"\"",
    "noise=0",
    "args=()",
    "for a in \"$@\"; do",
    "  if [[ -n $pending ]]; then",
    "    if [[ \"$a\" == \"interactive\" ]]; then noise=1; pending=\"\"; continue; fi",
    "    args+=(\"$pending\")",
    "    pending=\"\"",
    "  fi",
    "  if [[ \"$a\" == \"-W\" ]]; then pending=\"-W\"; continue; fi",
    "  args+=(\"$a\")",
    "done",
    "[[ -n $pending ]] && args+=(\"$pending\")",
    "if [[ $noise -eq 1 ]]; then",
    "  cat >&2 <<'EOF'",
    "awk: option `-W interactive' unrecognized, ignored",
    "EOF",
    "fi",
    "exec \"$real\" \"${args[@]}\"",
    "",
  ].join("\n"), { mode: 0o755 });
  return stubDir;
}

test("#322 the flush probe adopts the flag only when the probe awk is silent AND exits 0 — a warn-but-exit-0 awk keeps the chains flag-less and the launcher's stderr empty", () => {
  const dir = makeSandbox();
  try {
    const stubDir = awkWarnStub(dir);
    const script = [
      "afkrunlog_header .sandcastle/logs/afk.log sandcastle:fixture",
      "rc=0",
      "afk_run_logged .sandcastle/logs/afk.log bin/lib/afklog.awk .sandcastle/logs/titles.tsv bash child.sh .sandcastle/logs/sandcastle-20260101-120000-abcdef.log || rc=$?",
      'printf \'rc=%s\\n\' "$rc"',
      "afkrunlog_cleanup",
      "",
    ].join("\n");
    const r = run(dir, script, { PATH: `${stubDir}:${process.env.PATH}` });
    assert.equal(r.status, 0, `stderr:\n${r.stderr}`);
    assert.equal(r.stderr, "", `a warn-but-exit-0 awk must never be handed the flag — the warning must not reach the launcher's stderr: ${r.stderr}`);
    assert.match(r.stdout, /^rc=0$/m, `stdout:\n${r.stdout}`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("#322 an explicitly set AFKRUNLOG_AWK_W is adopted without probing — even on an awk the probe would reject", () => {
  const dir = makeSandbox();
  try {
    const stubDir = awkWarnStub(dir);
    const script = `rc=0; afk_run_logged out.log bin/lib/afklog.awk titles.tsv bash -c ${JSON.stringify("exit 0")} || rc=$?; printf 'rc=%s\\n' "$rc"`;
    const r = run(dir, script, { PATH: `${stubDir}:${process.env.PATH}`, AFKRUNLOG_AWK_W: "-W interactive" });
    assert.equal(r.status, 0, `stderr:\n${r.stderr}`);
    assert.match(r.stdout, /^rc=0$/m, `stdout:\n${r.stdout}`);
    assert.match(r.stderr, /^awk: option `-W interactive' unrecognized, ignored$/m, `the override must reach awk unprobed — the stub's warning is the host-independent proof the flag was passed: ${r.stderr}`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("#320 a pair-less watcher killed mid-poll-cycle dies silently and leaves the child's rc untouched", () => {
  const dir = makeSandbox();
  try {
    for (const want of [0, 7]) {
      const script = `rc=0; afk_run_logged out.log bin/lib/afklog.awk titles.tsv bash -c ${JSON.stringify(`exit ${want}`)} || rc=$?; printf 'rc=%s\\n' "$rc"`;
      const r = run(dir, script);
      assert.equal(r.status, 0, `stderr:\n${r.stderr}`);
      assert.equal(r.stderr, "", `no job-death noise may reach the launcher's stderr: ${r.stderr}`);
      assert.match(r.stdout, new RegExp(`^rc=${want}$`, "m"), `stdout:\n${r.stdout}`);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("#320 ten full fixture runs in a row: no stderr noise, every child rc passed through", () => {
  const dir = makeSandbox();
  try {
    const script = [
      "afkrunlog_header .sandcastle/logs/afk.log sandcastle:fixture",
      "for _n in 1 2 3 4 5 6 7 8 9 10; do",
      "  rc=0",
      "  afk_run_logged .sandcastle/logs/afk.log bin/lib/afklog.awk .sandcastle/logs/titles.tsv bash child.sh .sandcastle/logs/sandcastle-20260101-120000-abcdef.log || rc=$?",
      "  printf 'loop-rc=%s\\n' \"$rc\"",
      "done",
      "afkrunlog_cleanup",
      "",
    ].join("\n");
    const r = run(dir, script, { AFKRUNLOG_TEST_CHILD_SLEEP: "0.1", AFKRUNLOG_POLL: "0.02" });
    assert.equal(r.status, 0, `stderr:\n${r.stderr}`);
    assert.equal(r.stderr, "", `no job-death noise may reach the launcher's stderr: ${r.stderr}`);
    assert.deepEqual(r.stdout.match(/^loop-rc=(\d+)$/gm), Array(10).fill("loop-rc=0"), `stdout:\n${r.stdout}`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("#287 afkrunlog_echo_since: console-admitted lines only, raw fallback, and silence at zero growth", () => {
  const dir = makeSandbox();
  try {
    const script = [
      ": > l",
      "afk_run_logged l bin/lib/afklog.awk t true",
      'rsz="$(wc -c <l)"',
      "printf '%s\\n' '✓ ISSUE #4 closed on merge' >> l",
      "printf '%s\\n' 'iteration noise' >> l",
      'out="$(afkrunlog_echo_since l "$rsz")"',
      'printf \'admitted=%s\\n\' "$out"',
      'rsz2="$(wc -c <l)"',
      "printf '%s\\n' 'raw-unknown' >> l",
      'out2="$(afkrunlog_echo_since l "$rsz2")"',
      'printf \'fallback=%s\\n\' "$out2"',
      'out3="$(afkrunlog_echo_since l "$(wc -c <l)")"',
      'printf \'silent=%s\\n\' "$out3"',
      "",
    ].join("\n");
    const r = run(dir, script);
    assert.equal(r.status, 0, `stderr:\n${r.stderr}`);
    assert.match(r.stdout, /^admitted=✓ ISSUE #4 closed on merge$/m, `stdout:\n${r.stdout}`);
    assert.ok(!r.stdout.includes("admitted=✓ ISSUE #4 closed on merge\niteration"), "the console filter must drop non-signal lines");
    assert.match(r.stdout, /^fallback=raw-unknown$/m, "with no admitted shape the raw chunk must print instead");
    assert.match(r.stdout, /^silent=$/m, "zero growth must print nothing");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("#287 AFKRUNLOG_POLLS=0 keeps the watcher from ever starting the select tail", () => {
  const dir = makeSandbox();
  try {
    const script = [
      "afkrunlog_header .sandcastle/logs/afk.log sandcastle:fixture",
      "afk_run_logged .sandcastle/logs/afk.log bin/lib/afklog.awk .sandcastle/logs/titles.tsv bash child.sh .sandcastle/logs/sandcastle-20260101-120000-abcdef.log",
      "afkrunlog_cleanup",
      "",
    ].join("\n");
    const r = run(dir, script, { AFKRUNLOG_POLLS: "0" });
    assert.equal(r.status, 0, `stderr:\n${r.stderr}`);
    const log = readFileSync(join(dir, ".sandcastle", "logs", "afk.log"), "utf8");
    assert.ok(!log.includes("✓ ISSUE #9"), "no polls means no tail means no banner");
    assert.match(log, new RegExp(`^${PAIR_DECORATED.replace(/[.*+?^${}()|[\\]\\\\]/g, "\\\\$&")}$`, "m"), "the stdout chain still decorates the pair");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("#287 afkrunlog_header truncates and writes the deterministic run header; afkrunlog_cleanup is idempotent", () => {
  const dir = makeSandbox();
  try {
    const script = [
      "printf 'stale\\n' > l",
      "afkrunlog_header l sandcastle:fixture",
      'lines="$(wc -l <l)"',
      'printf \'lines=%s\\n\' "$lines"',
      "afkrunlog_cleanup",
      "afkrunlog_cleanup",
      'printf \'cleanup-ok=%s\\n\' "$?"',
      "",
    ].join("\n");
    const r = run(dir, script);
    assert.equal(r.status, 0, `stderr:\n${r.stderr}`);
    const log = readFileSync(join(dir, "l"), "utf8");
    assert.equal(log.split("\n").length - 1, 7, `the header is exactly seven lines — the artifact says it, not the shell's echo (stdout: ${JSON.stringify(r.stdout)} stderr: ${JSON.stringify(r.stderr)})`);
    assert.ok(!log.includes("stale"), "the header must truncate the log");
    assert.match(log, /^▶ AFK RUN — image sandcastle:fixture$/m);
    assert.match(log, /^  started \d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}[+-]\d{4} · human log: tail -F l \(this file\)$/m);
    assert.match(r.stdout, /^cleanup-ok=0$/m);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("#528 afkrunlog_stop_tail kills a live follower pid and drains a second time (the fallback-kill arm)", () => {
  const dir = makeSandbox();
  try {
    const script = [
      "AFKRUNLOG_WORK=\"$(mktemp -d \"${TMPDIR:-/tmp}/afkrunlog.XXXXXX\")\"",
      'tailpid="$AFKRUNLOG_WORK/runlog-tail.pid"',
      'stopf="$AFKRUNLOG_WORK/runlog-tail.stop"',
      'drained="$AFKRUNLOG_WORK/runlog-tail.drained"',
      'touch "$drained"',
      "sleep 30 & echo $! > \"$tailpid\"",
      'tp="$(cat "$tailpid")"',
      "afkrunlog_stop_tail",
      'wrc=0; wait "$tp" 2>/dev/null || wrc=$?',
      'if kill -0 "$tp" 2>/dev/null; then state=alive; else state=gone; fi',
      'printf "wrc=%s state=%s stopf=%s\\n" "$wrc" "$state" "$([ -e "$stopf" ] && echo yes || echo no)"',
      "",
    ].join("\n");
    const r = run(dir, script, { AFKRUNLOG_DRAIN_TICK: "0.05" });
    assert.equal(r.status, 0, `stderr:\n${r.stderr}`);
    assert.match(r.stdout, /^wrc=143 state=gone stopf=yes$/m,
      "the live pid must be signalled (wait reports the TERM), the pid file consulted, and the stop flag touched");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("#576 the Darwin locale pin is validated, not assumed — sourcing stays silent on a host that lacks the locale it names", () => {
  const dir = mkdtempSync(join(tmpdir(), "afkrunlog-locale-"));
  try {
    mkdirSync(join(dir, "stub"), { recursive: true });
    writeFileSync(join(dir, "stub", "uname"), "#!/bin/sh\nprintf '%s\\n' Darwin\n", { mode: 0o755 });
    const script = [
      "printf 'LC_ALL=%s\\n' \"${LC_ALL-}\"",
      "printf '%s\\n' 'AFK▶ #9 multibyte survives' | awk '{ print }'",
      "",
    ].join("\n");
    const r = run(dir, script, { PATH: `${join(dir, "stub")}:${process.env.PATH}` });
    assert.equal(r.status, 0, `stderr:\n${r.stderr}`);
    assert.equal(r.stderr, "", `an unpinned or invalid locale is refused by setlocale and warns on every subshell:\n${r.stderr}`);
    const pinned = r.stdout.match(/^LC_ALL=(.*)$/m)[1];
    assert.ok(
      pinned === "" || pinned === "en_US.UTF-8" || pinned === "UTF-8" || pinned === "C.UTF-8",
      `only a locale the host accepts is pinned, and a host with neither stays untouched — an already-valid ambient locale (#613: the deny wrap pins C.UTF-8) is left alone rather than guessed over (got ${JSON.stringify(pinned)})`,
    );
    assert.match(r.stdout, /^AFK▶ #9 multibyte survives$/m, "the pinned locale keeps the banner glyphs round-tripping through awk (#465)");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("#576 candidate order: a locale the host refuses falls through to the next — the pin is not a first-match guess", () => {
  const dir = mkdtempSync(join(tmpdir(), "afkrunlog-locale-order-"));
  try {
    mkdirSync(join(dir, "stub"), { recursive: true });
    writeFileSync(join(dir, "stub", "uname"), "#!/bin/sh\nprintf '%s\\n' Linux\n", { mode: 0o755 });
    writeFileSync(
      join(dir, "stub", "bash"),
      [
        "#!/bin/sh",
        'if [ "$#" -eq 2 ] && [ "$1" = "-c" ] && [ "$2" = ":" ]; then',
        '  case "${LC_ALL-}" in',
        "    en_US.UTF-8)",
        '      printf \'%s\\n\' "bash: warning: setlocale: LC_ALL: cannot change locale (en_US.UTF-8): No such file or directory" >&2',
        "      exit 0 ;;",
        "    *) exit 0 ;;",
        "  esac",
        "fi",
        'exec /bin/bash "$@"',
        "",
      ].join("\n"),
      { mode: 0o755 },
    );
    const r = run(dir, 'afkrunlog_pick_locale || printf \'%s\\n\' "none"\n', {
      PATH: `${join(dir, "stub")}:${process.env.PATH}`,
    });
    assert.equal(r.status, 0, `stderr:\n${r.stderr}`);
    assert.equal(r.stdout.trim(), "UTF-8", "the refused candidate's warning is captured by the probe, and the next candidate is the one returned");
    assert.equal(r.stderr, "", `the refused candidate's warning is never emitted:\n${r.stderr}`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
