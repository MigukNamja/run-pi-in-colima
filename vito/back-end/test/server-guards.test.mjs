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
    const foreign = await request(port, "POST", "/api/vito/runs", {
      headers: { "content-type": "application/json", origin: "https://evil.example" },
      body: JSON.stringify({ task: "x" }),
    });
    assert.equal(foreign.status, 403);
    const noOrigin = await request(port, "POST", "/api/vito/runs", {
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ task: "x" }),
    });
    assert.notEqual(noOrigin.status, 403);
  } finally {
    await steward.close();
  }
});

test("every mutation needs the per-boot token; the token is served to loopback GETs only", async () => {
  const steward = makeSteward();
  const { port } = await steward.listen();
  try {
    const body = JSON.stringify({ task: "x" });
    const headers = { "content-type": "application/json" };
    for (const [method, path] of [["POST", "/api/vito/runs"], ["PATCH", "/api/vito/runs"], ["DELETE", "/api/vito/runs"], ["POST", "/api/v1/p/workspace/runs"]]) {
      const sent = method === "DELETE" ? undefined : body;
      const missing = await request(port, method, path, { headers, body: sent, token: false });
      assert.equal(missing.status, 403, `${method} ${path} without a token`);
      const wrong = await request(port, method, path, { headers: { ...headers, "x-vito-token": "nope" }, body: sent, token: false });
      assert.equal(wrong.status, 403, `${method} ${path} with a wrong token`);
    }
    const foreignWithToken = await request(port, "POST", "/api/vito/runs", {
      headers: { ...headers, origin: "https://evil.example", "x-vito-token": steward.token },
      body,
      token: false,
    });
    assert.equal(foreignWithToken.status, 403);
    const served = await request(port, "GET", "/api/vito/token");
    assert.equal(JSON.parse(served.text).token, steward.token);
    const foreignRead = await request(port, "GET", "/api/vito/token", { headers: { origin: "https://evil.example" } });
    assert.equal(foreignRead.status, 403);
    const hostile = await request(port, "GET", "/api/vito/token", { headers: { host: "intranet.example:4400" } });
    assert.equal(hostile.status, 403);
    const ok = await request(port, "POST", "/api/vito/runs", { headers: { ...headers, "x-vito-token": steward.token }, body, token: false });
    assert.notEqual(ok.status, 403);
  } finally {
    await steward.close();
  }
});
