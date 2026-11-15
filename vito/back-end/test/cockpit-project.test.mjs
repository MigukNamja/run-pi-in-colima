import { test } from "node:test";
import assert from "node:assert/strict";
import { rmSync } from "node:fs";
import { PROJECTION_ID, get, listen, stewardWithProjectedRun, withProjectedRun } from "./cockpit-fixture.mjs";

test("#516 GET /api/v1/runs/:id projects the recorded identity onto the cockpit shape", () => {
  return withProjectedRun((body) => {
    assert.equal(body.id, PROJECTION_ID);
    assert.equal(body.title, "ship the cockpit");
    assert.equal(body.task, "ship the cockpit\nsecond line");
    assert.equal(body.workflow, "direct");
    assert.equal(body.runner, "pi");
    assert.equal(body.status, "running");
  });
});

test("#516 GET /api/v1/runs/:id projects model, baseBranch, container and taskImages", () => {
  return withProjectedRun((body) => {
    assert.equal(body.model, "greenpt/glm-5.3-flash");
    assert.equal(body.baseBranch, "main");
    assert.deepEqual(body.container, { name: "vito-20261109-101010-abc123" });
    assert.deepEqual(body.taskImages, ["shot.png"]);
  });
});

test("#516 GET /api/v1/runs/:id projects the recorded timestamps", () => {
  return withProjectedRun((body) => {
    assert.equal(body.createdAt, "2026-11-09T10:10:10.000Z");
    assert.equal(body.startedAt, "2026-11-09T10:10:11.000Z");
    assert.equal(body.closedAt, undefined);
    assert.equal(body.finishedAt, undefined, "an open run has no finishedAt");
  });
});

test("#516 GET /api/v1/runs/:id defaults an open run's counters and collections", () => {
  return withProjectedRun((body) => {
    assert.equal(body.tokensUsed, 0);
    assert.equal(body.archived, false);
    assert.equal(body.error, undefined, "an open run carries no error");
    assert.deepEqual(body.steps, []);
  });
});

test("#516 GET /api/v1/runs/:id projects branch and worktreePath", () => {
  return withProjectedRun((body) => {
    assert.equal(body.branch, "vito/20261109-101010-abc123");
    assert.equal(body.worktreePath, "/tmp/vito-worktrees/20261109-101010-abc123");
  });
});

test("#516 the scoped run form answers the same projection", async () => {
  const { runs, steward } = await stewardWithProjectedRun();
  try {
    const base = await listen(steward);
    const unscoped = await get(base, `/api/v1/runs/${PROJECTION_ID}`);
    assert.equal(unscoped.status, 200);
    const scoped = await get(base, `/api/v1/p/workspace/runs/${PROJECTION_ID}`);
    assert.equal(scoped.status, 200);
    assert.deepEqual(JSON.parse(scoped.text), JSON.parse(unscoped.text), "the scoped form answers the same projection");
  } finally {
    await steward.close();
    rmSync(runs, { recursive: true, force: true });
  }
});
