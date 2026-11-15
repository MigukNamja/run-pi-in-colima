import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { ROWS, RUN_ID, concrete, documentedKeys, documentedRow, request, startPinnedSteward } from "./routes-fixture.mjs";

let steward;
let bound;

before(async () => {
  ({ steward, bound } = await startPinnedSteward());
});

after(async () => {
  if (steward) await steward.close();
});

test("the health row's keys reach the response", async () => {
  const row = documentedRow("/api/vito/health");
  const response = await request(bound.port, row.method, concrete(row.path));
  const parsed = JSON.parse(response.body);
  const promised = documentedKeys(row.behaviour);
  assert.deepEqual(promised, ["ok", "runsDir", "steward", "activeRunId"], `the health row's behaviour cell must read as the keys it promises: ${row.behaviour}`);
  for (const key of promised) assert.ok(key in parsed, `the health row promises "${key}" and the response omits it: ${response.body}`);
});

test("the runs row answers projected rows for the seeded record", async () => {
  const row = documentedRow("/api/vito/runs");
  const response = await request(bound.port, row.method, concrete(row.path));
  const parsed = JSON.parse(response.body);
  assert.ok(Array.isArray(parsed) && parsed.some((run) => run.id === RUN_ID), "the runs row promises projected rows for every record");
});

ROWS.forEach((row) => {
  test(`${row.path} documents only ${row.method}, so PUT must be refused`, async () => {
    const wrong = "PUT";
    const response = await request(bound.port, wrong, concrete(row.path));
    assert.equal(response.status, 405, `${row.path} documents only ${row.method}, so ${wrong} must be 405, got ${response.status}: ${response.body}`);
  });
});
