import { test } from "node:test";
import assert from "node:assert/strict";
import { deriveStoreFromModels, haproxyConfig, loadKeys, loadStore } from "../../src/proxylifecycle/proxylifecycle.mjs";
import { FIXTURE_MODELS, tempDir, withEnv, writeStoreDir } from "./proxylifecycle-fixture.mjs";
import { rmSync } from "node:fs";

test("haproxyConfig: a real key in the store never reaches the generated config", async () => {
  const storeDir = tempDir("pl-store-");
  try {
    const secret = "sk-greenpt-VERYREAL-abc123XYZ";
    writeStoreDir(storeDir, deriveStoreFromModels({ providers: { greenpt: FIXTURE_MODELS.providers.greenpt } }), `GREENPT_API_KEY=${secret}\n`);
    const cfg = await withEnv({ GREENPT_API_KEY: secret }, () => haproxyConfig(loadStore(storeDir), loadKeys(storeDir)));
    assert.ok(!cfg.includes(secret), "the real key value must not appear in the generated config");
    assert.ok(!cfg.includes(`Bearer ${secret}`), "no Bearer-inlined key either");
  } finally {
    rmSync(storeDir, { recursive: true, force: true });
  }
});

test("haproxyConfig: a real key is rendered as the env placeholder the container expands", async () => {
  const storeDir = tempDir("pl-store-");
  try {
    const secret = "sk-greenpt-VERYREAL-abc123XYZ";
    writeStoreDir(storeDir, deriveStoreFromModels({ providers: { greenpt: FIXTURE_MODELS.providers.greenpt } }), `GREENPT_API_KEY=${secret}\n`);
    const cfg = await withEnv({ GREENPT_API_KEY: secret }, () => haproxyConfig(loadStore(storeDir), loadKeys(storeDir)));
    assert.ok(cfg.includes("${GREENPT_API_KEY}"), "the config references the env placeholder instead");
    assert.ok(!/^#|^\s+#/m.test(cfg), "the placeholder line carries no comment");
  } finally {
    rmSync(storeDir, { recursive: true, force: true });
  }
});

test("haproxyConfig: missing key value refuses before generation", () => {
  const store = deriveStoreFromModels(FIXTURE_MODELS);
  assert.throws(() => haproxyConfig(store, { GREENPT_API_KEY: "sk-greenpt-real" }), /needs a non-empty KAPITSA_API_KEY/);
  assert.throws(() => haproxyConfig(store, { GREENPT_API_KEY: "sk-greenpt-real", KAPITSA_API_KEY: "  " }), /non-empty KAPITSA_API_KEY/, "whitespace-only key must refuse — haproxy expands a missing var to an empty Bearer");
});

function fixtureConfig() {
  return haproxyConfig(deriveStoreFromModels(FIXTURE_MODELS), { GREENPT_API_KEY: "sk-greenpt-real", KAPITSA_API_KEY: "sk-kapitsa-real", TENSORX_API_KEY: "sk-tensorx-real" });
}

function listenBlocks(cfg) {
  const blocks = {};
  for (const section of ("\n" + cfg).split(/\n(?=listen )/).slice(1)) {
    blocks[section.split("\n")[0].replace("listen ", "")] = section;
  }
  return blocks;
}

test("haproxyConfig: every stored provider gets exactly one listen block", () => {
  const blocks = listenBlocks(fixtureConfig());
  assert.deepEqual(Object.keys(blocks).sort(), ["p_greenpt", "p_kapitsa", "p_splash", "p_tensorx"]);
});

test("haproxyConfig: no listener forwards a client-supplied forwarding header", () => {
  const cfg = fixtureConfig();
  for (const [name, block] of Object.entries(listenBlocks(cfg))) {
    assert.ok(block.includes("http-request del-header X-Forwarded- -m beg"), `${name} must strip client X-Forwarded-* (prefix match — the wildcard form is an exact name and matches nothing; caught in the offline 3.4-doc audit)`);
    assert.ok(block.includes("http-request del-header Forwarded"), `${name} must strip the RFC 7239 Forwarded header too`);
  }
  assert.ok(!/^\s*capture/m.test(cfg), "no capture directives — a future capture line would log credential-bearing headers");
});

test("haproxyConfig: the global block carries the experimental flag normalize-uri needs", () => {
  const globalBlock = fixtureConfig().split("\n\n").find((b) => b.startsWith("global"));
  assert.ok(globalBlock.includes("expose-experimental-directives"), "normalize-uri is an experimental directive — without the global flag every haproxy -c run rejects the config (caught live on haproxy 3.4.7)");
});

test("haproxyConfig: a keyed remote listener injects its Bearer and Host and never drops Authorization", () => {
  const greenpt = listenBlocks(fixtureConfig()).p_greenpt;
  assert.ok(greenpt.includes("bind *:8081"));
  assert.ok(greenpt.includes('http-request set-header Authorization "Bearer ${GREENPT_API_KEY}"'));
  assert.ok(greenpt.includes("http-request del-header x-api-key"), "keyed listeners strip client-supplied x-api-key so only the injected Bearer leaves");
  assert.ok(!greenpt.includes("del-header Authorization"));
  assert.ok(greenpt.includes("http-request set-header Host api.eu.greenpt.ai"));
  assert.ok(greenpt.includes("ssl verify required ca-file /etc/ssl/certs/ca-certificates.crt sni str(api.eu.greenpt.ai)"));
  assert.ok(greenpt.includes("!{ path_reg ^/v1/models$ }"));
  assert.ok(!greenpt.includes("/health"), "remote GET allowlist must not include local-only paths");
});

test("haproxyConfig: a local upstream is dialled plain HTTP with its own Bearer and Host", () => {
  const kapitsa = listenBlocks(fixtureConfig()).p_kapitsa;
  assert.ok(kapitsa.includes('http-request set-header Authorization "Bearer ${KAPITSA_API_KEY}"'));
  assert.ok(kapitsa.includes("http-request set-header Host host.docker.internal:8001"));
  const serverLine = kapitsa.split("\n").find((l) => l.includes("server upstream"));
  assert.ok(!/ssl/.test(serverLine), "local upstream must stay plain HTTP");
});

test("haproxyConfig: a keyless local listener strips Authorization and admits the local inference paths", () => {
  const splash = listenBlocks(fixtureConfig()).p_splash;
  assert.ok(splash.includes("http-request del-header Authorization"));
  assert.ok(splash.includes("http-request del-header x-api-key"));
  assert.ok(!splash.includes("set-header Authorization"));
  assert.ok(splash.includes("!{ path_reg ^/v1/embeddings$ }"), "a local upstream admits POST /v1/embeddings for zanity's semantic server");
  assert.ok(splash.includes("!{ path_reg ^/v1/systemone$ }"), "a local upstream admits POST /v1/systemone for zanity's infer server, the same way it admits embeddings for the semantic one");
  assert.ok(listenBlocks(fixtureConfig()).p_kapitsa.includes("!{ path_reg ^/v1/systemone$ }"));
});

test("haproxyConfig: a remote keyed listener never admits a local-only inference path", () => {
  const blocks = listenBlocks(fixtureConfig());
  for (const remote of ["p_greenpt", "p_tensorx"]) assert.ok(!blocks[remote].includes("embeddings"), `${remote} is a remote keyed upstream and never admits embeddings`);
  for (const remote of ["p_greenpt", "p_tensorx"]) assert.ok(!blocks[remote].includes("systemone"), `${remote} is a remote keyed upstream and never admits the System One path`);
});

test("haproxyConfig: the generated config is comment-free with the pinned timeouts", () => {
  const cfg = fixtureConfig();
  assert.ok(!/^#|^\s+#/m.test(cfg), "generated config must be comment-free");
  const defaults = cfg.split("\n\n").find((b) => b.startsWith("defaults"));
  assert.ok(defaults.includes("timeout client 10m") && defaults.includes("timeout server 10m") && defaults.includes("timeout connect 10s"));
});

test("haproxyConfig: every listener normalizes unconditionally, in the pinned order", () => {
  const cfg = fixtureConfig();
  const expectedNormalize = [
    "http-request normalize-uri fragment-strip",
    "http-request normalize-uri percent-decode-unreserved strict",
    "http-request normalize-uri path-merge-slashes",
    "http-request normalize-uri path-strip-dot",
    "http-request normalize-uri path-strip-dotdot full",
  ];
  const listeners = ("\n" + cfg).split(/\n(?=listen )/).slice(1);
  assert.equal(listeners.length, 4);
  for (const block of listeners) {
    const normalize = block.split("\n").map((l) => l.trim()).filter((l) => l.startsWith("http-request normalize-uri"));
    assert.deepEqual(normalize, expectedNormalize, "normalizer names + order are parser-pinned (haproxy 3.4 rejected 'merge-slashes'/'dot-segment' live); fragment first, decode strict before dot-strippers, merge before dotdot");
    assert.ok(!normalize.some((l) => l.includes(" if ")), "normalize rules must be unconditional");
  }
});

test("haproxyConfig: normalize first, then encoded-separator deny, then the method gate", () => {
  const lines = fixtureConfig().split("\n").map((l) => l.trim());
  const decodeIdx = lines.findIndex((l) => l === "http-request normalize-uri percent-decode-unreserved strict");
  const structIdx = lines.findIndex((l) => l === "http-request normalize-uri path-strip-dotdot full");
  const encDenyIdx = lines.findIndex((l) => l.startsWith("http-request deny") && l.includes("(%2f|%5c)"));
  assert.ok(decodeIdx >= 0, "percent-decode rule missing");
  assert.ok(structIdx > decodeIdx, "structural normalize must run after decode");
  assert.ok(encDenyIdx > structIdx, "encoded-separator deny must run after both normalizers");
  assert.ok(lines.some((l) => l === "http-request deny deny_status 403 if !METH_POST !METH_GET"));
});

test("haproxyConfig: the inference allowlist names the paths and keeps the admin ones denied", () => {
  const cfg = fixtureConfig();
  assert.ok(cfg.includes("!{ path_reg ^/v1/chat/completions$ }"));
  assert.ok(cfg.includes("!{ path_reg ^/v1/completions$ }"));
  assert.ok(cfg.includes("!{ path_reg ^/v1/messages$ }"), "the native Anthropic Messages inference path is admitted (#706) — key-management and file endpoints stay denied");
  assert.ok(!cfg.includes("path_reg ^/v1/organizations"), "vendor key-management endpoints stay denied");
  assert.ok(!cfg.includes("path_reg ^/v1/files"), "file/upload endpoints stay denied");
  assert.ok(cfg.includes("!{ path_reg ^/v1/models$ }"));
  assert.ok(!cfg.includes("path_reg -i ^/"), "allowlists stay case-sensitive");
});

test("haproxyConfig: the upstream scheme chooses TLS and the upstream host chooses locality — never the stored local flag", () => {
  const build = (upstream, local) => ({ version: 1, providers: { p: { upstream, port: 8081, apiKeyEnv: null, local } } });
  const serverLineOf = (cfg) => cfg.split("\n").find((l) => l.includes("server upstream"));
  let cfg = haproxyConfig(build("http://api.public.example/v1", true), {});
  assert.ok(!/ssl/.test(serverLineOf(cfg)), "an http:// upstream stays plaintext even when the stored flag says local");
  assert.ok(!cfg.includes("/health"), "locality follows the upstream host — a public host gets no local-only paths regardless of the flag");
  cfg = haproxyConfig(build("https://host.docker.internal:8443/v1", false), {});
  assert.ok(serverLineOf(cfg).includes("ssl verify required"), "an https:// upstream is dialled with TLS even when the stored flag says non-local");
  assert.ok(serverLineOf(cfg).includes("sni str(host.docker.internal)"));
  assert.ok(cfg.includes("!{ path_reg ^/health$ }"), "a local upstream host keeps the local-only GET admissions regardless of the flag");
  cfg = haproxyConfig(build("https://api.public.example/v1", "false"), {});
  assert.ok(serverLineOf(cfg).includes("ssl verify required"), "even a truthy garbage flag value cannot downgrade a public https upstream to plaintext — the scheme decides");
  assert.ok(!cfg.includes("/health"));
});

test("haproxyConfig: two providers that sanitize onto the same listener name are refused, not merged", () => {
  const entry = (port) => ({ upstream: "https://api.public.example/v1", port, apiKeyEnv: null });
  const store = { version: 1, providers: { "a.b": entry(8081), "a_b": entry(8082) } };
  assert.throws(() => haproxyConfig(store, {}), /claimed by more than one listener/, "a.b and a_b both sanitize to p_a_b — the build refuses instead of emitting two listen blocks under one name");
  const cfg = haproxyConfig({ version: 1, providers: { "a.b": entry(8081), "a-b": entry(8082) } }, {});
  assert.ok(cfg.includes("listen p_a_b") && cfg.includes("listen p_a-b"), "distinct sanitized names keep distinct listen blocks");
});

test("haproxyConfig: two listeners sharing one bind port are refused", () => {
  const entry = (port) => ({ upstream: "https://api.public.example/v1", port, apiKeyEnv: null });
  const store = { version: 1, providers: { alpha: entry(8081), beta: entry(8081) } };
  assert.throws(() => haproxyConfig(store, {}), /bind port 8081/, "two bind lines on one port — the second fails or shadows the first");
  assert.throws(() => haproxyConfig({ version: 1, providers: { alpha: entry(8444) } }, {}, { npm: {} }), /8444/, "a provider taking the npm TLS port is refused too");
});
