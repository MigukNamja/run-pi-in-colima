import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { chmodSync, existsSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { LIB, herdrreleaseSandbox, runRelease, releaseCalls, exitStub } from "./herdrrelease-fixture.mjs";
import { awaitCond } from "../../harness/lib/awaitcond.mjs";

test("non-zero TUI exit still triggers the release call (M2)", () => {
  const dir = herdrreleaseSandbox();
  try {
    const r = runRelease(dir, { stub: exitStub(dir, 1) });
    const calls = releaseCalls(dir);
    assert.equal(calls.length, 1, `release must run exactly once on a non-zero TUI exit; saw: ${JSON.stringify(calls)}`);
    assert.match(calls[0], /pane release-agent pane-42 --source custom:pi-colima --agent pi --seq /);
    assert.equal(r.status, 1, "launcher exit status must reflect the TUI's non-zero outcome");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("clean TUI exit releases too, with exit status 0", () => {
  const dir = herdrreleaseSandbox();
  try {
    const r = runRelease(dir, { stub: exitStub(dir, 0) });
    assert.equal(releaseCalls(dir).length, 1, "release must run on a clean exit as before");
    assert.equal(r.status, 0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("post-signal-style exit (130) releases and propagates 130", () => {
  const dir = herdrreleaseSandbox();
  try {
    const r = runRelease(dir, { stub: exitStub(dir, 130) });
    assert.equal(releaseCalls(dir).length, 1, "release must run when the TUI dies signal-style (128+n)");
    assert.equal(r.status, 130, "the TUI's signal-style status must propagate");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("release failure is fail-open: the TUI's outcome still wins", () => {
  const dir = herdrreleaseSandbox();
  try {
    const r = runRelease(dir, { stub: exitStub(dir, 7), extraEnv: { HERDR_FAIL: "1" } });
    assert.equal(r.status, 7, "a failing herdr release must not mask the TUI's exit status");
    assert.equal(releaseCalls(dir).length, 1);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("release seq stays in the shell seq space (> any bridge ms seq)", () => {
  const dir = herdrreleaseSandbox();
  try {
    runRelease(dir, { stub: exitStub(dir, 0) });
    const m = releaseCalls(dir)[0].match(/--seq (\d+)/);
    assert.ok(m, "release must carry --seq");
    const seq = Number(m[1]);
    assert.equal(seq % 1000, 0, "shell seq = (epoch_s + 1) * 1000 — a multiple of 1000 (bridge Date.now() ms seqs essentially never are)");
    assert.ok(seq > 1e12, "shell seq is a current ms-scale timestamp in shell seq space (multiples of 1000, checked above)");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("real ctrl+c: SIGINT to the launcher's process group still releases (rc 130 propagates)", async () => {
  const dir = herdrreleaseSandbox();
  try {
    const stub = join(dir, "tui-like.sh");
    writeFileSync(stub, '#!/usr/bin/env bash\n: "${READY:?}"\nprintf ready > "$READY"\nexec sleep 30\n');
    chmodSync(stub, 0o755);
    const driver = [
      "set -euo pipefail",
      `source "${LIB}"`,
      `run_with_herdr_release pane-42 "${stub}"`,
    ].join("\n");
    const ready = join(dir, "ready");
    const env = {
      ...process.env,
      READY: ready,
      PATH: `${join(dir, "bin-stub")}:${process.env.PATH}`,
      HERDR_LOG: join(dir, "herdr.log"),
    };
    const child = spawn("bash", ["-c", driver], { detached: true, env, stdio: "ignore" });
    try {
      await awaitCond("the runner stub to become ready", () => existsSync(ready), {});
      process.kill(-child.pid, "SIGINT");
      const code = await new Promise((res, rej) => {
        const t = setTimeout(() => rej(new Error("driver did not exit after SIGINT")), 15_000);
        child.on("exit", (c) => { clearTimeout(t); res(c); });
      });
      assert.equal(releaseCalls(dir).length, 1, "SIGINT ctrl+c teardown must still release the agent");
      assert.equal(code, 130, "the launcher's status must reflect the SIGINT-killed TUI (128+2)");
    } finally {
      try { process.kill(-child.pid, "SIGKILL"); } catch (e) { if (e.code !== "ESRCH") throw e; }
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
