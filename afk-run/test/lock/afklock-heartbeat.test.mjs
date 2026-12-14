import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, statSync } from "node:fs";
import { acquireLock } from "../../src/afklock.mjs";
import { sleep, lockFixture, lockPath, until, lockChild, awaitExit } from "./afklock-kit.mjs";

test("review correctness case, cross-process: a holder stalled in synchronous main-thread work keeps heartbeating from its worker thread — the contender does NOT take over", async () => {
  const h = lockFixture();
  try {
    const child = lockChild(h.dir, "stalled");
    const done = awaitExit(child);
    assert.ok(until(() => existsSync(lockPath(h.dir))), "the child never acquired");
    await sleep(300);
    const firstMtime = statSync(lockPath(h.dir)).mtimeMs;
    const contender = acquireLock({ lockDir: lockPath(h.dir), repoDir: h.dir, staleMs: 30_000 });
    assert.equal(contender.acquired, false, "a stalled-but-heartbeating holder is never taken over");
    assert.match(contender.message, /single-flight lock/);
    let advanced = false;
    const deadline = Date.now() + 2500;
    while (Date.now() < deadline && existsSync(lockPath(h.dir))) {
      await sleep(50);
      if (statSync(lockPath(h.dir)).mtimeMs > firstMtime + 1) { advanced = true; break; }
    }
    assert.ok(advanced, "the heartbeat must refresh the mtime while the main thread is blocked");
    const r = await done;
    assert.equal(r.code, 0, `the stalled holder exits cleanly (stderr: ${r.stderr})`);
    assert.equal(existsSync(lockPath(h.dir)), false, "and releases on exit");
  } finally {
    h.cleanup();
  }
});
