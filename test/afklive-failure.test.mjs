import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync } from "node:fs";
import { join } from "node:path";
import { BRANCH, LOGPATH, WALL } from "../harness/lib/afklivestub.mjs";
import { afkLiveHarness } from "../harness/lib/afkliveharness.mjs";
import { assertNoOrphanTail, count, keptCapture } from "../harness/lib/afkliveassert.mjs";

test("#186 e2e: sync-failure wall — the kept capture still carries the startup pair byte-identical (R3), rc preserved", () => {
  const h = afkLiveHarness({ exit: "1", wall: WALL });
  try {
    const r = h.run();
    assert.equal(r.status, 1, "the child's failure code must be preserved");
    const cap = keptCapture(h.dir);
    assert.ok(cap, "the capture must be kept on a sync failure (evidence)");
    assert.ok(cap.includes(`[Agent] Started on branch ${BRANCH}\n  tail -f ${LOGPATH}\n`), "the capture must keep the startup pair byte-identical — the tail only ever reads");
    assert.ok(!cap.includes("━"), "no banner may reach the raw capture");
    const log = h.afklog();
    assert.ok(log.includes("▶ ISSUE #186"), `the tail still decorated the run:\n${log}`);
    assert.ok(log.includes("sync failed"), "the run-end line must state the failed sync (#181)");
    assert.ok(r.stdout.includes("■ RUN END — sync failed"), "the sync-failed banner must echo to the console");
    assert.equal(count(log, "■ RUN END — sync failed"), 1, "the sync-failed banner appends to the log exactly once");
    assert.equal(readdirSync(join(h.dir, ".sandcastle", "logs")).filter((f) => /^afk-\d/.test(f)).length, 0, "a failed-sync run rotates nothing (#233 R4 — evidence stays in the log)");
  } finally {
    h.cleanup();
  }
});

test("#186 e2e: a drifted runner (no startup pair) degrades to the pre-#186 behavior — no banners, no hang, rc preserved", () => {
  const h = afkLiveHarness({ exit: "0", noPair: true });
  try {
    const r = h.run();
    assert.equal(r.status, 0, `the launcher must not hang or fail without the pair; stderr: ${r.stderr}`);
    const log = h.archive();
    assert.ok(!log.includes("▶ ITERATION"), "no tail was started — no banners may appear");
    assert.ok(!log.includes("raw run log:"), "no pair → no pointer line");
    assert.ok(log.includes("■ RUN END"), "the deterministic floor (run-end report) still appends");
    assert.ok(r.stdout.includes("■ RUN END"), "the report echoes to the console even without a tail");
    assert.equal(count(r.stdout, "■ RUN END"), 1, "the report echoes exactly once");
    assert.ok(!r.stdout.includes("◀ previous run archived to"), "the rotation pointer is log-only (#263)");
    assertNoOrphanTail();
  } finally {
    h.cleanup();
  }
});

test("#186 e2e: child failure without a wall — banners land, pointer names the log, rc 1 preserved", () => {
  const h = afkLiveHarness({ exit: "1" });
  try {
    const r = h.run();
    assert.equal(r.status, 1);
    const log = h.afklog();
    assert.ok(log.includes("✓ ISSUE #186 : live banners reach the human log (tracker)"), `banners land even on a failed run:\n${log}`);
    assert.ok(log.includes(`raw run log: tail -F ${LOGPATH}`));
    assert.ok(r.stdout.includes("▶ ISSUE #186 : live banners reach the human log (tracker)"));
    assert.equal(count(r.stdout, "■ RUN END"), 1, "the report echoes exactly once on the failed path");
    assert.ok(!r.stdout.includes("◀ previous run archived to"), "a failed run rotates nothing — no pointer anywhere");
    assert.ok(r.stdout.includes("AFK run finished — exit 1 (details: .sandcastle/logs/afk.log)"), "the one-line finish signal closes a failed run (#263 — the old warn line's replacement)");
    assert.equal(readdirSync(join(h.dir, ".sandcastle", "logs")).filter((f) => /^afk-\d/.test(f)).length, 0, "a failed run rotates nothing (#233 R4 — evidence stays in the log)");
    assertNoOrphanTail();
  } finally {
    h.cleanup();
  }
});

