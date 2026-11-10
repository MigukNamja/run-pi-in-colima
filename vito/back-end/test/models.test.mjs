import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createSteward } from "../src/server.mjs";
import { DEFAULT_MODEL } from "../../orchestrator/src/default-model.mjs";
import { modelDescription, piModelCatalog, projectModelStore } from "../src/models.mjs";

const ROOT = resolve(import.meta.dirname, "..", "..", "..");

function stubSupervisor() {
  return { activeRunId: null, dispose: async () => {}, cancel: () => {}, failureFor: () => null, startReadiness: () => ({ ok: true }) };
}

async function listen(steward) {
  const bound = await steward.listen();
  return `http://127.0.0.1:${bound.port}`;
}

async function get(base, path) {
  const res = await fetch(`${base}${path}`);
  const raw = Buffer.from(await res.arrayBuffer());
  return { status: res.status, text: raw.toString("utf8") };
}

/** The host store's own catalog — same providers, same order, same ids — with the metadata
 *  fields the projection reads. The ids are the ones `spawn-one --model` must accept verbatim;
 *  a slash inside a model name (`tensorx/qwen/…`, `splash/unsloth/…:UD-Q4_K_M`) is part of the
 *  store's key, never re-split. */
const FIXTURE_STORE = {
  providers: {
    greenpt: {
      models: [
        { id: "glm-5.3-flash", name: "GLMv5.3f", contextWindow: 131077, maxTokens: 100000, reasoning: true, cost: { input: 0.11, output: 0.44, cacheRead: 0.022, cacheWrite: 0.11 } },
        { id: "deepseek-v4.1-flash", name: "DSv4.1f", contextWindow: 131077, maxTokens: 100000, reasoning: true, cost: { input: 0.22, output: 1.1, cacheRead: 0.011, cacheWrite: 0.22 } },
        { id: "deepseek-v4.1-flash-1017", name: "DSv4.1f-1017", contextWindow: 131077, maxTokens: 100000, reasoning: true, cost: { input: 0.36, output: 1.45, cacheRead: 0.04, cacheWrite: 0.36 } },
        { id: "minimax-m2.5", name: "minimax-m2.5", contextWindow: 131077, maxTokens: 100000, reasoning: true, cost: { input: 0.33, output: 1.32, cacheRead: 0.0825, cacheWrite: 0.33 } },
        { id: "glm-5.3", name: "glm-5.3", contextWindow: 131077, maxTokens: 100000, reasoning: true, cost: { input: 1.1, output: 4.4, cacheRead: 0.275, cacheWrite: 1.1 } },
        { id: "kimi-k3", name: "kimi-k3", contextWindow: 131077, maxTokens: 100000, reasoning: true, cost: { input: 3.3, output: 16.5, cacheRead: 0.825, cacheWrite: 3.3 } },
      ],
    },
    kapitsa: {
      models: [
        { id: "qwen3.8-27b", name: "local Qwen3.8-27B-Q4", contextWindow: 131077, maxTokens: 100000, reasoning: true, cost: { input: 0.11, output: 0.44, cacheRead: 0.022, cacheWrite: 0.11 } },
      ],
    },
    splash: {
      models: [
        { id: "unsloth/Qwen3.8-27B-GGUF:UD-Q4_K_M", name: "local Qwen3.8-27B-Q4", contextWindow: 131077, maxTokens: 100000, reasoning: true, cost: { input: 0.11, output: 0.44, cacheRead: 0.022, cacheWrite: 0.11 } },
      ],
    },
    tensorx: {
      models: [
        { id: "deepseek/deepseek-v4.1-flash-1017", name: "deepseek/deepseek-v4.1-flash-1017", contextWindow: 1048576, maxTokens: 64000, reasoning: true, cost: { input: 0.5, output: 1.5, cacheRead: 0.13, cacheWrite: 0.5 } },
        { id: "z-ai/glm-5.3-flash", name: "z-ai/glm-5.3-flash", contextWindow: 1048576, maxTokens: 64000, reasoning: true, cost: { input: 0.2, output: 0.5, cacheRead: 0.05, cacheWrite: 0.2 } },
        { id: "z-ai/glm-5.3", name: "z-ai/glm-5.3", contextWindow: 1048576, maxTokens: 64000, reasoning: true, cost: { input: 1.75, output: 4.5, cacheRead: 0.4375, cacheWrite: 1.75 } },
        { id: "moonshotai/kimi-k3.1-pro", name: "moonshotai/kimi-k3.1-pro", contextWindow: 1048576, maxTokens: 64000, reasoning: true, cost: { input: 3.0, output: 15.0, cacheRead: 0.75, cacheWrite: 3.0 } },
        { id: "qwen/qwen3.8-2.4t-a95b", name: "qwen/qwen3.8-2.4t-a95b", contextWindow: 262144, maxTokens: 64000, reasoning: true, cost: { input: 2.5, output: 6.0, cacheRead: 0.63, cacheWrite: 2.5 } },
      ],
    },
  },
};

const ALL_IDS = [
  "greenpt/glm-5.3-flash",
  "greenpt/deepseek-v4.1-flash",
  "greenpt/deepseek-v4.1-flash-1017",
  "greenpt/minimax-m2.5",
  "greenpt/glm-5.3",
  "greenpt/kimi-k3",
  "kapitsa/qwen3.8-27b",
  "splash/unsloth/Qwen3.8-27B-GGUF:UD-Q4_K_M",
  "tensorx/deepseek/deepseek-v4.1-flash-1017",
  "tensorx/z-ai/glm-5.3-flash",
  "tensorx/z-ai/glm-5.3",
  "tensorx/moonshotai/kimi-k3.1-pro",
  "tensorx/qwen/qwen3.8-2.4t-a95b",
];

function storeDir() {
  return mkdtempSync(join(tmpdir(), "steward-models-"));
}

test("#518 the store projects in the store's own order: providers in document order, models in array order", () => {
  const models = projectModelStore(FIXTURE_STORE);
  assert.ok(models, "the fixture store projects");
  assert.deepEqual(models.map((m) => m.id), ALL_IDS);
  const providers = models.map((m) => m.id.slice(0, m.id.indexOf("/")));
  assert.deepEqual([...new Set(providers)], ["greenpt", "kapitsa", "splash", "tensorx"], "provider grouping preserved");
});

test("#518 label is the store's name (id when absent) and the description carries context, cost and reasoning", () => {
  const models = projectModelStore(FIXTURE_STORE);
  assert.ok(models);
  const glm = models.find((m) => m.id === "greenpt/glm-5.3-flash");
  assert.equal(glm.label, "GLMv5.3f");
  assert.equal(glm.description, "128k ctx · $0.11 in, $0.44 out per M · reasoning");
  const qwen = models.find((m) => m.id === "tensorx/qwen/qwen3.8-2.4t-a95b");
  assert.equal(qwen.description, "256k ctx · $2.50 in, $6.00 out per M · reasoning");
  const big = models.find((m) => m.id === "tensorx/z-ai/glm-5.3");
  assert.equal(big.description, "1M ctx · $1.75 in, $4.50 out per M · reasoning");
  const bare = projectModelStore({ providers: { p: { models: [{ id: "m" }] } } });
  assert.deepEqual(bare, [{ id: "p/m", label: "p/m", description: "" }]);
  assert.equal(modelDescription({ reasoning: false, contextWindow: "n/a" }), "");
});

test("#518 an id with an embedded slash survives untouched — the picker sends it, spawn-one passes it to pi verbatim", () => {
  const models = projectModelStore(FIXTURE_STORE);
  assert.ok(models);
  const slash = models.find((m) => m.id === "tensorx/qwen/qwen3.8-2.4t-a95b");
  assert.equal(slash.id, "tensorx/qwen/qwen3.8-2.4t-a95b");
  const colon = models.find((m) => m.id === "splash/unsloth/Qwen3.8-27B-GGUF:UD-Q4_K_M");
  assert.equal(colon.id, "splash/unsloth/Qwen3.8-27B-GGUF:UD-Q4_K_M");
  for (const model of models) {
    assert.equal(model.id.includes(" "), false);
    assert.ok(model.id.includes("/"), "every id names its provider");
  }
});

test("#518 a missing or unreadable store answers unavailable with an empty list — never a throw, never a fallback list", () => {
  const missing = piModelCatalog(join(storeDir(), "models.json"));
  assert.deepEqual(missing, {
    runner: "pi",
    models: [],
    source: "unavailable",
    stale: false,
    reason: missing.reason,
  });
  assert.match(missing.reason, /unreadable/);
  const dir = storeDir();
  try {
    writeFileSync(join(dir, "models.json"), "{not json");
    const torn = piModelCatalog(join(dir, "models.json"));
    assert.equal(torn.source, "unavailable");
    assert.deepEqual(torn.models, []);
    assert.match(torn.reason, /unreadable/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("#518 a malformed store does not throw — any shape deviation is one honest unavailable", () => {
  const malformed = [
    null,
    "text",
    42,
    [],
    {},
    { providers: [] },
    { providers: { greenpt: null } },
    { providers: { greenpt: {} } },
    { providers: { greenpt: { models: {} } } },
    { providers: { greenpt: { models: [null] } } },
    { providers: { greenpt: { models: [{ name: "no id" }] } } },
    { providers: { greenpt: { models: [{ id: 7 }] } } },
    { providers: { "": { models: [{ id: "m" }] } } },
  ];
  for (const store of malformed) {
    const projected = projectModelStore(store);
    assert.equal(projected, null, `store ${JSON.stringify(store)} must not project`);
  }
});

test("#518 the store is read per request: an edit shows up without a steward restart", () => {
  const dir = storeDir();
  try {
    const path = join(dir, "models.json");
    writeFileSync(path, JSON.stringify(FIXTURE_STORE));
    const first = piModelCatalog(path);
    assert.equal(first.source, "live");
    assert.equal(first.models.length, 13);
    writeFileSync(path, JSON.stringify({ providers: { solo: { models: [{ id: "only-one", name: "The Only One" }] } } }));
    const second = piModelCatalog(path);
    assert.equal(second.source, "live");
    assert.deepEqual(second.models.map((m) => m.id), ["solo/only-one"]);
    assert.equal(second.models[0].label, "The Only One");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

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
