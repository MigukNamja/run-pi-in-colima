import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createSteward } from "../src/server.mjs";
import { DEFAULT_MODEL } from "../../orchestrator/src/default-model.mjs";
import { ALL_IDS, FIXTURE_STORE, get, listen, ROOT, storeDir, stubSupervisor } from "./models-fixture.mjs";

test("#518 GET /api/v1/models?runner=pi answers the live store projection over HTTP", async () => {
  const dir = storeDir();
  try {
    const path = join(dir, "models.json");
    writeFileSync(path, JSON.stringify(FIXTURE_STORE));
    const steward = createSteward({ port: 0, repoRoot: ROOT, modelsStorePath: path, supervisor: stubSupervisor() });
    try {
      const base = await listen(steward);
      const res = await get(base, "/api/v1/models?runner=pi");
      assert.equal(res.status, 200);
      const body = JSON.parse(res.text);
      assert.equal(body.runner, "pi");
      assert.equal(body.source, "live");
      assert.equal(body.stale, false);
      assert.deepEqual(body.models.map((m) => m.id), ALL_IDS);
    } finally {
      await steward.close();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("#518 a missing store is a 200 unavailable — never a 500, never a hard-coded list", async () => {
  const path = join(storeDir(), "models.json");
  const steward = createSteward({ port: 0, repoRoot: ROOT, modelsStorePath: path, supervisor: stubSupervisor() });
  try {
    const base = await listen(steward);
    const res = await get(base, "/api/v1/models?runner=pi");
    assert.equal(res.status, 200);
    const body = JSON.parse(res.text);
    assert.equal(body.source, "unavailable");
    assert.deepEqual(body.models, []);
    assert.match(body.reason, /unreadable/);
  } finally {
    await steward.close();
  }
});

test("#518 the other discovery runners answer unavailable honestly — no host installation, never the captured fixture", async () => {
  const fixture = JSON.parse(readFileSync(join(import.meta.dirname, "..", "..", "front-end", "server", "fixtures", "api", "GET_v1_models.json"), "utf8"));
  const steward = createSteward({ port: 0, repoRoot: ROOT, modelsStorePath: join(storeDir(), "models.json"), supervisor: stubSupervisor() });
  try {
    const base = await listen(steward);
    for (const runner of ["claude", "codex", "opencode", "cursor", "junie", "antigravity", "kimi"]) {
      const res = await get(base, `/api/v1/models?runner=${runner}`);
      assert.equal(res.status, 200);
      const body = JSON.parse(res.text);
      assert.equal(body.runner, runner);
      assert.equal(body.source, "unavailable");
      assert.deepEqual(body.models, []);
      assert.match(body.reason, /no host installation/);
      assert.notEqual(body.reason, fixture.reason, `${runner} must answer the steward's own reason, not the captured one`);
    }
  } finally {
    await steward.close();
  }
});

test("#518 a runner without a discovery path 400s, per the contract the cockpit compiles against", async () => {
  const steward = createSteward({ port: 0, repoRoot: ROOT, modelsStorePath: join(storeDir(), "models.json"), supervisor: stubSupervisor() });
  try {
    const base = await listen(steward);
    for (const runner of ["copilot", "omp", "gemini", "garbage", ""]) {
      const res = await get(base, `/api/v1/models?runner=${runner}`);
      assert.equal(res.status, 400, `runner '${runner}' has no discovery path`);
    }
  } finally {
    await steward.close();
  }
});

test("#518 the steward's config preselects the shared default model for pi — the bare id, no effort suffix", async () => {
  const steward = createSteward({ port: 0, repoRoot: ROOT, modelsStorePath: join(storeDir(), "models.json"), supervisor: stubSupervisor() });
  try {
    const base = await listen(steward);
    const res = await get(base, "/api/v1/config");
    assert.equal(res.status, 200);
    const body = JSON.parse(res.text);
    assert.equal(body.defaultModels.pi, DEFAULT_MODEL);
    assert.match(DEFAULT_MODEL, /^[a-z0-9-]+\/\S+$/, "the default is a bare provider/model id");
    assert.ok(!DEFAULT_MODEL.includes(":"), "pi's reasoning effort stays pi's own default — the picker sends bare ids");
  } finally {
    await steward.close();
  }
});
