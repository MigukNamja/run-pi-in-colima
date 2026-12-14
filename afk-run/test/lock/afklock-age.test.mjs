import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync } from "node:fs";
import { hostname, tmpdir } from "node:os";
import { join } from "node:path";
import { acquireLock, lockAgeMs } from "../../src/afklock.mjs";
import { lockFixture, lockPath } from "./afklock-kit.mjs";

const HOUR_MS = 3_600_000;
const MONTH_MS = 30 * 24 * HOUR_MS;
const NOW_MS = 1_700_000_000_000;
const NOW = new Date(NOW_MS);
const HEARTBEAT_MS = 24 * HOUR_MS;

function datedLock(aheadMs) {
  const dir = mkdtempSync(join(tmpdir(), "afklock-age-"));
  const lock = join(dir, "lock");
  mkdirSync(lock);
  const when = new Date(NOW_MS + aheadMs);
  utimesSync(lock, when, when);
  return { dir, lock };
}

function within(actual, expected, message) {
  assert.ok(Math.abs(actual - expected) <= 1_000, `${message}: expected ~${expected}, got ${actual}`);
}

test("lockAgeMs: a vanished lock reads fresh (0), never stale", () => {
  const dir = mkdtempSync(join(tmpdir(), "afklock-age-"));
  try {
    assert.equal(lockAgeMs(join(dir, "nope")), 0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("lockAgeMs: a future-dated mtime is skew, not age — it reads 0 and never the absolute difference (#2020)", () => {
  const { dir, lock } = datedLock(600_000);
  try {
    assert.equal(lockAgeMs(lock, NOW_MS), 0, "a mtime 10 minutes ahead reads 0, not 600s");
    within(lockAgeMs(lock, NOW_MS + 660_000), 60_000, "once our clock passes the mtime the elapsed time counts again");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("lockAgeMs: a future mtime past the skew cap is the skew itself — the wedge stays bounded (#231's guarantee, capped)", () => {
  const { dir, lock } = datedLock(MONTH_MS);
  try {
    const age = lockAgeMs(lock, NOW_MS);
    within(age, MONTH_MS, "a month ahead is no clock we read: the age is the skew, so the lock is stale");
    assert.ok(age > 30_000, `the capped skew clears any staleness threshold in use, got ${age}`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a stale takeover leaves a note naming the previous holder, for the human", () => {
  const h = lockFixture();
  try {
    const a = acquireLock({ lockDir: lockPath(h.dir), repoDir: h.dir });
    utimesSync(lockPath(h.dir), new Date(Date.now() - 60000), new Date(Date.now() - 60000));
    const b = acquireLock({ lockDir: lockPath(h.dir), repoDir: h.dir, staleMs: 30000 });
    assert.equal(b.acquired, true, "a lock stale past the threshold is taken over");
    const note = JSON.parse(readFileSync(lockPath(h.dir) + ".stale-note.json", "utf8"));
    assert.ok(!Number.isNaN(Date.parse(note.takenOverAt)));
    assert.equal(note.previousHolder.hostname, hostname());
    assert.equal(note.previousHolder.head, h.head);
    assert.ok(!Number.isNaN(Date.parse(note.previousHolder.started)));
    b.release();
    a.release();
    assert.equal(existsSync(lockPath(h.dir)), false, "a stale-note does not keep the dir alive");
  } finally {
    h.cleanup();
  }
});

test("a clock-skewed holder keeps its lock: an mtime an hour ahead is not evidence of staleness (#2020)", () => {
  const h = lockFixture();
  try {
    const a = acquireLock({ lockDir: lockPath(h.dir), repoDir: h.dir, heartbeatMs: HEARTBEAT_MS });
    utimesSync(lockPath(h.dir), new Date(NOW_MS + HOUR_MS), new Date(NOW_MS + HOUR_MS));
    const b = acquireLock({ lockDir: lockPath(h.dir), repoDir: h.dir, now: NOW, staleMs: 30_000 });
    assert.equal(b.acquired, false, "the live holder's lock survives a contender whose clock reads an hour behind");
    assert.equal(b.ageMs, 0, "the reported age is what our clock can measure, never the skew");
    assert.match(b.message, /single-flight lock/);
    assert.equal(existsSync(lockPath(h.dir)), true, "the lock dir is still there");
    assert.equal(existsSync(lockPath(h.dir) + ".stale-note.json"), false, "no takeover writes no note");
    a.release();
  } finally {
    h.cleanup();
  }
});

test("a future mtime past the skew cap is taken over — a dead lock is never pinned fresh forever (#231, bounded)", () => {
  const h = lockFixture();
  try {
    const a = acquireLock({ lockDir: lockPath(h.dir), repoDir: h.dir, heartbeatMs: HEARTBEAT_MS });
    utimesSync(lockPath(h.dir), new Date(NOW_MS + MONTH_MS), new Date(NOW_MS + MONTH_MS));
    const b = acquireLock({ lockDir: lockPath(h.dir), repoDir: h.dir, now: NOW, staleMs: 30_000 });
    assert.equal(b.acquired, true, "a month ahead is not jitter — the lock goes stale and the next launch takes it");
    const note = JSON.parse(readFileSync(lockPath(h.dir) + ".stale-note.json", "utf8"));
    assert.equal(note.previousHolder.hostname, hostname());
    assert.ok(!Number.isNaN(Date.parse(note.previousHolder.started)));
    b.release();
    a.release();
    assert.equal(existsSync(lockPath(h.dir)), false, "the takeover left the holder's own lock behind");
  } finally {
    h.cleanup();
  }
});

test("a dead lock inside the cap is bounded, not permanent — once our clock passes its mtime the age counts and it goes stale", () => {
  const h = lockFixture();
  try {
    const a = acquireLock({ lockDir: lockPath(h.dir), repoDir: h.dir, heartbeatMs: HEARTBEAT_MS });
    utimesSync(lockPath(h.dir), new Date(NOW_MS + HOUR_MS), new Date(NOW_MS + HOUR_MS));
    const held = acquireLock({ lockDir: lockPath(h.dir), repoDir: h.dir, now: NOW, staleMs: 30_000 });
    assert.equal(held.acquired, false, "inside the cap the dead holder's lock reads fresh — the wedge, not the theft");
    const later = acquireLock({ lockDir: lockPath(h.dir), repoDir: h.dir, now: new Date(NOW_MS + HOUR_MS + 60_000), staleMs: 30_000 });
    assert.equal(later.acquired, true, "60s past the mtime the age clears staleMs, so the wedge ends on its own");
    later.release();
    a.release();
  } finally {
    h.cleanup();
  }
});

test("small future skew (clock jitter under the cap) counts as held — the refusal reports a non-negative age", () => {
  const h = lockFixture();
  try {
    const a = acquireLock({ lockDir: lockPath(h.dir), repoDir: h.dir, heartbeatMs: HEARTBEAT_MS });
    utimesSync(lockPath(h.dir), new Date(NOW_MS + 2_000), new Date(NOW_MS + 2_000));
    const b = acquireLock({ lockDir: lockPath(h.dir), repoDir: h.dir, now: NOW, staleMs: 30_000 });
    assert.equal(b.acquired, false, "a future offset inside the cap is jitter, not staleness");
    assert.equal(b.ageMs, 0, `the reported age never goes negative, got ${b.ageMs}`);
    assert.match(b.message, /held for 0s/, "the refusal renders the age our clock can measure");
    assert.equal(existsSync(lockPath(h.dir) + ".stale-note.json"), false, "a refusal writes no note — the holder may be alive");
    a.release();
  } finally {
    h.cleanup();
  }
});

test("a live lock (fresh mtime) is NEVER taken over — the full-threshold contender refuses instead", () => {
  const h = lockFixture();
  try {
    const a = acquireLock({ lockDir: lockPath(h.dir), repoDir: h.dir });
    utimesSync(lockPath(h.dir), new Date(Date.now() - 20000), new Date(Date.now() - 20000));
    const b = acquireLock({ lockDir: lockPath(h.dir), repoDir: h.dir, staleMs: 30000 });
    assert.equal(b.acquired, false, "under the threshold = held, not stale");
    assert.equal(existsSync(lockPath(h.dir) + ".stale-note.json"), false, "a refusal writes no note — the holder is alive");
    a.release();
  } finally {
    h.cleanup();
  }
});
