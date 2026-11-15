import { test } from "node:test";
import assert from "node:assert/strict";
import { get, listen, makeSteward } from "./cockpit-fixture.mjs";

test("#520 POST /api/v1/p/:projectId/runs starts a run and answers the id; a body without a task still refuses", async () => {
  const steward = makeSteward();
  try {
    const base = await listen(steward);
    const valid = await get(base, "/api/v1/p/workspace/runs", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ task: "do the thing" }) });
    assert.equal(valid.status, 201);
    assert.deepEqual(JSON.parse(valid.text), { id: "20261109-090909-stub1" });
    const unscoped = await get(base, "/api/v1/runs", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ task: "x" }) });
    assert.equal(unscoped.status, 201);
    const noTask = await get(base, "/api/v1/p/workspace/runs", { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
    assert.equal(noTask.status, 400);
    assert.match(JSON.parse(noTask.text).error, /task is required/);
    const garbage = await get(base, "/api/v1/runs", { method: "POST", headers: { "content-type": "application/json" }, body: "not json" });
    assert.equal(garbage.status, 400);
    assert.match(JSON.parse(garbage.text).error, /task is required/);
  } finally {
    await steward.close();
  }
});

test("#516 the guards fire before the table: a cross-origin mutation is 403, a proxied loopback one is not", async () => {
  const steward = makeSteward();
  try {
    const base = await listen(steward);
    const evil = await get(base, "/api/v1/p/workspace/runs", { method: "POST", headers: { origin: "http://evil.example", "content-type": "application/json" }, body: "{}" });
    assert.equal(evil.status, 403);
    assert.match(JSON.parse(evil.text).error, /origin 'http:\/\/evil\.example' is not allowed/);
    const loopback = await get(base, "/api/v1/p/workspace/runs", { method: "POST", headers: { origin: "http://localhost:5173", "content-type": "application/json" }, body: JSON.stringify({ task: "x" }) });
    assert.equal(loopback.status, 201, "a loopback origin passes the guard and reaches the run start");
    assert.equal(JSON.parse(loopback.text).id, "20261109-090909-stub1");
  } finally {
    await steward.close();
  }
});
