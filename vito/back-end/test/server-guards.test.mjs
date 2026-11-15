import { test } from "node:test";
import assert from "node:assert/strict";
import { makeSteward, request } from "./server-fixture.mjs";

test("foreign Host headers and cross-origin mutations get 403", async () => {
  const steward = makeSteward();
  const { port } = await steward.listen();
  try {
    const hostile = await request(port, "GET", "/api/vito/health", { headers: { host: "intranet.example:4400" } });
    assert.equal(hostile.status, 403);
    const mutation = await request(port, "POST", "/api/vito/runs", {
      headers: { "content-type": "application/json", origin: "https://evil.example" },
      body: JSON.stringify({ task: "x" }),
    });
    assert.equal(mutation.status, 403);
    const noOrigin = await request(port, "POST", "/api/vito/runs", {
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ task: "x" }),
    });
    assert.notEqual(noOrigin.status, 403);
  } finally {
    await steward.close();
  }
});
