import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, statSync } from "node:fs";
import { join } from "node:path";
import { acquireLock } from "../../src/afklock.mjs";
import { lockFixture, lockPath, until, lockChild, awaitExit } from "./afklock-kit.mjs";

test("review correctness case, cross-process: a holder stalled in synchronous main-thread work keeps heartbeating from its worker thread — the contender does NOT take over", async () => {
  const h = lockFixture();
  try {
    const child = lockChild(h.dir, "stalled");
    const done = awaitExit(child);
    assert.ok(until(() => existsSync(join(h.dir, "child-ready"))), "the child never finished acquiring the lock — a contender that reads the lock before holder.json lands measures the mkdir-to-holder gap, not the stalled holder");
    const firstMtime = statSync(lockPath(h.dir)).mtimeMs;
    const contender = acquireLock({ lockDir: lockPath(h.dir), repoDir: h.dir, staleMs: 30_000 });
    assert.equal(contender.acquired, false, "a stalled-but-heartbeating holder is never taken over");
    assert.match(contender.message, /single-flight lock/);
    const advanced = until(() => statSync(lockPath(h.dir)).mtimeMs > firstMtime, 50);
    assert.ok(advanced, "the heartbeat must refresh the mtime while the main thread is blocked");
    const r = await done;
    assert.equal(r.code, 0, `the stalled holder exits cleanly (stderr: ${r.stderr})`);
    assert.equal(existsSync(lockPath(h.dir)), false, "and releases on exit");
  } finally {
    h.cleanup();
  }
});
