import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { acquireLock, currentHead, formatDuration, readHolder, refusalMessage } from "../../src/afklock.mjs";
import { agedLock, AFTER_MS, CLOCK, CLOCK_MS, lockFixture, lockPath } from "./afklock-kit.mjs";
import { nonRepoDir } from "../../../harness/lib/nonrepodir.mjs";

test("release never deletes a lock that was stolen out from under its (stale) owner", () => {
  const h = lockFixture();
  try {
    const a = acquireLock({ lockDir: lockPath(h.dir), repoDir: h.dir, now: CLOCK });
    agedLock(h.dir, CLOCK_MS - 60_000);
    const b = acquireLock({ lockDir: lockPath(h.dir), repoDir: h.dir, now: new Date(AFTER_MS), staleMs: 30000 });
    assert.equal(b.acquired, true);
    a.release();
    assert.equal(existsSync(lockPath(h.dir)), true, "the new holder's lock survives the old owner's release");
    const successor = readHolder(lockPath(h.dir));
    assert.equal(successor.pid, b.holder.pid, "the surviving lock is still the successor's holder record");
    assert.equal(successor.started, b.holder.started, "the surviving holder's start stamp is untouched");
    assert.equal(existsSync(lockPath(h.dir) + ".stale-note.json"), true, "the takeover note survives too");
    const siblings = readdirSync(join(lockPath(h.dir), "..")).filter((n) => n.startsWith("afk.lock"));
    assert.deepEqual(siblings.sort(), ["afk.lock", "afk.lock.stale-note.json"], "the release take left no stray aside dir behind — it renamed the successor's lock back");
    b.release();
    assert.equal(existsSync(lockPath(h.dir)), false, "the restored lock still functions: the successor's own release removes it");
  } finally {
    h.cleanup();
  }
});

test("release after the lock dir already vanished is a silent no-op — no dir is recreated", () => {
  const h = lockFixture();
  try {
    const a = acquireLock({ lockDir: lockPath(h.dir), repoDir: h.dir });
    rmSync(lockPath(h.dir), { recursive: true, force: true });
    a.release();
    assert.equal(existsSync(lockPath(h.dir)), false);
    const siblings = readdirSync(join(lockPath(h.dir), "..")).filter((n) => n.startsWith("afk.lock"));
    assert.deepEqual(siblings, [], "a release of a vanished lock takes nothing and leaves nothing");
  } finally {
    h.cleanup();
  }
});

test("release with an unreadable holder record never deletes the dir — ownership unprovable, removal refused", () => {
  const h = lockFixture();
  try {
    const a = acquireLock({ lockDir: lockPath(h.dir), repoDir: h.dir });
    writeFileSync(join(lockPath(h.dir), "holder.json"), "{corrupt");
    a.release();
    assert.equal(existsSync(lockPath(h.dir)), true, "a holder the release cannot prove is its own is never removed");
    assert.equal(readHolder(lockPath(h.dir)), null);
  } finally {
    h.cleanup();
  }
});

test("currentHead reads the repo's HEAD; a non-repo reads empty (evidence, not a gate)", () => {
  const h = lockFixture();
  try {
    assert.equal(currentHead(h.dir), h.head);
    const bare = nonRepoDir("afklock-bare-");
    try {
      assert.equal(currentHead(bare), "");
    } finally {
      rmSync(bare, { recursive: true, force: true });
    }
  } finally {
    h.cleanup();
  }
});

test("formatDuration renders human ages for the refusal line", () => {
  assert.equal(formatDuration(0), "0s");
  assert.equal(formatDuration(42_000), "42s");
  assert.equal(formatDuration(90_000), "1m30s");
  assert.equal(formatDuration(3_600_000), "1h");
  assert.equal(formatDuration(7_260_000), "2h1m");
});

test("refusalMessage: an unreadable holder still refuses, with the held age", () => {
  const m = refusalMessage({ lockDir: "/repo/.sandcastle/afk.lock", holder: null, ageMs: 5000, staleMs: 30000 });
  assert.match(m, /AFK run refused/);
  assert.match(m, /holder is unreadable/);
  assert.match(m, /held for 5s/);
  assert.match(m, /wait for it to finish and re-run it/);
});
