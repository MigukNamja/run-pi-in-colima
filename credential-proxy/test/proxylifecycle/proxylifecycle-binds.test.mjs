import { test } from "node:test";
import assert from "node:assert/strict";
import { haproxyConfig } from "../../src/proxylifecycle/proxylifecycle.mjs";

const store = { providers: { anthropic: { upstream: "https://api.anthropic.com", port: 8081, api: "anthropic-messages", keyless: false } } };

test("no two listeners in the sidecar config bind the same port", () => {
  const cfg = haproxyConfig(store, { ANTHROPIC_API_KEY: "k" }, { npm: {} });
  const ports = [...cfg.matchAll(/^\s+bind \*:(\d+)/gm)].map((m) => m[1]);
  assert.ok(ports.includes("8081") && ports.includes("8444"));
  assert.equal(new Set(ports).size, ports.length, `duplicate bind in ${ports}`);
});
