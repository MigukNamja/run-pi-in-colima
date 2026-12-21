import { test } from "node:test";
import assert from "node:assert/strict";
import { NETWORK_ALIAS, KEYLESS_SENTINEL, deriveStoreFromModels, proxyModelsDoc } from "../../src/proxylifecycle/proxylifecycle.mjs";
import { FIXTURE_MODELS } from "./proxylifecycle-fixture.mjs";

test("deriveStoreFromModels: env refs, sentinel, local flags, ports", () => {
  const store = deriveStoreFromModels(FIXTURE_MODELS);
  assert.equal(store.version, 1);
  assert.deepEqual(store.providers.greenpt, { port: 8081, upstream: "https://api.eu.greenpt.ai/v1", apiKeyEnv: "GREENPT_API_KEY", local: false });
  assert.deepEqual(store.providers.kapitsa, { port: 8082, upstream: "http://host.docker.internal:8001/v1", apiKeyEnv: "KAPITSA_API_KEY", local: true });
  assert.deepEqual(store.providers.splash, { port: 8083, upstream: "http://host.docker.internal:8001/v1", apiKeyEnv: null, local: true });
  assert.deepEqual(store.providers.tensorx, { port: 8084, upstream: "https://api.tensorx.example/v1", apiKeyEnv: "TENSORX_API_KEY", local: false });
  assert.equal(deriveStoreFromModels({ providers: { x: { baseUrl: "https://a/v1", apiKey: 42 } } }).providers.x.apiKeyEnv, null, "a non-string apiKey is absent, not an env reference — only strings can name an env var");
});

test("deriveStoreFromModels: adding omlx renumbers a fresh derivation alphabetically", () => {
  const doc = JSON.parse(JSON.stringify(FIXTURE_MODELS));
  doc.providers.omlx = { baseUrl: "http://host.docker.internal:8000/v1", apiKey: KEYLESS_SENTINEL };
  const store = deriveStoreFromModels(doc);
  assert.deepEqual(store.providers.omlx, { port: 8083, upstream: "http://host.docker.internal:8000/v1", apiKeyEnv: null, local: true });
  assert.equal(store.providers.splash.port, 8084);
  assert.equal(store.providers.tensorx.port, 8085);
});

test("deriveStoreFromModels: refusals", () => {
  assert.throws(() => deriveStoreFromModels({ providers: { x: { baseUrl: "https://a/v1", apiKey: "sk-literal" } } }), /literal keys must never be copied/);
  assert.throws(() => deriveStoreFromModels({ providers: { x: { apiKey: "${X_API_KEY}" } } }), /has no baseUrl/);
  assert.throws(() => deriveStoreFromModels({}), /no providers object/);
  assert.throws(() => deriveStoreFromModels({ providers: null }), /no providers object/);
  assert.throws(() => deriveStoreFromModels({ providers: [] }), /no providers object/, "a list is not a map — the store is keyed by provider name, so an array would derive no entry at all");
  assert.throws(() => deriveStoreFromModels({ providers: "greenpt" }), /no providers object/);
  assert.throws(() => deriveStoreFromModels({ providers: {} }), /zero providers/);
  assert.throws(() => deriveStoreFromModels({ providers: [] }), /no providers object/);
  assert.throws(() => deriveStoreFromModels({ providers: { x: { baseUrl: "not a url" } } }), /valid URL/);
  const alreadyProxied = JSON.parse(JSON.stringify(FIXTURE_MODELS));
  alreadyProxied.providers.greenpt.baseUrl = `http://llmproxy:8081/v1`;
  assert.throws(() => deriveStoreFromModels(alreadyProxied), /already points at the proxy/);
});

test("deriveStoreFromModels: a refusal names the producer and the remedy, not just the fault", () => {
  assert.throws(() => deriveStoreFromModels({}), /bin\/init-repo\.sh/, "the no-providers refusal names the file that writes one, so a caller with the wrong --models knows what to re-point at");
  assert.throws(() => deriveStoreFromModels({ providers: { x: { baseUrl: "not a url" } } }), /absolute http:\/\/ or https:\/\/ URL/);
});

test("proxyModelsDoc: an anthropic-messages provider gets the origin, so the SDK's own /v1/messages is not doubled", () => {
  const anthropicDoc = { providers: { claude: { api: "anthropic-messages", baseUrl: "https://api.anthropic.com", apiKey: "${ANTHROPIC_API_KEY}" } } };
  const store = deriveStoreFromModels(anthropicDoc);
  const out = proxyModelsDoc(anthropicDoc, store);
  assert.equal(out.providers.claude.baseUrl, "http://llmproxy:8081", "the Anthropic SDK appends /v1/messages to this base, so a /v1 suffix would double the prefix");
  assert.equal(new URL(out.providers.claude.baseUrl + "/v1/messages?beta=true").pathname, "/v1/messages");
  assert.equal(new URL("http://llmproxy:8081/v1" + "/v1/messages?beta=true").pathname, "/v1/v1/messages", "the uniform /v1 rewrite is what the proxy's allowlist denied");
  assert.equal(new URL(out.providers.claude.baseUrl + "/v1/models").pathname, "/v1/models");
});

test("proxyModelsDoc: proxy baseUrls + sentinel, keyless untouched, unknown provider refused", () => {
  const store = deriveStoreFromModels(FIXTURE_MODELS);
  const out = proxyModelsDoc(FIXTURE_MODELS, store);
  assert.equal(out.providers.greenpt.baseUrl, "http://llmproxy:8081/v1");
  assert.equal(out.providers.greenpt.apiKey, KEYLESS_SENTINEL);
  assert.equal(out.providers.kapitsa.baseUrl, "http://llmproxy:8082/v1");
  assert.equal(out.providers.kapitsa.apiKey, KEYLESS_SENTINEL);
  assert.equal(out.providers.splash.baseUrl, "http://llmproxy:8083/v1");
  assert.equal(out.providers.splash.apiKey, KEYLESS_SENTINEL);
  assert.equal(out.providers.tensorx.baseUrl, "http://llmproxy:8084/v1");
  assert.equal(out.providers.tensorx.apiKey, KEYLESS_SENTINEL);
  assert.equal(out.providers.greenpt.models[0].id, "glm-5.3-flash");
  const partial = { providers: { greenpt: { ...FIXTURE_MODELS.providers.greenpt } } };
  assert.throws(() => proxyModelsDoc(partial, deriveStoreFromModels({ providers: { kapitsa: FIXTURE_MODELS.providers.kapitsa } })), /no entry for provider 'greenpt'/);
});
