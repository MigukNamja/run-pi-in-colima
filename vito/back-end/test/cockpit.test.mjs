import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createCockpit, loadFixtureTable } from "../src/cockpit.mjs";
import { REAL_FIXTURES, ROOT, fakeWritable, get, listen, makeSteward, stubSupervisor } from "./cockpit-fixture.mjs";

test("#516 allowlisted fixtures are served byte-identically, at the captured status", async () => {
  const steward = makeSteward();
  try {
    const base = await listen(steward);
    const table = loadFixtureTable(REAL_FIXTURES);
    const expected = new Map([...table].map(([key, row]) => [key, readFileSync(row.abs)]));
    for (const [key, row] of table) {
      const path = `/api/v1${key.slice("GET ".length)}`;
      const direct = await get(base, path);
      assert.equal(direct.status, row.status, `${path} must answer the captured status`);
      assert.ok(direct.raw.equals(expected.get(key)), `${path} must be byte-identical to ${row.file}`);
      assert.equal(direct.headers.get("content-type"), "application/json");
    }
  } finally {
    await steward.close();
  }
});

test("#516 createCockpit shares the steward's stream set so a close reaps idle SSE handlers", async () => {
  const streams = new Set();
  const cockpit = createCockpit({
    config: { repoRoot: ROOT, fixturesDir: REAL_FIXTURES },
    supervisor: stubSupervisor(),
    streams,
    unmatchedLog: null,
  });
  assert.equal(streams.size, 0);
  const fakeRes = fakeWritable();
  await cockpit.request({ method: "GET" }, fakeRes, new URL("http://127.0.0.1/api/v1/events"));
  assert.equal(streams.size, 1, "the SSE handler registers its cleanup on the shared set");
  await [...streams][0]();
  assert.equal(streams.size, 0);
});
