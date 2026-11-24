import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { overlapWarnings, taskPaths } from "../src/overlap.mjs";
import { MANAGER_TOKEN_HEADER } from "../src/server-replies.mjs";
import { makeSteward, request, seedRecord } from "./server-fixture.mjs";

test("taskPaths pulls file and directory tokens out of a task", () => {
  assert.deepEqual(taskPaths("fix ./src/a/b.mjs and docs/ plus README.md and src/a/b.mjs"), ["src/a/b.mjs", "docs", "README.md"]);
  assert.deepEqual(taskPaths("no paths here"), []);
});

test("overlapWarnings names the in-flight run and the shared paths only", () => {
  const runs = mkdtempSync(join(tmpdir(), "overlap-"));
  seedRecord(runs, "m1", "running", { task: "manage src" });
  seedRecord(runs, "live1", "running", { task: "edit src/app/main.mjs" });
  seedRecord(runs, "done1", "done", { task: "edit src/app/main.mjs" });
  const hit = overlapWarnings(runs, "refactor src/app", { excludeId: "m1" });
  assert.equal(hit.length, 1);
  assert.equal(hit[0].runId, "live1");
  assert.deepEqual(hit[0].paths, ["src/app"]);
  assert.deepEqual(overlapWarnings(runs, "touch docs/x.md", { excludeId: "m1" }), []);
  assert.deepEqual(overlapWarnings(runs, "no paths"), []);
  assert.deepEqual(overlapWarnings(join(runs, "absent"), "touch src/x.mjs"), []);
});

test("the manager spawn route carries the warning without blocking", async () => {
  const runs = mkdtempSync(join(tmpdir(), "overlap-"));
  const steward = makeSteward({ runsDir: runs, mode: "hang" });
  const { port } = await steward.listen();
  seedRecord(runs, "m1", "running", { task: "manage" });
  seedRecord(runs, "live1", "running", { task: "edit src/app/main.mjs" });
  const headers = { "content-type": "application/json", [MANAGER_TOKEN_HEADER]: steward.managerToken };
  const spawn = (task) => request(port, "POST", "/api/vito/managers/m1/tasks", { headers, body: JSON.stringify({ task }), token: false });
  try {
    const overlapping = await spawn("change src/app/main.mjs");
    assert.equal(overlapping.status, 202);
    const body = JSON.parse(overlapping.text);
    assert.equal(body.warnings[0].runId, "live1");
    assert.deepEqual(body.warnings[0].paths, ["src/app/main.mjs"]);
  } finally {
    await steward.close();
  }
  const second = makeSteward({ runsDir: runs, mode: "hang" });
  const again = await second.listen();
  try {
    const res = await request(again.port, "POST", "/api/vito/managers/m1/tasks", { headers: { "content-type": "application/json", [MANAGER_TOKEN_HEADER]: second.managerToken }, body: JSON.stringify({ task: "change docs/x.md" }), token: false });
    assert.equal(res.status, 202);
    assert.equal(JSON.parse(res.text).warnings, undefined);
  } finally {
    await second.close();
  }
});
