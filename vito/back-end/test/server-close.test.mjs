import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { makeSteward, request, seedEvents, seedRecord, sseCollect, waitFor } from "./server-fixture.mjs";

test("close ends streams, kills the live child and shuts the listener down", async () => {
  const steward = makeSteward({ mode: "hang" });
  const { port } = await steward.listen();
  const runsDir = steward.config.runsDir;
  const id = "20261109-120000-ev03";
  seedRecord(runsDir, id, "running");
  seedEvents(runsDir, id, [1]);
  try {
    const stream = sseCollect(port, `/api/vito/runs/${id}/events`, { durationMs: 10000 });
    const started = await request(port, "POST", "/api/vito/runs", {
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ task: "will be killed at shutdown" }),
    });
    const childId = JSON.parse(started.text).id;
    await waitFor(() => existsSync(join(runsDir, childId, "record.json")), "the child record");
    await steward.close();
    const streamText = await stream;
    assert.ok(streamText.length > 0);
    await waitFor(() => steward.supervisor.activeRunId === null, "the child to be killed");
    await assert.rejects(() => request(port, "GET", "/api/vito/health"));
  } finally {
    await steward.close();
  }
});
