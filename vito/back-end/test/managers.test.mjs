import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { makeSteward, request, seedRecord, waitFor } from "./server-fixture.mjs";
import { MANAGER_TOKEN_HEADER } from "../src/server-replies.mjs";
import { withToken } from "./token-header.mjs";

const JSON_HEADERS = { "content-type": "application/json" };

function asManager(steward, extra = {}) {
  return { ...JSON_HEADERS, [MANAGER_TOKEN_HEADER]: steward.managerToken, ...extra };
}

function post(port, steward, action, body, headers = asManager(steward)) {
  return request(port, "POST", `/api/vito/managers/m1/${action}`, { headers, body: JSON.stringify(body), token: false });
}

test("manager token starts, steers, cancels and retries runs", async () => {
  const runs = mkdtempSync(join(tmpdir(), "managers-"));
  const steward = makeSteward({ runsDir: runs, mode: "hang" });
  const { port } = await steward.listen();
  seedRecord(runs, "m1", "running");
  seedRecord(runs, "live1", "running");
  seedRecord(runs, "bad1", "failed", { task: "redo me", request: { model: "m", base: "main" } });
  try {
    const started = await post(port, steward, "tasks", { task: "do it" });
    assert.equal(started.status, 202);
    const id = JSON.parse(started.text).id;
    await waitFor(() => existsSync(join(runs, id, "argv.json")), "child start");

    const steered = await post(port, steward, "task-message", { taskId: "live1", message: "go left" });
    assert.equal(steered.status, 202);
    assert.match(readFileSync(join(runs, "live1", "steer.ndjson"), "utf8"), /go left/);
    assert.equal((await post(port, steward, "task-message", { taskId: "bad1", message: "x" })).status, 409);
    assert.equal((await post(port, steward, "task-message", { taskId: "nope", message: "x" })).status, 404);

    assert.equal((await post(port, steward, "task-cancel", { taskId: id })).status, 202);

    const retried = await post(port, steward, "task-retry", { taskId: "bad1" });
    assert.equal(retried.status, 202);
    assert.equal(JSON.parse(retried.text).retryOf, "bad1");
    assert.equal((await post(port, steward, "task-retry", { taskId: "live1" })).status, 409);

    const action = await post(port, steward, "actions", { body: { do: "x" }, idempotencyKey: "a" });
    assert.equal(action.status, 201);
    assert.equal((await post(port, steward, "tasks", {})).status, 400);
  } finally {
    await steward.close();
  }
});

test("manager token is refused on decision and elsewhere; browser token still works", async () => {
  const runs = mkdtempSync(join(tmpdir(), "managers-"));
  const steward = makeSteward({ runsDir: runs });
  const { port } = await steward.listen();
  seedRecord(runs, "m1", "running");
  try {
    assert.equal((await post(port, steward, "decision", {})).status, 403);
    const elsewhere = await request(port, "POST", "/api/vito/runs", { headers: asManager(steward), body: JSON.stringify({ task: "t" }), token: false });
    assert.equal(elsewhere.status, 403);
    const browser = await withToken(`http://127.0.0.1:${port}`, JSON_HEADERS);
    assert.notEqual((await post(port, steward, "decision", {}, browser)).status, 403);
    assert.equal((await post(port, steward, "tasks", { task: "t" }, { ...asManager(steward), [MANAGER_TOKEN_HEADER]: "wrong" })).status, 403);
    assert.equal((await post(port, steward, "tasks", { task: "t" }, asManager(steward, { origin: "http://evil.example" }))).status, 403);
    assert.equal((await post(port, steward, "tasks", { task: "t" }, asManager(steward, { host: "evil.example" }))).status, 403);
  } finally {
    await steward.close();
  }
});

test("manager routes reject unknown managers, non-object bodies and bad optional fields", async () => {
  const runs = mkdtempSync(join(tmpdir(), "managers-"));
  const steward = makeSteward({ runsDir: runs, mode: "hang" });
  const { port } = await steward.listen();
  seedRecord(runs, "m1", "running");
  try {
    const ghost = await request(port, "POST", "/api/vito/managers/ghost/tasks", { headers: asManager(steward), body: "{}", token: false });
    assert.equal(ghost.status, 404);
    assert.equal((await post(port, steward, "tasks", [1])).status, 400);
    assert.equal((await post(port, steward, "tasks", { task: "t", model: "" })).status, 400);
    const ok = await post(port, steward, "tasks", { task: "t", model: "m", base: "main" });
    assert.equal(ok.status, 202);
  } finally {
    await steward.close();
  }
});

test("manager routes refuse a non-object body, an unknown manager, and pass optional fields", async () => {
  const runs = mkdtempSync(join(tmpdir(), "managers-"));
  const steward = makeSteward({ runsDir: runs, mode: "hang" });
  const { port } = await steward.listen();
  seedRecord(runs, "m1", "running");
  try {
    assert.equal((await post(port, steward, "tasks", [1])).status, 400);
    assert.equal((await post(port, steward, "tasks", { task: "t", model: "", })).status, 400);
    const ok = await post(port, steward, "tasks", { task: "t", model: "m", base: "main" });
    assert.equal(ok.status, 202);
    const missing = await request(port, "POST", "/api/vito/managers/ghost/tasks", { headers: asManager(steward), body: "{}", token: false });
    assert.equal(missing.status, 404);
  } finally {
    await steward.close();
  }
});
