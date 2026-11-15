/**
 * Seam: vito/back-end/README.md (## Interface) ↔ vito/back-end/src/server.mjs.
 * The steward's route table is a published contract: the cockpit's /api/v1
 * adapter and the internal /api/vito table both live in this pin, which derives
 * both directions — every row in the README's Interface table is a route the
 * router answers with that method, and every route the router answers appears
 * in the table — so a new surface without a documented row, or a row whose
 * method the router refuses, fails here rather than in a browser.
 */
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { ROWS, assertRowServed, concrete, liveShapes, request, shape, startPinnedSteward } from "./routes-fixture.mjs";

let steward;
let bound;

before(async () => {
  ({ steward, bound } = await startPinnedSteward());
});

after(async () => {
  if (steward) await steward.close();
});

ROWS.forEach((row) => {
  test(`the documented row ${row.method} ${row.path} is a route the router answers`, async () => {
    const response = await request(bound.port, row.method, concrete(row.path), row.method === "POST" && !row.path.includes("/cancel") ? "{}" : undefined);
    assertRowServed(response, row);
  });
});

test("every route the router answers appears in the Interface table — a new surface without a row fails here", () => {
  const documented = new Set(ROWS.map((row) => shape(row.path)));
  const live = liveShapes();
  for (const route of live) {
    assert.ok(documented.has(route), `vito/back-end/src/server.mjs serves ${route}, which vito/back-end/README.md's Interface table never documents`);
  }
  for (const route of documented) {
    assert.ok(live.has(route), `vito/back-end/README.md documents ${route}, which vito/back-end/src/server.mjs never routes`);
  }
});
