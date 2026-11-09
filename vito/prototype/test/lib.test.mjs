import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  eventLine,
  mergeEvent,
  ownershipNote,
  resetKey,
  shouldStickToBottom,
  sortNewestFirst,
  statusClass,
  titleOf,
} from "../lib.mjs";

test("titleOf takes the first task line and caps it", () => {
  assert.equal(titleOf("watch the pumps\nsecond line"), "watch the pumps");
  assert.equal(titleOf("   spaced task   "), "spaced task");
  assert.equal(titleOf(undefined), "");
  const long = "x".repeat(120);
  const capped = titleOf(long, 80);
  assert.equal(capped.length, 80);
  assert.ok(capped.endsWith("…"));
  assert.equal(titleOf("short", 80), "short");
});

test("sortNewestFirst orders by createdAt then id, newest first, without mutating", () => {
  const rows = [
    { id: "b", createdAt: "2026-11-09T10:00:00Z" },
    { id: "c", createdAt: "2026-11-09T12:00:00Z" },
    { id: "a", createdAt: "2026-11-09T10:00:00Z" },
  ];
  const sorted = sortNewestFirst(rows);
  assert.deepEqual(sorted.map((r) => r.id), ["c", "b", "a"]);
  assert.deepEqual(rows.map((r) => r.id), ["b", "c", "a"]);
  assert.deepEqual(sortNewestFirst([{ id: "only" }]).map((r) => r.id), ["only"]);
});

test("mergeEvent appends only a strictly higher seq and carries the high-water mark", () => {
  assert.deepEqual(mergeEvent({ seq: 1 }, 0), { append: true, seenSeq: 1 });
  assert.deepEqual(mergeEvent({ seq: 3 }, 3), { append: false, seenSeq: 3 });
  assert.deepEqual(mergeEvent({ seq: 2 }, 5), { append: false, seenSeq: 5 });
  assert.deepEqual(mergeEvent({ seq: "7" }, 6), { append: true, seenSeq: 7 });
  assert.deepEqual(mergeEvent({ line: "no seq" }, 4), { append: false, seenSeq: 4 });
  assert.deepEqual(mergeEvent({}, 0), { append: false, seenSeq: 0 });
});

test("a replayed stream drops duplicates and out-of-order frames end to end", () => {
  const incoming = [{ seq: 1 }, { seq: 2 }, { seq: 2 }, { seq: 1 }, { seq: 3 }];
  let seenSeq = 0;
  const kept = [];
  for (const frame of incoming) {
    const next = mergeEvent(frame, seenSeq);
    if (!next.append) continue;
    seenSeq = next.seenSeq;
    kept.push(frame.seq);
  }
  assert.deepEqual(kept, [1, 2, 3]);
  assert.equal(seenSeq, 3);
});

test("resetKey changes when the selection changes, so the pane resets", () => {
  assert.notEqual(resetKey("run-a"), resetKey("run-b"));
  assert.equal(resetKey("run-a"), resetKey("run-a"));
  assert.equal(resetKey(null), "no-run");
});

test("statusClass names the known vocabulary and falls back for anything else", () => {
  assert.equal(statusClass("running"), "status status-running");
  assert.equal(statusClass("cancelled"), "status status-cancelled");
  for (const status of ["queued", "waiting", "review", "done", "failed"]) {
    assert.equal(statusClass(status), `status status-${status}`);
  }
  assert.equal(statusClass("mystery"), "status status-unknown");
  assert.equal(statusClass(undefined), "status status-unknown");
});

test("ownershipNote explains a non-terminal run this steward did not start", () => {
  assert.equal(ownershipNote({ controllable: true, status: "running" }), "");
  for (const status of ["done", "failed", "cancelled"]) {
    assert.equal(ownershipNote({ controllable: false, status }), "", `${status} is terminal, so nothing needs saying`);
  }
  for (const status of ["queued", "running", "waiting", "review"]) {
    assert.match(ownershipNote({ controllable: false, status }), /not owned by this steward/, `${status} needs the note`);
  }
  assert.match(ownershipNote({ controllable: false, status: "running" }), /no live child to cancel/);
});

test("eventLine renders a streamed line and falls back to the raw frame", () => {
  assert.equal(eventLine({ seq: 1, line: "hello" }), "hello");
  assert.equal(eventLine({ seq: 2, text: "no line field" }), JSON.stringify({ seq: 2, text: "no line field" }));
  assert.equal(eventLine(undefined), "{}");
});

test("shouldStickToBottom yields once the reader scrolls up", () => {
  assert.equal(shouldStickToBottom({ scrollHeight: 500, scrollTop: 300, clientHeight: 200 }), true);
  assert.equal(shouldStickToBottom({ scrollHeight: 500, scrollTop: 290, clientHeight: 200 }), true);
  assert.equal(shouldStickToBottom({ scrollHeight: 500, scrollTop: 100, clientHeight: 200 }), false);
});

test("app.js is the wiring half: it imports lib.mjs, calls /api/vito, and never renders fixtures", () => {
  const app = readFileSync(new URL("../app.js", import.meta.url), "utf8");
  assert.match(app, /from "\/lib\.mjs"/, "the page imports its pure helpers rather than re-deriving them");
  assert.match(app, /\/api\/vito\//, "the page speaks only the steward's own prefix");
  assert.ok(!/api\/v1|fixtures|stub\.mjs/.test(app), "no captured cezar data ever reaches this page");
  for (const helper of ["mergeEvent", "sortNewestFirst", "statusClass", "titleOf"]) {
    assert.ok(app.includes(helper), `app.js must route its ${helper} rule through lib.mjs`);
  }
});
