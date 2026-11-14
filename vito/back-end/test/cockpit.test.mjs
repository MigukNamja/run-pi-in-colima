import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import http from "node:http";
import net from "node:net";
import { createSteward } from "../src/server.mjs";
import { CockpitCorpusError, COCKPIT_FIXTURE_ALLOWLIST, createCockpit, loadFixtureTable } from "../src/cockpit.mjs";

const ROOT = resolve(import.meta.dirname, "..", "..", "..");
const REAL_FIXTURES = join(ROOT, "vito", "front-end", "server", "fixtures");
const INDEX = JSON.parse(readFileSync(join(REAL_FIXTURES, "index.json"), "utf8"));
const UUID_RUN = "5ed7de85-eb39-4607-b197-ce0db4a7f8a8";

function stubSupervisor() {
  return { activeRunId: null, dispose: async () => {}, cancel: () => {}, failureFor: () => null, startReadiness: () => ({ ok: true }), start: () => "20261109-090909-stub1" };
}

function makeSteward({ fixturesDir = REAL_FIXTURES, unmatchedLog = null, runsDir = null, supervisor = stubSupervisor() } = {}) {
  const runs = runsDir ?? mkdtempSync(join(tmpdir(), "steward-cockpit-"));
  return createSteward({
    port: 0,
    runsDir: runs,
    repoRoot: ROOT,
    fixturesDir,
    unmatchedLog,
    supervisor,
  });
}

async function listen(steward) {
  const bound = await steward.listen();
  return `http://127.0.0.1:${bound.port}`;
}

async function get(base, path, { method = "GET", headers = {}, body } = {}) {
  const res = await fetch(`${base}${path}`, { method, headers, body });
  const raw = Buffer.from(await res.arrayBuffer());
  return { status: res.status, raw, text: raw.toString("utf8"), headers: res.headers };
}

test("#516 the allowlist is authority: every named fixture is a GET row of index.json and nothing else is served", () => {
  const table = loadFixtureTable(REAL_FIXTURES);
  const indexRows = new Map();
  for (const f of INDEX.fixtures) {
    const key = `${f.method} ${f.path}`;
    if (!indexRows.has(key)) indexRows.set(key, f.file);
  }
  assert.equal(table.size, COCKPIT_FIXTURE_ALLOWLIST.length);
  for (const [key, row] of table) {
    assert.equal(indexRows.get(key), row.file, `table row '${key}' must carry the index's own file`);
  }
  const tableFiles = new Set([...table.values()].map((row) => row.file));
  for (const [key, file] of indexRows) {
    if (!tableFiles.has(file)) {
      assert.ok(!table.has(key), `a fixture outside the allowlist must not be served: ${key}`);
    }
  }
  const indexGetCount = INDEX.fixtures.filter((f) => f.method === "GET").length;
  assert.ok(indexGetCount > table.size, `the corpus has unallowlisted GETs (${indexGetCount} GET rows vs ${table.size} served)`);
});

test("#516 an allowlist name the corpus lacks fails the steward loudly, at load", () => {
  assert.throws(() => loadFixtureTable(REAL_FIXTURES, ["GET_v1_not_in_corpus.json"]), CockpitCorpusError, /allowlist and the corpus disagree/);
  const empty = mkdtempSync(join(tmpdir(), "cockpit-corpus-"));
  try {
    assert.throws(() => loadFixtureTable(empty), CockpitCorpusError, /unreadable/);
    writeFileSync(join(empty, "index.json"), JSON.stringify({ fixtures: [{ method: "GET", path: "/x", status: 200, file: "api/GET_v1_x.json" }] }));
    assert.throws(() => loadFixtureTable(empty, ["GET_v1_x.json"]), CockpitCorpusError, /missing/);
  } finally {
    rmSync(empty, { recursive: true, force: true });
  }
});

test("#517 GET /api/v1/providers/status answers pi from the steward's start preflight, never the captured fixture", async () => {
  const steward = makeSteward();
  try {
    const base = await listen(steward);
    const res = await get(base, "/api/v1/providers/status");
    assert.equal(res.status, 200);
    const body = JSON.parse(res.text);
    const fixtureBody = JSON.parse(readFileSync(join(REAL_FIXTURES, "api", "GET_v1_providers_status.json"), "utf8"));
    assert.notEqual(res.text, JSON.stringify(fixtureBody), "the live answer must not be the captured 11-runner lie");
    assert.deepEqual(body, { providers: [{ provider: "pi", status: "connected", enabled: true }] });
    assert.ok(!Object.hasOwn(body.providers[0], "hint"), "a ready pi row carries no hint");
  } finally {
    await steward.close();
  }
});

test("#517 a refused preflight disconnects pi and carries the reason a real start would refuse with", async () => {
  const refused = {
    ...stubSupervisor(),
    startReadiness: () => ({ ok: false, reason: "ERROR: /repo/.sandcastle/models.json missing — run bin/init-repo.sh to provision" }),
  };
  const steward = makeSteward({ supervisor: refused });
  try {
    const base = await listen(steward);
    const res = await get(base, "/api/v1/providers/status");
    assert.equal(res.status, 200, "a refused preflight is an answer, not an error — the row says why");
    const body = JSON.parse(res.text);
    assert.deepEqual(body, {
      providers: [{
        provider: "pi",
        status: "disconnected",
        enabled: true,
        hint: "ERROR: /repo/.sandcastle/models.json missing — run bin/init-repo.sh to provision",
      }],
    });
  } finally {
    await steward.close();
  }
});

test("#516 precedence: GET /api/v1/health is the live steward answer, never the captured fixture", async () => {
  const steward = makeSteward();
  try {
    const base = await listen(steward);
    const res = await get(base, "/api/v1/health");
    assert.equal(res.status, 200);
    const body = JSON.parse(res.text);
    const fixtureBody = JSON.parse(readFileSync(join(REAL_FIXTURES, "api", "GET_v1_health.json"), "utf8"));
    assert.notEqual(res.text, JSON.stringify(fixtureBody), "the live health must not be the fixture bytes");
    assert.equal(body.repoRoot, ROOT, "the live health names the real repo root, not the capture's /workspace/vito");
    assert.equal(body.defaultRunner, "pi");
    assert.equal(body.bootProject, "default");
    assert.deepEqual(body.projects, [{ id: "default", name: "default" }]);
    assert.equal(body.steward.pid, process.pid, "the live health carries the steward's pid");
    assert.equal(typeof body.steward.uptimeSeconds, "number");
    assert.ok(/^[0-9a-f-]{36}$/.test(body.runtimeId), "runtimeId is a uuid minted per boot");
    assert.equal(body.activeRunId, null);
    assert.equal(body.capabilities.singleProject, true);
    const fixtureKeys = new Set(Object.keys(fixtureBody));
    for (const key of ["repoRoot", "repo", "checks", "defaultRunner", "capabilities", "projects", "bootProject", "runtimeId", "version", "forge"]) {
      assert.ok(Object.hasOwn(body, key), `live health must carry the captured key '${key}'`);
    }
    const resScoped = await get(base, "/api/v1/workspace/health");
    assert.equal(resScoped.status, 200);
    assert.deepEqual(JSON.parse(resScoped.text).steward, body.steward, "the workspace-scoped health probe gets the same live steward");
  } finally {
    await steward.close();
  }
});

test("#516 precedence: an injected failing live route answers its error and never falls through to the captured corpus", async () => {
  const failing = {
    ...stubSupervisor(),
    get activeRunId() {
      throw new Error("injected live-route failure");
    },
  };
  const steward = makeSteward({ supervisor: failing });
  try {
    const base = await listen(steward);
    const res = await get(base, "/api/v1/health");
    assert.equal(res.status, 500);
    const body = JSON.parse(res.text);
    assert.match(body.error, /injected live-route failure/);
    const captured = readFileSync(join(REAL_FIXTURES, "api", "GET_v1_health.json"));
    assert.ok(!res.raw.equals(captured), "a failed live route must never degrade into the captured body");
    assert.notEqual(res.status, 200, "a failed live route must not answer the fixture's status either");
  } finally {
    await steward.close();
  }
});

test("#516 precedence: GET /api/v1/config is Vito's defaults, never the captured fixture", async () => {
  const steward = makeSteward();
  try {
    const base = await listen(steward);
    const res = await get(base, "/api/v1/config");
    assert.equal(res.status, 200);
    const body = JSON.parse(res.text);
    const fixtureBody = JSON.parse(readFileSync(join(REAL_FIXTURES, "api", "GET_v1_config.json"), "utf8"));
    assert.notEqual(res.text, JSON.stringify(fixtureBody));
    assert.equal(body.defaultRunner, "pi");
    assert.notEqual(fixtureBody.defaultRunner, "pi", "the captured config must differ so this test means something");
    assert.equal(body.baseBranch, "main");
    assert.equal(body.maxParallel, 1);
    assert.equal(body.taskWorkspace, "worktree");
    assert.deepEqual(body.defaultModels, { pi: "greenpt/glm-5.3-flash" }, "#518: the pill preselects the shared spawn default");
    assert.deepEqual(body.requiredChecks, []);
    assert.equal(body.modelsLocked, false);
  } finally {
    await steward.close();
  }
});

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

test("#516 mutations never read fixtures: POST to a fixture-only path is 501 and lands in the unmatched log", async () => {
  const logDir = mkdtempSync(join(tmpdir(), "cockpit-log-"));
  const logFile = join(logDir, "cockpit-unmatched.log");
  const steward = makeSteward({ unmatchedLog: logFile });
  try {
    const base = await listen(steward);
    const res = await get(base, "/api/v1/projects", { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
    assert.equal(res.status, 501, "a POST the table does not own is 501 — never the GET fixture's 200");
    const fixture = JSON.parse(readFileSync(join(REAL_FIXTURES, "api", "GET_v1_projects.json"), "utf8"));
    assert.notEqual(res.text, JSON.stringify(fixture));
    assert.match(JSON.parse(res.text).error, /not implemented: POST \/api\/v1\/projects/);
    const logged = readFileSync(logFile, "utf8");
    assert.match(logged, /POST \/api\/v1\/projects/);
  } finally {
    await steward.close();
    rmSync(logDir, { recursive: true, force: true });
  }
});

test("#520 POST /api/v1/p/:projectId/runs starts a run and answers the id; a body without a task still refuses", async () => {
  const steward = makeSteward();
  try {
    const base = await listen(steward);
    const valid = await get(base, "/api/v1/p/workspace/runs", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ task: "do the thing" }) });
    assert.equal(valid.status, 201);
    assert.deepEqual(JSON.parse(valid.text), { id: "20261109-090909-stub1" });
    const unscoped = await get(base, "/api/v1/runs", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ task: "x" }) });
    assert.equal(unscoped.status, 201);
    const noTask = await get(base, "/api/v1/p/workspace/runs", { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
    assert.equal(noTask.status, 400);
    assert.match(JSON.parse(noTask.text).error, /task is required/);
    const garbage = await get(base, "/api/v1/runs", { method: "POST", headers: { "content-type": "application/json" }, body: "not json" });
    assert.equal(garbage.status, 400);
    assert.match(JSON.parse(garbage.text).error, /task is required/);
  } finally {
    await steward.close();
  }
});

test("#516 anything else answers 404/501 naming method+path, logged to the unmatched log", async () => {
  const logDir = mkdtempSync(join(tmpdir(), "cockpit-log-"));
  const logFile = join(logDir, "cockpit-unmatched.log");
  const steward = makeSteward({ unmatchedLog: logFile });
  try {
    const base = await listen(steward);
    const missing = await get(base, "/api/v1/nope");
    assert.equal(missing.status, 404, "a captured 404 fixture outside the allowlist is still not served");
    assert.match(JSON.parse(missing.text).error, /no cockpit route: GET \/api\/v1\/nope/);
    const doomed = await get(base, "/api/v1/config", { method: "DELETE" });
    assert.equal(doomed.status, 501);
    assert.match(JSON.parse(doomed.text).error, /not implemented: DELETE \/api\/v1\/config/);
    const logged = readFileSync(logFile, "utf8");
    assert.match(logged, /GET \/api\/v1\/nope/);
    assert.match(logged, /DELETE \/api\/v1\/config/);
  } finally {
    await steward.close();
    rmSync(logDir, { recursive: true, force: true });
  }
});

function seedRun(runsDir, id, record) {
  mkdirSync(join(runsDir, id), { recursive: true });
  writeFileSync(join(runsDir, id, "record.json"), JSON.stringify(record));
}

async function stewardWithRuns() {
  const runs = mkdtempSync(join(tmpdir(), "cockpit-runs-"));
  const steward = makeSteward({ runsDir: runs });
  return { runs, steward };
}

const PROJECTION_ID = "20261109-101010-abc123";

function projectedRunRecord() {
  return {
    id: PROJECTION_ID,
    status: "running",
    task: "ship the cockpit\nsecond line",
    createdAt: "2026-11-09T10:10:10.000Z",
    startedAt: "2026-11-09T10:10:11.000Z",
    branch: "vito/20261109-101010-abc123",
    baseBranch: "main",
    model: "greenpt/glm-5.3-flash",
    worktree: "/tmp/vito-worktrees/20261109-101010-abc123",
    container: { name: "vito-20261109-101010-abc123" },
    attachments: [{ name: "shot.png", bytes: 3, mediaType: "image/png" }],
  };
}

async function stewardWithProjectedRun() {
  const { runs, steward } = await stewardWithRuns();
  seedRun(runs, PROJECTION_ID, projectedRunRecord());
  return { runs, steward };
}

async function projectedRun() {
  const { runs, steward } = await stewardWithProjectedRun();
  try {
    const base = await listen(steward);
    const res = await get(base, `/api/v1/runs/${PROJECTION_ID}`);
    assert.equal(res.status, 200);
    return { runs, steward, body: JSON.parse(res.text) };
  } catch (e) {
    await steward.close();
    rmSync(runs, { recursive: true, force: true });
    throw e;
  }
}

async function withProjectedRun(fn) {
  const { runs, steward, body } = await projectedRun();
  try {
    return await fn(body);
  } finally {
    await steward.close();
    rmSync(runs, { recursive: true, force: true });
  }
}

test("#516 GET /api/v1/runs/:id projects the recorded identity onto the cockpit shape", () => {
  return withProjectedRun((body) => {
    assert.equal(body.id, PROJECTION_ID);
    assert.equal(body.title, "ship the cockpit");
    assert.equal(body.task, "ship the cockpit\nsecond line");
    assert.equal(body.workflow, "direct");
    assert.equal(body.runner, "pi");
    assert.equal(body.status, "running");
  });
});

test("#516 GET /api/v1/runs/:id projects model, baseBranch, container and taskImages", () => {
  return withProjectedRun((body) => {
    assert.equal(body.model, "greenpt/glm-5.3-flash");
    assert.equal(body.baseBranch, "main");
    assert.deepEqual(body.container, { name: "vito-20261109-101010-abc123" });
    assert.deepEqual(body.taskImages, ["shot.png"]);
  });
});

test("#516 GET /api/v1/runs/:id projects the recorded timestamps", () => {
  return withProjectedRun((body) => {
    assert.equal(body.createdAt, "2026-11-09T10:10:10.000Z");
    assert.equal(body.startedAt, "2026-11-09T10:10:11.000Z");
    assert.equal(body.closedAt, undefined);
    assert.equal(body.finishedAt, undefined, "an open run has no finishedAt");
  });
});

test("#516 GET /api/v1/runs/:id defaults an open run's counters and collections", () => {
  return withProjectedRun((body) => {
    assert.equal(body.tokensUsed, 0);
    assert.equal(body.archived, false);
    assert.equal(body.error, undefined, "an open run carries no error");
    assert.deepEqual(body.steps, []);
  });
});

test("#516 GET /api/v1/runs/:id projects branch and worktreePath", () => {
  return withProjectedRun((body) => {
    assert.equal(body.branch, "vito/20261109-101010-abc123");
    assert.equal(body.worktreePath, "/tmp/vito-worktrees/20261109-101010-abc123");
  });
});

test("#516 the scoped run form answers the same projection", async () => {
  const { runs, steward } = await stewardWithProjectedRun();
  try {
    const base = await listen(steward);
    const unscoped = await get(base, `/api/v1/runs/${PROJECTION_ID}`);
    assert.equal(unscoped.status, 200);
    const scoped = await get(base, `/api/v1/p/workspace/runs/${PROJECTION_ID}`);
    assert.equal(scoped.status, 200);
    assert.deepEqual(JSON.parse(scoped.text), JSON.parse(unscoped.text), "the scoped form answers the same projection");
  } finally {
    await steward.close();
    rmSync(runs, { recursive: true, force: true });
  }
});

test("#516 a failed run carries its exitReason as error; a queued one has no startedAt", async () => {
  const { runs, steward } = await stewardWithRuns();
  try {
    seedRun(runs, "20261109-102020-def456", {
      id: "20261109-102020-def456",
      status: "failed",
      task: "explode on purpose",
      createdAt: "2026-11-09T10:20:20.000Z",
      closedAt: "2026-11-09T10:21:00.000Z",
      exitReason: "boom: orchestrator exploded",
    });
    const base = await listen(steward);
    const res = await get(base, "/api/v1/runs/20261109-102020-def456");
    assert.equal(res.status, 200);
    const body = JSON.parse(res.text);
    assert.equal(body.status, "failed");
    assert.equal(body.error, "boom: orchestrator exploded");
    assert.equal(body.finishedAt, "2026-11-09T10:21:00.000Z");
    assert.equal(body.startedAt, undefined);
    assert.equal(body.worktreePath, undefined);
  } finally {
    await steward.close();
    rmSync(runs, { recursive: true, force: true });
  }
});

test("#516 a missing run id answers the contract's 404 body — including the composer's /runs/new probe", async () => {
  const steward = makeSteward();
  try {
    const base = await listen(steward);
    for (const probe of ["/api/v1/runs/20261109-000000-nothere", "/api/v1/p/workspace/runs/20261109-000000-nothere", "/api/v1/runs/new", "/api/v1/runs/..%2Fetc"] ) {
      const res = await get(base, probe);
      assert.equal(res.status, 404, probe);
      assert.equal(res.text, JSON.stringify({ error: "not found" }), `${probe} answers the recorded missing-run body`);
    }
  } finally {
    await steward.close();
  }
});

test("#516 a corrupt run record fails loud with 500, not a fixture", async () => {
  const { runs, steward } = await stewardWithRuns();
  try {
    mkdirSync(join(runs, "20261109-103030-ghi789"), { recursive: true });
    writeFileSync(join(runs, "20261109-103030-ghi789", "record.json"), "{not json");
    const base = await listen(steward);
    const res = await get(base, "/api/v1/runs/20261109-103030-ghi789");
    assert.equal(res.status, 500);
    assert.match(JSON.parse(res.text).error, /run record is not valid JSON/);
  } finally {
    await steward.close();
    rmSync(runs, { recursive: true, force: true });
  }
});

test("#516 the guards fire before the table: a cross-origin mutation is 403, a proxied loopback one is not", async () => {
  const steward = makeSteward();
  try {
    const base = await listen(steward);
    const evil = await get(base, "/api/v1/p/workspace/runs", { method: "POST", headers: { origin: "http://evil.example", "content-type": "application/json" }, body: "{}" });
    assert.equal(evil.status, 403);
    assert.match(JSON.parse(evil.text).error, /origin 'http:\/\/evil\.example' is not allowed/);
    const loopback = await get(base, "/api/v1/p/workspace/runs", { method: "POST", headers: { origin: "http://localhost:5173", "content-type": "application/json" }, body: JSON.stringify({ task: "x" }) });
    assert.equal(loopback.status, 201, "a loopback origin passes the guard and reaches the run start");
    assert.equal(JSON.parse(loopback.text).id, "20261109-090909-stub1");
  } finally {
    await steward.close();
  }
});

test("#516 the idle SSE surfaces answer and clean up on close", async () => {
  const steward = makeSteward();
  try {
    const base = await listen(steward);
    const controller = new AbortController();
    const res = await fetch(`${base}/api/v1/p/workspace/webhooks/events`, { signal: controller.signal });
    assert.equal(res.status, 200);
    assert.match(res.headers.get("content-type") ?? "", /text\/event-stream/);
    const reader = res.body.getReader();
    const first = await reader.read();
    assert.match(Buffer.from(first.value).toString("utf8"), /steward event stream/);
    controller.abort();
    await new Promise((r) => setTimeout(r, 50));
  } finally {
    await steward.close();
  }
});

test("#516 the subscription WebSocket upgrades at /api/v1/ws and refuses other paths", async () => {
  const probeKey = Buffer.from("cockpit-ws-probe-key").toString("base64");
  const steward = makeSteward();
  const base = await listen(steward);
  const port = Number(new URL(base).port);
  try {
    const upgraded = await new Promise((resolveUpgrade, rejectUpgrade) => {
      const req = http.request({
        host: "127.0.0.1",
        port,
        path: "/api/v1/ws",
        headers: { connection: "Upgrade", upgrade: "websocket", "sec-websocket-key": probeKey, "sec-websocket-version": "13" },
      });
      req.on("upgrade", (res, socket) => resolveUpgrade({ status: res.statusCode, socket }));
      req.on("response", (res) => rejectUpgrade(new Error(`expected an upgrade, got response ${res.statusCode}`)));
      req.on("error", rejectUpgrade);
      req.end();
    });
    assert.equal(upgraded.status, 101);
    upgraded.socket.destroy();
    const refused = await new Promise((resolveRefused) => {
      const socket = net.connect(port, "127.0.0.1", () => {
        socket.write(`GET /api/vito/ws HTTP/1.1\r\nHost: 127.0.0.1\r\nConnection: Upgrade\r\nUpgrade: websocket\r\nSec-WebSocket-Key: ${probeKey}\r\nSec-WebSocket-Version: 13\r\n\r\n`);
      });
      let done = false;
      socket.on("close", () => {
        if (!done) {
          done = true;
          resolveRefused("destroyed");
        }
      });
      socket.on("data", (chunk) => {
        if (!done) {
          done = true;
          resolveRefused(chunk.toString("utf8"));
        }
        socket.destroy();
      });
      setTimeout(() => {
        if (!done) {
          done = true;
          resolveRefused("timeout");
        }
      }, 2000);
    });
    assert.equal(refused, "destroyed", "an upgrade to any other path must be destroyed, not answered");
  } finally {
    await steward.close();
  }
});

test("#516 the allowlist boots against the real corpus with every file present on disk", () => {
  const files = new Set(readdirSync(REAL_FIXTURES, { recursive: true, encoding: "utf-8" }));
  for (const file of COCKPIT_FIXTURE_ALLOWLIST) {
    assert.ok(files.has(`api/${file}`), `${file} must exist under fixtures/api/`);
  }
});

test("#516 createCockpit shares the steward's stream set so a close reaps idle SSE handlers", async () => {
  const runs = mkdtempSync(join(tmpdir(), "steward-cockpit-streams-"));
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

function fakeWritable() {
  const chunks = [];
  return {
    chunks,
    headers: null,
    ended: false,
    writeHead(status, headers) {
      this.status = status;
      this.headers = headers;
    },
    write(chunk) {
      chunks.push(chunk);
      return true;
    },
    end(chunk) {
      if (chunk) chunks.push(chunk);
      this.ended = true;
    },
    on() {},
  };
}
