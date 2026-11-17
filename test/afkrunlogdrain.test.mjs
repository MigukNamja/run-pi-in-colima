import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { FULL_SCRIPT, MODULE, makeSandbox, orphanFollowers, run, tagOf } from "./lib/afkrunlogfixture.mjs";
import { laggedTailStub, paddedWcStub } from "./lib/afkrunlogstubs.mjs";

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
    assert.deepEqual(orphanFollowers(`sandcastle-20260101-120000-${tagOf(dir)}`), [], "no follower may outlive afk_run_logged's return");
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
