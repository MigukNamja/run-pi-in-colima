import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { missingModelsMessage } from "../src/supervisor.mjs";
import { makeSteward, request, waitFor } from "./server-fixture.mjs";

test("POST /runs spawns one child, projects it, and queues a fourth", async () => {
  const steward = makeSteward({ mode: "hang" });
  const { port } = await steward.listen();
  try {
    const started = await request(port, "POST", "/api/vito/runs", {
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ task: "watch the pumps\nsecond line" }),
    });
    assert.equal(started.status, 202);
    const id = JSON.parse(started.text).id;
    assert.equal(steward.supervisor.activeRunId, id);

    const queuedIds = [];
    for (const task of ["two", "three", "four"]) {
      const next = await request(port, "POST", "/api/vito/runs", {
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ task }),
      });
      assert.equal(next.status, 202);
      queuedIds.push(JSON.parse(next.text).id);
    }
    assert.deepEqual(steward.supervisor.queuedRunIds, [queuedIds[2]]);
    const rows = JSON.parse((await request(port, "GET", "/api/vito/runs")).text);
    const fourth = rows.find((row) => row.id === queuedIds[2]);
    assert.equal(fourth.status, "queued");
    assert.equal(fourth.queuePosition, 1);

    await waitFor(async () => {
      const res = await request(port, "GET", `/api/vito/runs/${id}`);
      return res.status === 200 && JSON.parse(res.text).status === "running";
    }, "the run record to become readable");
    const detail = JSON.parse((await request(port, "GET", `/api/vito/runs/${id}`)).text);
    assert.equal(detail.title, "watch the pumps");
    assert.equal(detail.status, "running");
    assert.equal(detail.controllable, true);

    const list = JSON.parse((await request(port, "GET", "/api/vito/runs")).text);
    assert.equal(list.length, 4);
    assert.equal(list.find((row) => row.id === id).controllable, true);

    await request(port, "POST", `/api/vito/runs/${id}/cancel`);
    await waitFor(() => !steward.supervisor.activeRunIds.includes(id), "the child to die");
    const after = JSON.parse((await request(port, "GET", `/api/vito/runs/${id}`)).text);
    assert.equal(after.controllable, false);
  } finally {
    await steward.close();
  }
});

test("POST /runs passes model, base and attachments through to the child argv", async () => {
  const steward = makeSteward({ mode: "hang" });
  const { port } = await steward.listen();
  try {
    const started = await request(port, "POST", "/api/vito/runs", {
      body: JSON.stringify({
        task: "use the files",
        model: "zai/glm-4.7",
        base: "main",
        attachments: ["/tmp/pic one.png", "/tmp/two.pdf"],
      }),
    });
    assert.equal(started.status, 202);
    const id = JSON.parse(started.text).id;
    const argvFile = join(steward.config.runsDir, id, "argv.json");
    await waitFor(() => existsSync(argvFile), "the child to write its argv");
    const argv = JSON.parse(readFileSync(argvFile, "utf8"));
    const runIdIndex = argv.indexOf("--run-id");
    assert.deepEqual(argv.slice(runIdIndex + 2), [
      "--model",
      "zai/glm-4.7",
      "--base",
      "main",
      "--attachment",
      "/tmp/pic one.png",
      "--attachment",
      "/tmp/two.pdf",
    ]);
    await request(port, "POST", `/api/vito/runs/${id}/cancel`);
    await waitFor(() => steward.supervisor.activeRunId === null, "the child to die");
  } finally {
    await steward.close();
  }
});

test("orchestrator refusals surface as 503 with the verbatim message", async () => {
  const runsDir = mkdtempSync(join(tmpdir(), "steward-srv-503-"));
  const message = missingModelsMessage(join(runsDir, ".sandcastle", "models.json"));
  const steward = makeSteward({ runsDir, preflight: () => {
    throw Object.assign(new Error(message), { status: 503, __proto__: Error.prototype });
  } });
  const { port } = await steward.listen();
  try {
    const res = await request(port, "POST", "/api/vito/runs", {
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ task: "will be refused" }),
    });
    assert.equal(res.status, 503);
    assert.equal(JSON.parse(res.text).error, message);
  } finally {
    await steward.close();
  }
});
