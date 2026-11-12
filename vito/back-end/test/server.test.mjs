import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import http from "node:http";
import { createSteward, stewardConfig } from "../src/server.mjs";
import { Supervisor, missingModelsMessage } from "../src/supervisor.mjs";

const REAL_FIXTURES = resolve(import.meta.dirname, "..", "..", "..", "vito", "front-end", "server", "fixtures");

const FAKE_CHILD = `
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
const flagIndex = process.argv.indexOf("--run-id");
const id = flagIndex >= 0 ? process.argv[flagIndex + 1] : "unknown";
const taskIndex = flagIndex > 0 ? flagIndex - 1 : 1;
const task = process.argv[taskIndex];
const runsDir = process.env.FAKE_RUNS_DIR;
const mode = process.env.FAKE_MODE ?? "ok";
if (mode === "fail") { console.error("boom: orchestrator exploded"); process.exit(3); }
mkdirSync(join(runsDir, id), { recursive: true });
writeFileSync(join(runsDir, id, "record.json"), JSON.stringify({ id, status: "running", task, createdAt: new Date().toISOString() }));
writeFileSync(join(runsDir, id, "argv.json"), JSON.stringify(process.argv.slice(2)));
console.log("fake child up for " + id);
if (mode === "hang") setInterval(() => {}, 1000);
process.on("SIGTERM", () => process.exit(0));
`;

function sink() {
  let text = "";
  return { write: (s) => (text += s), get text() { return text; } };
}

async function waitFor(predicate, what) {
  for (let i = 0; i < 600; i++) {
    if (await predicate()) return;
    await new Promise((r) => setTimeout(r, 5));
  }
  throw new Error(`timed out waiting for ${what}`);
}

function makeSteward({ mode = "ok", preflight = null, runsDir = null } = {}) {
  const runs = runsDir ?? mkdtempSync(join(tmpdir(), "steward-srv-"));
  const dir = mkdtempSync(join(tmpdir(), "steward-srv-bin-"));
  const fakeChild = join(dir, "fake-child.mjs");
  writeFileSync(fakeChild, FAKE_CHILD);
  const supervisor = new Supervisor({
    runsDir: runs,
    spawnOnePath: fakeChild,
    repoRoot: runs,
    command: process.execPath,
    preflight: preflight ?? (() => {}),
    env: { ...process.env, FAKE_RUNS_DIR: runs, FAKE_MODE: mode },
    out: sink(),
    err: sink(),
  });
  return createSteward({ port: 0, runsDir: runs, repoRoot: runs, fixturesDir: REAL_FIXTURES, supervisor });
}

function seedRecord(runsDir, id, status, extra = {}) {
  mkdirSync(join(runsDir, id), { recursive: true });
  writeFileSync(
    join(runsDir, id, "record.json"),
    JSON.stringify({ id, status, task: "seeded task", createdAt: "2026-11-09T10:00:00Z", ...extra }),
  );
}

function seedEvents(runsDir, id, seqs) {
  mkdirSync(join(runsDir, id), { recursive: true });
  writeFileSync(join(runsDir, id, "events.ndjson"), seqs.map((seq) => `{"seq":${seq},"line":"event ${seq}"}\n`).join(""));
}

function request(port, method, path, { headers = {}, body } = {}) {
  return new Promise((resolveRequest, rejectRequest) => {
    const req = http.request({ host: "127.0.0.1", port, method, path, headers }, (res) => {
      let text = "";
      res.on("data", (chunk) => (text += chunk));
      res.on("end", () => resolveRequest({ status: res.statusCode, headers: res.headers, text }));
    });
    req.on("error", rejectRequest);
    if (body !== undefined) req.write(body);
    req.end();
  });
}

function sseCollect(port, path, { headers = {}, until = null, durationMs = 0, timeoutMs = 5000 } = {}) {
  return new Promise((resolveSse, rejectSse) => {
    let text = "";
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolveSse(text);
    };
    const timer = setTimeout(() => {
      if (until) {
        rejectSse(new Error(`sse timed out; collected so far: ${text.slice(0, 400)}`));
        settled = true;
        req.destroy();
      } else {
        req.destroy();
        finish();
      }
    }, until ? timeoutMs : durationMs);
    const req = http.get({ host: "127.0.0.1", port, path, headers }, (res) => {
      res.on("data", (chunk) => {
        text += chunk;
        if (until && until(text)) {
          req.destroy();
          finish();
        }
      });
      res.on("end", finish);
      res.on("aborted", finish);
      res.on("error", finish);
    });
    req.on("error", finish);
  });
}

test("stewardConfig derives the loopback shape from env and options", () => {
  const config = stewardConfig({ repoRoot: "/rt", port: 4401 });
  assert.equal(config.host, "127.0.0.1");
  assert.equal(config.port, 4401);
  assert.equal(config.runsDir, join("/rt", "vito", "orchestrator", ".runs"));
  assert.equal(config.spawnOnePath, join("/rt", "vito", "orchestrator", "spawn-one.mjs"));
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

test("POST /runs spawns one child, projects it, and refuses a second", async () => {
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

    const clash = await request(port, "POST", "/api/vito/runs", {
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ task: "another" }),
    });
    assert.equal(clash.status, 409);
    assert.match(JSON.parse(clash.text).error, /already live/);

    await waitFor(async () => {
      const res = await request(port, "GET", `/api/vito/runs/${id}`);
      return res.status === 200 && JSON.parse(res.text).title === "watch the pumps";
    }, "the run record to become readable");
    const detail = JSON.parse((await request(port, "GET", `/api/vito/runs/${id}`)).text);
    assert.equal(detail.title, "watch the pumps");
    assert.equal(detail.status, "running");
    assert.equal(detail.controllable, true);

    const list = JSON.parse((await request(port, "GET", "/api/vito/runs")).text);
    assert.equal(list.length, 1);
    assert.equal(list[0].id, id);

    await request(port, "POST", `/api/vito/runs/${id}/cancel`);
    await waitFor(() => steward.supervisor.activeRunId === null, "the child to die");
    const after = JSON.parse((await request(port, "GET", `/api/vito/runs/${id}`)).text);
    assert.equal(after.controllable, false);
  } finally {
    await steward.close();
  }
});

test("POST /runs validates the body", async () => {
  const steward = makeSteward();
  const { port } = await steward.listen();
  try {
    const empty = await request(port, "POST", "/api/vito/runs", { body: JSON.stringify({ task: "  " }) });
    assert.equal(empty.status, 400);
    const notJson = await request(port, "POST", "/api/vito/runs", { body: "not json" });
    assert.equal(notJson.status, 400);
    const noTask = await request(port, "POST", "/api/vito/runs", { body: "{}" });
    assert.equal(noTask.status, 400);
    const huge = await request(port, "POST", "/api/vito/runs", { body: JSON.stringify({ task: "x".repeat(70 * 1024) }) });
    assert.equal(huge.status, 413);
    const badModel = await request(port, "POST", "/api/vito/runs", { body: JSON.stringify({ task: "t", model: 7 }) });
    assert.equal(badModel.status, 400);
    const badBase = await request(port, "POST", "/api/vito/runs", { body: JSON.stringify({ task: "t", base: "" }) });
    assert.equal(badBase.status, 400);
    const badAttachments = await request(port, "POST", "/api/vito/runs", { body: JSON.stringify({ task: "t", attachments: "a.png" }) });
    assert.equal(badAttachments.status, 400);
    const badAttachmentItem = await request(port, "POST", "/api/vito/runs", { body: JSON.stringify({ task: "t", attachments: ["ok.png", 5] }) });
    assert.equal(badAttachmentItem.status, 400);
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

test("unknown runs, wrong methods and corrupt records fail loudly", async () => {
  const steward = makeSteward();
  const { port } = await steward.listen();
  const runsDir = steward.config.runsDir;
  try {
    assert.equal((await request(port, "GET", "/api/vito/runs/20261109-000000-nope")).status, 404);
    assert.equal((await request(port, "GET", "/api/vito/runs/20261109-000000-nope/cancel")).status, 404);
    assert.equal((await request(port, "POST", "/api/vito/runs/20261109-000000-nope/cancel")).status, 404);
    assert.equal((await request(port, "DELETE", "/api/vito/runs")).status, 405);
    assert.equal((await request(port, "PUT", "/api/vito/health")).status, 405);
    assert.equal((await request(port, "GET", "/api/vito/nonsense")).status, 404);
    seedRecord(runsDir, "20261109-000000-gone", "done");
    const unowned = await request(port, "POST", "/api/vito/runs/20261109-000000-gone/cancel");
    assert.equal(unowned.status, 409);
    assert.match(JSON.parse(unowned.text).error, /not a child of this steward/);
    mkdirSync(join(runsDir, "corrupt"), { recursive: true });
    writeFileSync(join(runsDir, "corrupt", "record.json"), "{");
    const corrupt = await request(port, "GET", "/api/vito/runs/corrupt");
    assert.equal(corrupt.status, 500);
    assert.match(JSON.parse(corrupt.text).error, /corrupt\/record\.json/);
    const corruptList = await request(port, "GET", "/api/vito/runs");
    assert.equal(corruptList.status, 500);
  } finally {
    await steward.close();
  }
});

test("a child that dies before writing a record surfaces its stderr once", async () => {
  const steward = makeSteward({ mode: "fail" });
  const { port } = await steward.listen();
  try {
    const started = await request(port, "POST", "/api/vito/runs", {
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ task: "doomed" }),
    });
    const id = JSON.parse(started.text).id;
    await waitFor(() => steward.supervisor.activeRunId === null, "the child to die");
    const detail = await request(port, "GET", `/api/vito/runs/${id}`);
    assert.equal(detail.status, 404);
    assert.match(JSON.parse(detail.text).error, /orchestrator exploded/);
  } finally {
    await steward.close();
  }
});

test("SSE replays the tail, streams live events, and resumes from Last-Event-ID", async () => {
  const steward = makeSteward();
  const { port } = await steward.listen();
  const runsDir = steward.config.runsDir;
  const id = "20261109-120000-ev01";
  try {
    seedRecord(runsDir, id, "running");
    seedEvents(runsDir, id, [1, 2, 3]);
    const first = await sseCollect(port, `/api/vito/runs/${id}/events`, { durationMs: 600 });
    assert.match(first, /^id: 1\ndata: /);
    for (const seq of [1, 2, 3]) {
      assert.ok(first.includes(`id: ${seq}\ndata: {"seq":${seq},"line":"event ${seq}"}\n\n`));
    }
    const resumed = await sseCollect(port, `/api/vito/runs/${id}/events`, {
      headers: { "last-event-id": "2" },
      durationMs: 300,
    });
    assert.ok(resumed.includes("id: 3"));
    assert.ok(!resumed.includes("id: 2"));
    const queried = await sseCollect(port, `/api/vito/runs/${id}/events?lastEventId=1`, { durationMs: 300 });
    assert.ok(queried.includes("id: 2"));
    assert.ok(!queried.includes("id: 1"));

    const live = sseCollect(port, `/api/vito/runs/${id}/events`, { durationMs: 900 });
    await new Promise((r) => setTimeout(r, 150));
    writeFileSync(join(runsDir, id, "events.ndjson"), `{"seq":1,"line":"event 1"}\n{"seq":2,"line":"event 2"}\n{"seq":3,"line":"event 3"}\n{"seq":4,"line":"event 4"}\n`);
    const liveText = await live;
    assert.ok(liveText.includes("id: 4"));
  } finally {
    await steward.close();
  }
});

test("SSE closes with a status frame when the record reaches a terminal state", async () => {
  const steward = makeSteward();
  const { port } = await steward.listen();
  const runsDir = steward.config.runsDir;
  const id = "20261109-120000-ev02";
  try {
    seedRecord(runsDir, id, "running");
    seedEvents(runsDir, id, [1]);
    const collection = sseCollect(port, `/api/vito/runs/${id}/events`, {
      until: (text) => text.includes("event: status"),
    });
    setTimeout(() => {
      seedRecord(runsDir, id, "done", { closedAt: "2026-11-09T12:00:05Z", exitReason: "pi exited 0" });
    }, 100);
    const text = await collection;
    assert.ok(text.includes(`event: status\ndata: {"status":"done"}\n\n`));
  } finally {
    await steward.close();
  }
});

test("SSE rejects unknown runs with 404 JSON, not a stream", async () => {
  const steward = makeSteward();
  const { port } = await steward.listen();
  try {
    const res = await request(port, "GET", "/api/vito/runs/20261109-000000-nope/events");
    assert.equal(res.status, 404);
    assert.match(JSON.parse(res.text).error, /unknown run/);
  } finally {
    await steward.close();
  }
});

test("close ends streams, kills the live child and shuts the listener down", async () => {
  const steward = makeSteward({ mode: "hang" });
  const { port } = await steward.listen();
  const runsDir = steward.config.runsDir;
  const id = "20261109-120000-ev03";
  seedRecord(runsDir, id, "running");
  seedEvents(runsDir, id, [1]);
  try {
    const stream = sseCollect(port, `/api/vito/runs/${id}/events`, { durationMs: 10000 });
    const started = await request(port, "POST", "/api/vito/runs", {
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ task: "will be killed at shutdown" }),
    });
    const childId = JSON.parse(started.text).id;
    await waitFor(() => existsSync(join(runsDir, childId, "record.json")), "the child record");
    await steward.close();
    const streamText = await stream;
    assert.ok(streamText.length > 0);
    await waitFor(() => steward.supervisor.activeRunId === null, "the child to be killed");
    await assert.rejects(() => request(port, "GET", "/api/vito/health"));
  } finally {
    await steward.close();
  }
});
