import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { stewardConfig } from "../src/server.mjs";
import { makeSteward, request } from "./server-fixture.mjs";

test("stewardConfig derives the loopback shape from env and options", () => {
  const config = stewardConfig({ repoRoot: "/rt", port: 4401 });
  assert.equal(config.host, "127.0.0.1");
  assert.equal(config.port, 4401);
  assert.equal(config.runsDir, join("/rt", "vito", "orchestrator", ".runs"));
  assert.equal(config.spawnOnePath, join("/rt", "vito", "back-end", "src", "runner", "run-one.mjs"));
});

test("health answers on loopback with steward metadata", async () => {
  const steward = makeSteward();
  const { port } = await steward.listen();
  try {
    const res = await request(port, "GET", "/api/vito/health");
    assert.equal(res.status, 200);
    const body = JSON.parse(res.text);
    assert.equal(body.ok, true);
    assert.equal(body.steward.pid, process.pid);
    assert.equal(body.activeRunId, null);
    assert.ok(body.runsDir.endsWith(join("vito", "orchestrator", ".runs")) || existsSync(body.runsDir));
    assert.ok(body.steward.since);
    assert.equal(res.headers["access-control-allow-origin"], undefined);
  } finally {
    await steward.close();
  }
});

test("the root is not a page: a one-line 404 JSON points at the cockpit", async () => {
  const steward = makeSteward();
  const { port } = await steward.listen();
  try {
    const root = await request(port, "GET", "/");
    assert.equal(root.status, 404);
    assert.match(String(root.headers["content-type"]), /^application\/json/);
    assert.equal(root.text.split("\n").length, 1, "the answer is one line, not a page");
    assert.match(JSON.parse(root.text).error, /127\.0\.0\.1:5173/);
    const stray = await request(port, "GET", "/index.html");
    assert.equal(stray.status, 404);
    assert.match(String(stray.headers["content-type"]), /^application\/json/);
  } finally {
    await steward.close();
  }
});
