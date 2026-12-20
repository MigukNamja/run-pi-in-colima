import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { FULL_SCRIPT, MODULE, makeAfkrunlogSandbox, orphanFollowers, runAfkrunlogScript, tagOf } from "../../../harness/lib/afkrunlogfixture.mjs";
import { laggedTailStub, paddedWcStub } from "../../../harness/lib/afkrunlogstubs.mjs";

test("#403 afk_run_logged drains a lagged follower to EOF before stopping it: the child's last-act banner lands exactly once on both sinks, no Terminated notice, prompt teardown (drain path; the fallback-kill path is exempt from the silence assertions)", () => {
  const dir = makeAfkrunlogSandbox();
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
    const r = runAfkrunlogScript(dir, script, {
      PATH: `${stubDir}:${process.env.PATH}`,
      AFKRUNLOG_TEST_LATE_SLEEP: "0.6",
      AFKRUNLOG_DRAIN_TRIES: "30",
    });
    assert.equal(r.status, 0, `stderr:\n${r.stderr}`);
    assert.match(r.stdout, /^rc=0$/m, `stdout:\n${r.stdout}`);
    const log = readFileSync(join(dir, ".sandcastle", "logs", "afk.log"), "utf8");
    assert.equal(log.split("▶ ISSUE #187").length - 1, 1, `the last-act banner must land in the human log exactly once — the drain must not drop it:\n${log}`);
    assert.equal(r.stdout.split("▶ ISSUE #187").length - 1, 1, `the last-act banner must be echoed on the console exactly once:\n${r.stdout}`);
    assert.ok(!log.includes("AFK▶"), "the raw marker must never leak into the human log");
    assert.ok(!log.includes("Terminated"), `no bash job-death notice may reach the human log on the drained path (#320/#403):\n${log}`);
    assert.equal(r.stderr, "", `no job-death noise may reach the launcher's stderr: ${r.stderr}`);
    assert.deepEqual(orphanFollowers(`sandcastle-20260101-120000-${tagOf(dir)}`), [], "no follower may outlive afk_run_logged's return");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("#186 the follower reads a run log whose size wc pads with leading blanks (BSD wc): padding must not read as garbage", () => {
  const dir = makeAfkrunlogSandbox();
  try {
    const stubDir = paddedWcStub(dir);
    const r = runAfkrunlogScript(dir, FULL_SCRIPT, { PATH: `${stubDir}:${process.env.PATH}` });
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
  const dir = makeAfkrunlogSandbox();
  try {
    const script = [
      "AFKRUNLOG_WORK=\"$(mktemp -d \"${TMPDIR:-/tmp}/afkrunlog.XXXXXX\")\"",
      'tailpid="$AFKRUNLOG_WORK/runlog-tail.pid"',
      'stopf="$AFKRUNLOG_WORK/runlog-tail.stop"',
      'drained="$AFKRUNLOG_WORK/runlog-tail.drained"',
      'touch "$drained"',
      "sleep 30 & echo $! > \"$tailpid\"",
      'tp="$(cat "$tailpid")"',
      'afkrunlog_stop_tail "$tailpid" "$drained" "$stopf"',
      'wrc=0; wait "$tp" 2>/dev/null || wrc=$?',
      'if kill -0 "$tp" 2>/dev/null; then state=alive; else state=gone; fi',
      'printf "wrc=%s state=%s stopf=%s\\n" "$wrc" "$state" "$([ -e "$stopf" ] && echo yes || echo no)"',
      "",
    ].join("\n");
    const r = runAfkrunlogScript(dir, script, { AFKRUNLOG_DRAIN_TICK: "0.05" });
    assert.equal(r.status, 0, `stderr:\n${r.stderr}`);
    assert.match(r.stdout, /^wrc=143 state=gone stopf=yes$/m,
      "the live pid must be signalled (wait reports the TERM), the pid file consulted, and the stop flag touched");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("#320 the watcher traps TERM to a clean exit and the teardown kill is kill -0-guarded", () => {
  const src = readFileSync(MODULE, "utf8");
  const watcherAt = src.indexOf("afkrunlog_follower_launch() {\n  trap 'exit 0' TERM\n");
  assert.ok(watcherAt > 0, "the watcher entry point must open with trap 'exit 0' TERM as its first command (converts the teardown kill into a normal exit — no job notice owed on any bash)");
  const helperAt = src.indexOf("afkrunlog_stop_watch() {\n  local watchrc=0\n  if kill -0 \"$watch_pid\" 2>/dev/null; then\n    if ! kill \"$watch_pid\" 2>/dev/null; then\n");
  assert.ok(helperAt > watcherAt, "the teardown helper must sit after the watcher entry point: the teardown kill fires only while kill -0 still accepts the watcher PID (the watcher usually self-exits once the tail is killed)");
  assert.match(src, /afkrunlog_stop_follower\(\) \{[\s\S]*\n  afkrunlog_stop_watch\n\}/, "the follower teardown reaches the guarded kill through afkrunlog_stop_watch");
});
