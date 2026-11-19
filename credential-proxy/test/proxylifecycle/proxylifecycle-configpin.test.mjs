import { test } from "node:test";
import assert from "node:assert/strict";
import { deriveStoreFromModels, haproxyConfig } from "../../src/proxylifecycle/proxylifecycle.mjs";
import { FIXTURE_MODELS } from "./proxylifecycle-fixture.mjs";
import { PINNED_HAPROXY_CONFIG } from "./proxylifecycle-configpin-fixture.mjs";

const KEYS = { GREENPT_API_KEY: "sk-greenpt-real", KAPITSA_API_KEY: "sk-kapitsa-real", TENSORX_API_KEY: "sk-tensorx-real" };

test("haproxyConfig: the 4-provider fixture config is pinned byte-for-byte (the render is a contract)", () => {
  const store = deriveStoreFromModels(FIXTURE_MODELS);
  const cfg = haproxyConfig(store, KEYS);
  assert.equal(cfg, PINNED_HAPROXY_CONFIG);
});
