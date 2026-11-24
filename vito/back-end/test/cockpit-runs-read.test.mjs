import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { get, listen, makeSteward, seedRun, stewardWithRuns } from "./cockpit-fixture.mjs";

test("#516 a failed run carries its exitReason as error; a queued one has no startedAt", async () => {
  const { runs, steward } = await stewardWithRuns();
  try {
    seedRun(runs, "20261109-102020-def456", {
      id: "20261109-102020-def456",
      status: "failed",
      task: "explode on purpose",
      createdAt: "2026-11-09T10:20:20.000Z",
      closedAt: "2026-11-09T10:21:00.000Z",
      exitReason: "boom: orchestrator exploded",
    });
    const base = await listen(steward);
    const res = await get(base, "/api/v1/runs/20261109-102020-def456");
    assert.equal(res.status, 200);
    const body = JSON.parse(res.text);
    assert.equal(body.status, "failed");
    assert.equal(body.error, "boom: orchestrator exploded");
    assert.equal(body.finishedAt, "2026-11-09T10:21:00.000Z");
    assert.equal(body.startedAt, undefined);
    assert.equal(body.worktreePath, undefined);
  } finally {
    await steward.close();
    rmSync(runs, { recursive: true, force: true });
  }
});

test("#516 a missing run id answers the contract's 404 body — including the composer's /runs/new probe", async () => {
  const steward = makeSteward();
  try {
    const base = await listen(steward);
    for (const probe of ["/api/v1/runs/20261109-000000-nothere", "/api/v1/p/workspace/runs/20261109-000000-nothere", "/api/v1/runs/new", "/api/v1/runs/..%2Fetc"] ) {
      const res = await get(base, probe);
      assert.equal(res.status, 404, probe);
      assert.equal(res.text, JSON.stringify({ error: "not found" }), `${probe} answers the recorded missing-run body`);
    }
  } finally {
    await steward.close();
  }
});

test("#516 a corrupt run record fails loud with 500, not a fixture", async () => {
  const { runs, steward } = await stewardWithRuns();
  try {
    mkdirSync(join(runs, "20261109-103030-ghi789"), { recursive: true });
    writeFileSync(join(runs, "20261109-103030-ghi789", "record.json"), "{not json");
    const base = await listen(steward);
    const res = await get(base, "/api/v1/runs/20261109-103030-ghi789");
    assert.equal(res.status, 500);
    assert.match(JSON.parse(res.text).error, /run record is not valid JSON/);
  } finally {
    await steward.close();
    rmSync(runs, { recursive: true, force: true });
  }
});

test("#1034 GET /runs lists every stored run newest first, project-scoped or not, and the runs-index mirrors it", async () => {
  const { runs, steward } = await stewardWithRuns();
  try {
    seedRun(runs, "20261109-100000-aaaaaa", { id: "20261109-100000-aaaaaa", status: "running", task: "first run", createdAt: "2026-11-09T10:00:00.000Z" });
    seedRun(runs, "20261109-100100-bbbbbb", { id: "20261109-100100-bbbbbb", status: "running", task: "second run", createdAt: "2026-11-09T10:01:00.000Z" });
    const base = await listen(steward);
    for (const path of ["/api/v1/runs", "/api/v1/p/default/runs", "/api/v1/p/workspace/runs"]) {
      const res = await get(base, path);
      assert.equal(res.status, 200, path);
      const ids = JSON.parse(res.text).filter((r) => r.task.endsWith("run")).map((r) => r.id);
      assert.deepEqual(ids, ["20261109-100100-bbbbbb", "20261109-100000-aaaaaa"], path);
    }
    const index = JSON.parse((await get(base, "/api/v1/workspace/runs-index")).text);
    assert.deepEqual(index.runs.map((r) => r.id).slice(0, 2), ["20261109-100100-bbbbbb", "20261109-100000-aaaaaa"]);
    assert.equal(index.runs[0].projectId, "default");
  } finally {
    await steward.close();
    rmSync(runs, { recursive: true, force: true });
  }
});

test("#1034 with no stored run, GET /p/default/runs answers an empty list rather than 404", async () => {
  const steward = makeSteward();
  try {
    const base = await listen(steward);
    const res = await get(base, "/api/v1/p/default/runs");
    assert.equal(res.status, 200);
    assert.equal(res.text, "[]");
  } finally {
    await steward.close();
  }
});
