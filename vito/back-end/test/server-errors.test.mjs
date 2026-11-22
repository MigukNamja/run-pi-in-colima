import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { makeSteward, request, seedRecord, waitFor } from "./server-fixture.mjs";

test("POST /runs validates the body", async () => {
  const steward = makeSteward();
  const { port } = await steward.listen();
  try {
    const empty = await request(port, "POST", "/api/vito/runs", { body: JSON.stringify({ task: "  " }) });
    assert.equal(empty.status, 400);
    const notJson = await request(port, "POST", "/api/vito/runs", { body: "not json" });
    assert.equal(notJson.status, 400);
    const noTask = await request(port, "POST", "/api/vito/runs", { body: "{}" });
    assert.equal(noTask.status, 400);
    const huge = await request(port, "POST", "/api/vito/runs", { body: JSON.stringify({ task: "x".repeat(70 * 1024) }) });
    assert.equal(huge.status, 413);
    const badModel = await request(port, "POST", "/api/vito/runs", { body: JSON.stringify({ task: "t", model: 7 }) });
    assert.equal(badModel.status, 400);
    const badBase = await request(port, "POST", "/api/vito/runs", { body: JSON.stringify({ task: "t", base: "" }) });
    assert.equal(badBase.status, 400);
    const badAttachments = await request(port, "POST", "/api/vito/runs", { body: JSON.stringify({ task: "t", attachments: "a.png" }) });
    assert.equal(badAttachments.status, 400);
    const badAttachmentItem = await request(port, "POST", "/api/vito/runs", { body: JSON.stringify({ task: "t", attachments: ["ok.png", 5] }) });
    assert.equal(badAttachmentItem.status, 400);
  } finally {
    await steward.close();
  }
});

test("unknown runs, wrong methods and corrupt records fail loudly", async () => {
  const steward = makeSteward();
  const { port } = await steward.listen();
  const runsDir = steward.config.runsDir;
  try {
    assert.equal((await request(port, "GET", "/api/vito/runs/20261109-000000-nope")).status, 404);
    assert.equal((await request(port, "GET", "/api/vito/runs/20261109-000000-nope/cancel")).status, 404);
    assert.equal((await request(port, "POST", "/api/vito/runs/20261109-000000-nope/cancel")).status, 404);
    assert.equal((await request(port, "DELETE", "/api/vito/runs")).status, 405);
    assert.equal((await request(port, "PUT", "/api/vito/health")).status, 405);
    assert.equal((await request(port, "GET", "/api/vito/nonsense")).status, 404);
    seedRecord(runsDir, "20261109-000000-gone", "done");
    const unowned = await request(port, "POST", "/api/vito/runs/20261109-000000-gone/cancel");
    assert.equal(unowned.status, 409);
    assert.match(JSON.parse(unowned.text).error, /not a child of this steward/);
    mkdirSync(join(runsDir, "corrupt"), { recursive: true });
    writeFileSync(join(runsDir, "corrupt", "record.json"), "{");
    const corrupt = await request(port, "GET", "/api/vito/runs/corrupt");
    assert.equal(corrupt.status, 500);
    assert.match(JSON.parse(corrupt.text).error, /corrupt\/record\.json/);
    const corruptList = await request(port, "GET", "/api/vito/runs");
    assert.equal(corruptList.status, 500);
  } finally {
    await steward.close();
  }
});

test("a child that dies before writing a record surfaces its stderr once", async () => {
  const steward = makeSteward({ mode: "fail" });
  const { port } = await steward.listen();
  try {
    const started = await request(port, "POST", "/api/vito/runs", {
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ task: "doomed" }),
    });
    const id = JSON.parse(started.text).id;
    await waitFor(() => steward.supervisor.activeRunId === null, "the child to die");
    const detail = await request(port, "GET", `/api/vito/runs/${id}`);
    assert.equal(detail.status, 200);
    const row = JSON.parse(detail.text);
    assert.equal(row.status, "failed");
    assert.match(row.exitReason, /orchestrator exploded/);
  } finally {
    await steward.close();
  }
});
