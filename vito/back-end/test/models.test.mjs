import { test } from "node:test";
import assert from "node:assert/strict";
import { rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { modelDescription, piModelCatalog, projectModelStore } from "../src/models.mjs";
import { ALL_IDS, FIXTURE_STORE, storeDir } from "./models-fixture.mjs";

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
