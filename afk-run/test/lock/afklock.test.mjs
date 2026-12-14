import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { hostname } from "node:os";
import { acquireLock, readHolder, HEARTBEAT_MS_DEFAULT, STALE_MS_DEFAULT } from "../../src/afklock.mjs";
import { lockFixture, lockPath } from "./afklock-kit.mjs";

test("defaults: heartbeat 5s, stale 30s = the >= 5x floor (the review's refinement)", () => {
  assert.equal(HEARTBEAT_MS_DEFAULT, 5000);
  assert.equal(STALE_MS_DEFAULT, 30000);
  assert.ok(STALE_MS_DEFAULT >= 5 * HEARTBEAT_MS_DEFAULT, "the staleness threshold is at least 5x the heartbeat — a 2x floor was the pre-review draft");
});

test("acquire: mkdir-atomic take, holder names hostname/started/HEAD/pid", () => {
  const h = lockFixture();
  try {
    const r = acquireLock({ lockDir: lockPath(h.dir), repoDir: h.dir });
    assert.equal(r.acquired, true);
    assert.ok(existsSync(lockPath(h.dir)), "the lock is a DIRECTORY");
    const holder = readHolder(lockPath(h.dir));
    assert.equal(holder.hostname, hostname());
    assert.ok(!Number.isNaN(Date.parse(holder.started)), "started is an ISO timestamp");
    assert.equal(holder.head, h.head, "the holder line records git HEAD — evidence, not a gate");
    assert.equal(holder.pid, process.pid);
    r.release();
    assert.equal(existsSync(lockPath(h.dir)), false, "release removes the lock");
  } finally {
    h.cleanup();
  }
});

test("release is idempotent (exit trap + explicit call must not fight)", () => {
  const h = lockFixture();
  try {
    const r = acquireLock({ lockDir: lockPath(h.dir), repoDir: h.dir });
    r.release();
    r.release();
    assert.equal(existsSync(lockPath(h.dir)), false);
  } finally {
    h.cleanup();
  }
});

test("refuse-while-held: the refusal names the lock, the holder's hostname/started/HEAD, the held age, and the remedy", () => {
  const h = lockFixture();
  try {
    const a = acquireLock({ lockDir: lockPath(h.dir), repoDir: h.dir });
    const b = acquireLock({ lockDir: lockPath(h.dir), repoDir: h.dir });
    assert.equal(b.acquired, false);
    const esc = lockPath(h.dir).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    assert.match(b.message, new RegExp(esc));
    assert.match(b.message, /single-flight lock/);
    assert.match(b.message, new RegExp(hostname().replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
    assert.match(b.message, /at HEAD [0-9a-f]{40}/);
    assert.match(b.message, /held for \d+s/);
    assert.match(b.message, /wait for it to finish and re-run it/);
    assert.match(b.message, /takes over automatically/);
    a.release();
  } finally {
    h.cleanup();
  }
});
