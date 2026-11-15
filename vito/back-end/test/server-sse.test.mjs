import { test } from "node:test";
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { makeSteward, request, seedEvents, seedRecord, sseCollect } from "./server-fixture.mjs";

test("SSE replays the tail, streams live events, and resumes from Last-Event-ID", async () => {
  const steward = makeSteward();
  const { port } = await steward.listen();
  const runsDir = steward.config.runsDir;
  const id = "20261109-120000-ev01";
  try {
    seedRecord(runsDir, id, "running");
    seedEvents(runsDir, id, [1, 2, 3]);
    const first = await sseCollect(port, `/api/vito/runs/${id}/events`, { durationMs: 600 });
    assert.match(first, /^id: 1\ndata: /);
    for (const seq of [1, 2, 3]) {
      assert.ok(first.includes(`id: ${seq}\ndata: {"seq":${seq},"line":"event ${seq}"}\n\n`));
    }
    const resumed = await sseCollect(port, `/api/vito/runs/${id}/events`, {
      headers: { "last-event-id": "2" },
      durationMs: 300,
    });
    assert.ok(resumed.includes("id: 3"));
    assert.ok(!resumed.includes("id: 2"));
    const queried = await sseCollect(port, `/api/vito/runs/${id}/events?lastEventId=1`, { durationMs: 300 });
    assert.ok(queried.includes("id: 2"));
    assert.ok(!queried.includes("id: 1"));

    const live = sseCollect(port, `/api/vito/runs/${id}/events`, { durationMs: 900 });
    await new Promise((r) => setTimeout(r, 150));
    writeFileSync(join(runsDir, id, "events.ndjson"), `{"seq":1,"line":"event 1"}\n{"seq":2,"line":"event 2"}\n{"seq":3,"line":"event 3"}\n{"seq":4,"line":"event 4"}\n`);
    const liveText = await live;
    assert.ok(liveText.includes("id: 4"));
  } finally {
    await steward.close();
  }
});

test("SSE closes with a status frame when the record reaches a terminal state", async () => {
  const steward = makeSteward();
  const { port } = await steward.listen();
  const runsDir = steward.config.runsDir;
  const id = "20261109-120000-ev02";
  try {
    seedRecord(runsDir, id, "running");
    seedEvents(runsDir, id, [1]);
    const collection = sseCollect(port, `/api/vito/runs/${id}/events`, {
      until: (text) => text.includes("event: status"),
    });
    setTimeout(() => {
      seedRecord(runsDir, id, "done", { closedAt: "2026-11-09T12:00:05Z", exitReason: "pi exited 0" });
    }, 100);
    const text = await collection;
    assert.ok(text.includes(`event: status\ndata: {"status":"done"}\n\n`));
  } finally {
    await steward.close();
  }
});

test("SSE rejects unknown runs with 404 JSON, not a stream", async () => {
  const steward = makeSteward();
  const { port } = await steward.listen();
  try {
    const res = await request(port, "GET", "/api/vito/runs/20261109-000000-nope/events");
    assert.equal(res.status, 404);
    assert.match(JSON.parse(res.text).error, /unknown run/);
  } finally {
    await steward.close();
  }
});
