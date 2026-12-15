import { test } from "node:test";
import assert from "node:assert/strict";
import { rmSync } from "node:fs";
import { makeAfkrunlogSandbox, runAfkrunlogScript } from "../../../harness/lib/afkrunlogfixture.mjs";
import { awkWarnStub } from "../../../harness/lib/afkrunlogstubs.mjs";

test("#322 the flush probe adopts the flag only when the probe awk is silent AND exits 0 — a warn-but-exit-0 awk keeps the chains flag-less and the launcher's stderr empty", () => {
  const dir = makeAfkrunlogSandbox();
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
    const r = runAfkrunlogScript(dir, script, { PATH: `${stubDir}:${process.env.PATH}` });
    assert.equal(r.status, 0, `stderr:\n${r.stderr}`);
    assert.equal(r.stderr, "", `a warn-but-exit-0 awk must never be handed the flag — the warning must not reach the launcher's stderr: ${r.stderr}`);
    assert.match(r.stdout, /^rc=0$/m, `stdout:\n${r.stdout}`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("#322 an explicitly set AFKRUNLOG_AWK_W is adopted without probing — even on an awk the probe would reject", () => {
  const dir = makeAfkrunlogSandbox();
  try {
    const stubDir = awkWarnStub(dir);
    const script = `rc=0; afk_run_logged out.log bin/lib/afklog.awk titles.tsv bash -c ${JSON.stringify("exit 0")} || rc=$?; printf 'rc=%s\\n' "$rc"`;
    const r = runAfkrunlogScript(dir, script, { PATH: `${stubDir}:${process.env.PATH}`, AFKRUNLOG_AWK_W: "-W interactive" });
    assert.equal(r.status, 0, `stderr:\n${r.stderr}`);
    assert.match(r.stdout, /^rc=0$/m, `stdout:\n${r.stdout}`);
    assert.match(r.stderr, /^awk: option `-W interactive' unrecognized, ignored$/m, `the override must reach awk unprobed — the stub's warning is the host-independent proof the flag was passed: ${r.stderr}`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("#320 a pair-less watcher killed mid-poll-cycle dies silently and leaves the child's rc untouched", () => {
  const dir = makeAfkrunlogSandbox();
  try {
    for (const want of [0, 7]) {
      const script = `rc=0; afk_run_logged out.log bin/lib/afklog.awk titles.tsv bash -c ${JSON.stringify(`exit ${want}`)} || rc=$?; printf 'rc=%s\\n' "$rc"`;
      const r = runAfkrunlogScript(dir, script);
      assert.equal(r.status, 0, `stderr:\n${r.stderr}`);
      assert.equal(r.stderr, "", `no job-death noise may reach the launcher's stderr: ${r.stderr}`);
      assert.match(r.stdout, new RegExp(`^rc=${want}$`, "m"), `stdout:\n${r.stdout}`);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("#320 ten full fixture runs in a row: no stderr noise, every child rc passed through", () => {
  const dir = makeAfkrunlogSandbox();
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
    const r = runAfkrunlogScript(dir, script, { AFKRUNLOG_TEST_CHILD_SLEEP: "0.1", AFKRUNLOG_POLL: "0.02" });
    assert.equal(r.status, 0, `stderr:\n${r.stderr}`);
    assert.equal(r.stderr, "", `no job-death noise may reach the launcher's stderr: ${r.stderr}`);
    assert.deepEqual(r.stdout.match(/^loop-rc=(\d+)$/gm), Array(10).fill("loop-rc=0"), `stdout:\n${r.stdout}`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
