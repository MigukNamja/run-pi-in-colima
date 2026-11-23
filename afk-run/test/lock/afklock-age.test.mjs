import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync } from "node:fs";
import { hostname, tmpdir } from "node:os";
import { join } from "node:path";
import { acquireLock, lockAgeMs } from "../../src/afklock.mjs";
import { fixture, lockPath } from "./afklock-kit.mjs";

test("lockAgeMs: a vanished lock reads fresh (0), never stale", () => {
  const dir = mkdtempSync(join(tmpdir(), "afklock-age-"));
  try {
    assert.equal(lockAgeMs(join(dir, "nope")), 0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("lockAgeMs: a future-dated mtime reads a POSITIVE age — the absolute difference (M11 precedent, #231)", () => {
  const dir = mkdtempSync(join(tmpdir(), "afklock-age-"));
  try {
    const lock = join(dir, "future-lock");
    mkdirSync(lock);
    const aheadMs = 600_000;
    const future = new Date(Date.now() + aheadMs);
    utimesSync(lock, future, future);
    const age = lockAgeMs(lock);
    assert.ok(age > 0, `a future mtime must not read negative (the #231 bug — signed difference), got ${age}`);
    assert.ok(age <= aheadMs, `now only advances past the write, got ${age}`);
    assert.ok(age > aheadMs - 1_000, `the absolute age tracks the full skew, got ${age}`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a stale takeover leaves a note naming the previous holder, for the human", () => {
  const h = fixture();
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

test("a backward clock step (future-dated heartbeat) never pins a dead lock fresh — the next launch takes it over (#231)", () => {
  const h = fixture();
  try {
    const a = acquireLock({ lockDir: lockPath(h.dir), repoDir: h.dir, heartbeatMs: 60_000 });
    utimesSync(lockPath(h.dir), new Date(Date.now() + 600_000), new Date(Date.now() + 600_000));
    const b = acquireLock({ lockDir: lockPath(h.dir), repoDir: h.dir, staleMs: 30_000 });
    assert.equal(b.acquired, true, "skew past the staleness threshold is stale — takeover, not an eternal refusal");
    const note = JSON.parse(readFileSync(lockPath(h.dir) + ".stale-note.json", "utf8"));
    assert.equal(note.previousHolder.hostname, hostname());
    assert.ok(!Number.isNaN(Date.parse(note.previousHolder.started)));
    b.release();
    a.release();
  } finally {
    h.cleanup();
  }
});

test("small future skew (clock jitter under the threshold) still counts as held — the refusal reports a sane, non-negative age", () => {
  const h = fixture();
  try {
    const a = acquireLock({ lockDir: lockPath(h.dir), repoDir: h.dir, heartbeatMs: 60_000 });
    utimesSync(lockPath(h.dir), new Date(Date.now() + 2_000), new Date(Date.now() + 2_000));
    const b = acquireLock({ lockDir: lockPath(h.dir), repoDir: h.dir, staleMs: 30_000 });
    assert.equal(b.acquired, false, "a future offset inside the threshold is jitter, not staleness");
    assert.ok(b.ageMs >= 0, `the reported age never goes negative, got ${b.ageMs}`);
    assert.match(b.message, /held for 2s/, "the refusal renders the absolute age");
    assert.equal(existsSync(lockPath(h.dir) + ".stale-note.json"), false, "a refusal writes no note — the holder may be alive");
    a.release();
  } finally {
    h.cleanup();
  }
});

test("a live lock (fresh mtime) is NEVER taken over — the full-threshold contender refuses instead", () => {
  const h = fixture();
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
