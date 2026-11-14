import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import {
  DEFAULT_PORT_BASE,
  HAPROXY_IMAGE,
  HAPROXY_MIN_VERSION,
  KEYLESS_SENTINEL,
  NETWORK_ALIAS,
  assignPorts,
  cliSmoke,
  deriveStoreFromModels,
  haproxyConfig,
  haproxyValidate,
  isLocalUpstream,
  loadKeys,
  loadStore,
  migrate,
  proxySmoke,
  parseEnvText,
  proxyModelsDoc,
  reapOrphans,
  startProxyLifecycle,
} from "../src/proxylifecycle.mjs";

const MODULE = resolve(import.meta.dirname, "..", "src", "proxylifecycle.mjs");

const FIXTURE_MODELS = {
  providers: {
    greenpt: { baseUrl: "https://api.eu.greenpt.ai/v1", api: "openai-completions", apiKey: "${GREENPT_API_KEY}", models: [{ id: "glm-5.3-flash" }] },
    kapitsa: { baseUrl: "http://host.docker.internal:8001/v1", api: "openai-completions", apiKey: "${KAPITSA_API_KEY}", models: [{ id: "qwen3-27b" }] },
    splash: { baseUrl: "http://host.docker.internal:8001/v1", api: "openai-completions", apiKey: KEYLESS_SENTINEL, models: [{ id: "splash" }] },
    tensorx: { baseUrl: "https://api.tensorx.example/v1", api: "openai-completions", apiKey: "${TENSORX_API_KEY}", models: [{ id: "tx-1" }] },
  },
};

const FIXTURE_ENV = [
  "GREENPT_API_KEY=sk-greenpt-real",
  "KAPITSA_API_KEY=sk-kapitsa-real",
  "TENSORX_API_KEY=sk-tensorx-real",
  "GH_TOKEN=gho-github-token",
  "TAILSCALE_AUTHKEY=tskey-auth-real",
  "",
].join("\n");

function tempDir(prefix) {
  return mkdtempSync(join(tmpdir(), prefix));
}

function writeModels(dir, doc = FIXTURE_MODELS) {
  const p = join(dir, "models.json");
  writeFileSync(p, JSON.stringify(doc, null, 2) + "\n");
  return p;
}

function writeEnv(dir, text = FIXTURE_ENV) {
  const p = join(dir, ".env");
  writeFileSync(p, text, { mode: 0o600 });
  return p;
}

test("parseEnvText: comments, blanks, quotes, malformed lines", () => {
  const env = parseEnvText("# leading comment\n\nFOO=bar\n  SPACED = spaced value \nQUOTED=\"double val\"\nSQ='single'\nNOEQUALSIGN\n=emptykey\nTAIL=x\n");
  assert.deepEqual(env, { FOO: "bar", SPACED: "spaced value", QUOTED: "double val", SQ: "single", TAIL: "x" });
});

test("isLocalUpstream: local hostname shapes vs remote", () => {
  assert.equal(isLocalUpstream("http://host.docker.internal:8001/v1"), true);
  assert.equal(isLocalUpstream("http://localhost:8000/v1"), true);
  assert.equal(isLocalUpstream("http://127.0.0.1:8000/v1"), true);
  assert.equal(isLocalUpstream("http://10.1.2.3:8000/v1"), true);
  assert.equal(isLocalUpstream("http://192.168.4.9:8000/v1"), true);
  assert.equal(isLocalUpstream("http://172.20.0.5:8000/v1"), true);
  assert.equal(isLocalUpstream("https://api.eu.greenpt.ai/v1"), false);
  assert.equal(isLocalUpstream("http://172.15.0.5:8000/v1"), false);
  assert.equal(isLocalUpstream("http://example.internal:8000/v1"), false);
});

test("assignPorts: alphabetical, sequential from base", () => {
  assert.deepEqual(assignPorts(["kapitsa", "splash", "greenpt"], 9000), { greenpt: 9000, kapitsa: 9001, splash: 9002 });
  assert.deepEqual(assignPorts(["a"], DEFAULT_PORT_BASE), { a: 8081 });
});

test("deriveStoreFromModels: env refs, sentinel, local flags, ports", () => {
  const store = deriveStoreFromModels(FIXTURE_MODELS);
  assert.equal(store.version, 1);
  assert.deepEqual(store.providers.greenpt, { port: 8081, upstream: "https://api.eu.greenpt.ai/v1", apiKeyEnv: "GREENPT_API_KEY", local: false });
  assert.deepEqual(store.providers.kapitsa, { port: 8082, upstream: "http://host.docker.internal:8001/v1", apiKeyEnv: "KAPITSA_API_KEY", local: true });
  assert.deepEqual(store.providers.splash, { port: 8083, upstream: "http://host.docker.internal:8001/v1", apiKeyEnv: null, local: true });
  assert.deepEqual(store.providers.tensorx, { port: 8084, upstream: "https://api.tensorx.example/v1", apiKeyEnv: "TENSORX_API_KEY", local: false });
  assert.equal(deriveStoreFromModels({ providers: { x: { baseUrl: "https://a/v1", apiKey: 42 } } }).providers.x.apiKeyEnv, null, "a non-string apiKey is absent, not an env reference — only strings can name an env var");
});

test("deriveStoreFromModels: refusals", () => {
  assert.throws(() => deriveStoreFromModels({ providers: { x: { baseUrl: "https://a/v1", apiKey: "sk-literal" } } }), /literal keys must never be copied/);
  assert.throws(() => deriveStoreFromModels({ providers: { x: { apiKey: "${X_API_KEY}" } } }), /has no baseUrl/);
  assert.throws(() => deriveStoreFromModels({ providers: {} }), /zero providers/);
  assert.throws(() => deriveStoreFromModels({ providers: { x: { baseUrl: "not a url" } } }), /valid URL/);
  const alreadyProxied = JSON.parse(JSON.stringify(FIXTURE_MODELS));
  alreadyProxied.providers.greenpt.baseUrl = `http://${NETWORK_ALIAS}:8081/v1`;
  assert.throws(() => deriveStoreFromModels(alreadyProxied), /already points at the proxy/);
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

test("haproxyConfig: unconditional normalize first, then encoded-separator deny, then method gate", () => {
  const store = deriveStoreFromModels(FIXTURE_MODELS);
  const cfg = haproxyConfig(store, { GREENPT_API_KEY: "sk-greenpt-real", KAPITSA_API_KEY: "sk-kapitsa-real", TENSORX_API_KEY: "sk-tensorx-real" });
  const lines = cfg.split("\n").map((l) => l.trim());
  const expectedNormalize = [
    "http-request normalize-uri fragment-strip",
    "http-request normalize-uri percent-decode-unreserved strict",
    "http-request normalize-uri path-merge-slashes",
    "http-request normalize-uri path-strip-dot",
    "http-request normalize-uri path-strip-dotdot full",
  ];
  const listenBlocks = ("\n" + cfg).split(/\n(?=listen )/).slice(1);
  assert.equal(listenBlocks.length, 4);
  for (const block of listenBlocks) {
    const normalize = block.split("\n").map((l) => l.trim()).filter((l) => l.startsWith("http-request normalize-uri"));
    assert.deepEqual(normalize, expectedNormalize, "normalizer names + order are parser-pinned (haproxy 3.4 rejected 'merge-slashes'/'dot-segment' live); fragment first, decode strict before dot-strippers, merge before dotdot");
  }
  const decodeIdx = lines.findIndex((l) => l === "http-request normalize-uri percent-decode-unreserved strict");
  const structIdx = lines.findIndex((l) => l === "http-request normalize-uri path-strip-dotdot full");
  const encDenyIdx = lines.findIndex((l) => l.startsWith("http-request deny") && l.includes("(%2f|%5c)"));
  assert.ok(decodeIdx >= 0, "percent-decode rule missing");
  assert.ok(structIdx > decodeIdx, "structural normalize must run after decode");
  assert.ok(encDenyIdx > structIdx, "encoded-separator deny must run after both normalizers");
  for (const l of lines) {
    if (l.startsWith("http-request normalize-uri")) assert.ok(!l.includes(" if "), "normalize rules must be unconditional");
  }
  assert.ok(lines.some((l) => l === "http-request deny deny_status 403 if !METH_POST !METH_GET"));
  assert.ok(cfg.includes("!{ path_reg ^/v1/chat/completions$ }"));
  assert.ok(cfg.includes("!{ path_reg ^/v1/completions$ }"));
  assert.ok(cfg.includes("!{ path_reg ^/v1/models$ }"));
  assert.ok(!cfg.includes("path_reg -i ^/"), "allowlists stay case-sensitive");
});

test("haproxyConfig: keyed vs keyless and local vs remote listeners", () => {
  const store = deriveStoreFromModels(FIXTURE_MODELS);
  const cfg = haproxyConfig(store, { GREENPT_API_KEY: "sk-greenpt-real", KAPITSA_API_KEY: "sk-kapitsa-real", TENSORX_API_KEY: "sk-tensorx-real" });
  const sections = ("\n" + cfg).split(/\n(?=listen )/).slice(1);
  const blocks = {};
  for (const section of sections) {
    blocks[section.split("\n")[0].replace("listen ", "")] = section;
  }
  assert.deepEqual(Object.keys(blocks).sort(), ["p_greenpt", "p_kapitsa", "p_splash", "p_tensorx"]);
  for (const [name, block] of Object.entries(blocks)) {
    assert.ok(block.includes("http-request del-header X-Forwarded- -m beg"), `${name} must strip client X-Forwarded-* (prefix match — the wildcard form is an exact name and matches nothing; caught in the offline 3.4-doc audit)`);
    assert.ok(block.includes("http-request del-header Forwarded"), `${name} must strip the RFC 7239 Forwarded header too`);
  }
  assert.ok(!/^\s*capture/m.test(cfg), "no capture directives — a future capture line would log credential-bearing headers");
  const globalBlock = cfg.split("\n\n").find((b) => b.startsWith("global"));
  assert.ok(globalBlock.includes("expose-experimental-directives"), "normalize-uri is an experimental directive — without the global flag every haproxy -c run rejects the config (caught live on haproxy 3.4.7)");
  const greenpt = blocks.p_greenpt;
  assert.ok(greenpt.includes("bind *:8081"));
  assert.ok(greenpt.includes('http-request set-header Authorization "Bearer ${GREENPT_API_KEY}"'));
  assert.ok(greenpt.includes("http-request del-header x-api-key"), "keyed listeners strip client-supplied x-api-key so only the injected Bearer leaves");
  assert.ok(!greenpt.includes("del-header Authorization"));
  assert.ok(greenpt.includes("http-request set-header Host api.eu.greenpt.ai"));
  assert.ok(greenpt.includes("ssl verify required ca-file /etc/ssl/certs/ca-certificates.crt sni str(api.eu.greenpt.ai)"));
  assert.ok(greenpt.includes("!{ path_reg ^/v1/models$ }"));
  assert.ok(!greenpt.includes("/health"), "remote GET allowlist must not include local-only paths");
  const kapitsa = blocks.p_kapitsa;
  assert.ok(kapitsa.includes('http-request set-header Authorization "Bearer ${KAPITSA_API_KEY}"'));
  assert.ok(kapitsa.includes("http-request set-header Host host.docker.internal:8001"));
  const serverLine = kapitsa.split("\n").find((l) => l.includes("server upstream"));
  assert.ok(!/ssl/.test(serverLine), "local upstream must stay plain HTTP");
  const splash = blocks.p_splash;
  assert.ok(splash.includes("http-request del-header Authorization"));
  assert.ok(splash.includes("http-request del-header x-api-key"));
  assert.ok(!splash.includes("set-header Authorization"));
  assert.ok(!/^#|^\s+#/m.test(cfg), "generated config must be comment-free");
  const defaults = cfg.split("\n\n").find((b) => b.startsWith("defaults"));
  assert.ok(defaults.includes("timeout client 10m") && defaults.includes("timeout server 10m") && defaults.includes("timeout connect 10s"));
});

test("haproxyConfig: the 4-provider fixture config is pinned byte-for-byte (the render is a contract)", () => {
  const store = deriveStoreFromModels(FIXTURE_MODELS);
  const cfg = haproxyConfig(store, { GREENPT_API_KEY: "sk-greenpt-real", KAPITSA_API_KEY: "sk-kapitsa-real", TENSORX_API_KEY: "sk-tensorx-real" });
  assert.equal(cfg, `global
  log stdout format raw local0
  maxconn 256
  expose-experimental-directives

defaults
  log global
  mode http
  option httplog
  option dontlognull
  timeout http-request 10s
  timeout connect 10s
  timeout client 10m
  timeout server 10m

listen p_greenpt
  bind *:8081
  http-request normalize-uri fragment-strip
  http-request normalize-uri percent-decode-unreserved strict
  http-request normalize-uri path-merge-slashes
  http-request normalize-uri path-strip-dot
  http-request normalize-uri path-strip-dotdot full
  http-request deny deny_status 403 if { path_reg -i (%2f|%5c) }
  http-request deny deny_status 403 if !METH_POST !METH_GET
  http-request deny deny_status 403 if METH_POST !{ path_reg ^/v1/chat/completions$ } !{ path_reg ^/v1/completions$ }
  http-request deny deny_status 403 if METH_GET !{ path_reg ^/v1/models$ }
  http-request del-header X-Forwarded- -m beg
  http-request del-header Forwarded
  http-request set-header Host api.eu.greenpt.ai
  http-request set-header Authorization "Bearer \${GREENPT_API_KEY}"
  http-request del-header x-api-key
  server upstream api.eu.greenpt.ai:443 ssl verify required ca-file /etc/ssl/certs/ca-certificates.crt sni str(api.eu.greenpt.ai)

listen p_kapitsa
  bind *:8082
  http-request normalize-uri fragment-strip
  http-request normalize-uri percent-decode-unreserved strict
  http-request normalize-uri path-merge-slashes
  http-request normalize-uri path-strip-dot
  http-request normalize-uri path-strip-dotdot full
  http-request deny deny_status 403 if { path_reg -i (%2f|%5c) }
  http-request deny deny_status 403 if !METH_POST !METH_GET
  http-request deny deny_status 403 if METH_POST !{ path_reg ^/v1/chat/completions$ } !{ path_reg ^/v1/completions$ }
  http-request deny deny_status 403 if METH_GET !{ path_reg ^/v1/models$ } !{ path_reg ^/health$ } !{ path_reg ^/props$ }
  http-request del-header X-Forwarded- -m beg
  http-request del-header Forwarded
  http-request set-header Host host.docker.internal:8001
  http-request set-header Authorization "Bearer \${KAPITSA_API_KEY}"
  http-request del-header x-api-key
  server upstream host.docker.internal:8001

listen p_splash
  bind *:8083
  http-request normalize-uri fragment-strip
  http-request normalize-uri percent-decode-unreserved strict
  http-request normalize-uri path-merge-slashes
  http-request normalize-uri path-strip-dot
  http-request normalize-uri path-strip-dotdot full
  http-request deny deny_status 403 if { path_reg -i (%2f|%5c) }
  http-request deny deny_status 403 if !METH_POST !METH_GET
  http-request deny deny_status 403 if METH_POST !{ path_reg ^/v1/chat/completions$ } !{ path_reg ^/v1/completions$ }
  http-request deny deny_status 403 if METH_GET !{ path_reg ^/v1/models$ } !{ path_reg ^/health$ } !{ path_reg ^/props$ }
  http-request del-header X-Forwarded- -m beg
  http-request del-header Forwarded
  http-request set-header Host host.docker.internal:8001
  http-request del-header Authorization
  http-request del-header x-api-key
  server upstream host.docker.internal:8001

listen p_tensorx
  bind *:8084
  http-request normalize-uri fragment-strip
  http-request normalize-uri percent-decode-unreserved strict
  http-request normalize-uri path-merge-slashes
  http-request normalize-uri path-strip-dot
  http-request normalize-uri path-strip-dotdot full
  http-request deny deny_status 403 if { path_reg -i (%2f|%5c) }
  http-request deny deny_status 403 if !METH_POST !METH_GET
  http-request deny deny_status 403 if METH_POST !{ path_reg ^/v1/chat/completions$ } !{ path_reg ^/v1/completions$ }
  http-request deny deny_status 403 if METH_GET !{ path_reg ^/v1/models$ }
  http-request del-header X-Forwarded- -m beg
  http-request del-header Forwarded
  http-request set-header Host api.tensorx.example
  http-request set-header Authorization "Bearer \${TENSORX_API_KEY}"
  http-request del-header x-api-key
  server upstream api.tensorx.example:443 ssl verify required ca-file /etc/ssl/certs/ca-certificates.crt sni str(api.tensorx.example)
`);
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

test("haproxyConfig: missing key value refuses before generation", () => {
  const store = deriveStoreFromModels(FIXTURE_MODELS);
  assert.throws(() => haproxyConfig(store, { GREENPT_API_KEY: "sk-greenpt-real" }), /needs a non-empty KAPITSA_API_KEY/);
  assert.throws(() => haproxyConfig(store, { GREENPT_API_KEY: "sk-greenpt-real", KAPITSA_API_KEY: "  " }), /non-empty KAPITSA_API_KEY/, "whitespace-only key must refuse — haproxy expands a missing var to an empty Bearer");
});

test("haproxyValidate: local haproxy happy path, version floor, parse failure, no-tool refusal", () => {
  const stubDir = tempDir("pl-stub-");
  const store = deriveStoreFromModels({ providers: { greenpt: FIXTURE_MODELS.providers.greenpt } });
  const config = haproxyConfig(store, { GREENPT_API_KEY: "sk-greenpt-real" });
  try {
    const stub = (versionLine, checkStatus) =>
      writeFileSync(
        join(stubDir, "haproxy"),
        `#!/bin/sh
case "$1" in
  -v) echo "${versionLine}" ;;
  -c) if [ "${checkStatus}" = "fail" ]; then echo "configuration file has errors" >&2; exit 1; fi
      echo "Configuration file is valid" ;;
esac
exit 0
`,
        { mode: 0o755 },
      );
    stub("HAProxy version 3.4.7-a1b2c3 2025/11/25");
    let res = haproxyValidate(config, { path: stubDir });
    assert.deepEqual(res, { tool: "haproxy", version: "3.4.7-a1b2c3" });
    stub(`HAProxy version ${HAPROXY_MIN_VERSION}.9 floor-ok`);
    assert.deepEqual(haproxyValidate(config, { path: stubDir }), { tool: "haproxy", version: `${HAPROXY_MIN_VERSION}.9` });
    stub("HAProxy version 2.4.25 old");
    assert.throws(() => haproxyValidate(config, { path: stubDir }), new RegExp(`normalize-uri needs >= ${HAPROXY_MIN_VERSION.replace(".", "\\.")}`));
    stub("HAProxy version 3.4.7", "fail");
    assert.throws(() => haproxyValidate(config, { path: stubDir }), /rejected the generated config[\s\S]*configuration file has errors/);
    stub("not a version banner at all");
    assert.throws(() => haproxyValidate(config, { path: stubDir }), /could not read the local haproxy version/);
    assert.throws(() => haproxyValidate(config, { path: join(stubDir, "empty") }), /no haproxy on PATH and docker unavailable/);
  } finally {
    rmSync(stubDir, { recursive: true, force: true });
  }
});

test("haproxyValidate: env-file vars reach the local haproxy process env", () => {
  const stubDir = tempDir("pl-stub-env-");
  const envDir = tempDir("pl-env-");
  try {
    writeFileSync(
      join(stubDir, "haproxy"),
      '#!/bin/sh\ncase "$1" in\n  -v) echo "HAProxy version 3.4.7 envcheck" ;;\n  -c) if [ "$GREENPT_API_KEY" = "sk-greenpt-real-from-envfile" ]; then echo "Configuration file is valid"; else echo "env not expanded" >&2; exit 1; fi ;;\nesac\nexit 0\n',
      { mode: 0o755 },
    );
    writeFileSync(join(envDir, "keys.env"), "GREENPT_API_KEY=sk-greenpt-real-from-envfile\n", { mode: 0o600 });
    const store = deriveStoreFromModels({ providers: { greenpt: FIXTURE_MODELS.providers.greenpt } });
    const config = haproxyConfig(store, { GREENPT_API_KEY: "sk-greenpt-real-from-envfile" });
    assert.deepEqual(haproxyValidate(config, { path: stubDir, envFile: join(envDir, "keys.env") }), { tool: "haproxy", version: "3.4.7" });
    assert.throws(() => haproxyValidate(config, { path: stubDir }), /env not expanded/);
  } finally {
    rmSync(stubDir, { recursive: true, force: true });
    rmSync(envDir, { recursive: true, force: true });
  }
});

test("haproxyValidate: a parse-failure message echoing an expanded key value is redacted", () => {
  const stubDir = tempDir("pl-stub-redact-");
  const envDir = tempDir("pl-env-redact-");
  try {
    const sentinel = "SK-LEAKY-EXPANDED-VALUE-12345";
    writeFileSync(
      join(stubDir, "haproxy"),
      `#!/bin/sh
case "$1" in
  -v) echo "HAProxy version 3.4.7 redact-probe" ;;
  -c) echo "parsing [haproxy.cfg:12]: 'http-request set-header Authorization Bearer ${sentinel}' : unknown argument" >&2; exit 1 ;;
esac
exit 0
`,
      { mode: 0o755 },
    );
    writeFileSync(join(envDir, "keys.env"), `GREENPT_API_KEY=${sentinel}\n`, { mode: 0o600 });
    const store = deriveStoreFromModels({ providers: { greenpt: FIXTURE_MODELS.providers.greenpt } });
    const config = haproxyConfig(store, { GREENPT_API_KEY: sentinel });
    try {
      haproxyValidate(config, { path: stubDir, envFile: join(envDir, "keys.env") });
      assert.fail("expected the parse failure to throw");
    } catch (e) {
      const msg = String(e.message);
      assert.ok(!msg.includes(sentinel), "the thrown message must not carry the expanded key value");
      assert.ok(msg.includes("<redacted:GREENPT_API_KEY>"), "the thrown message must carry the redacted marker");
      assert.ok(msg.includes("parsing [haproxy.cfg:12]"), "diagnostic context must survive redaction");
    }
  } finally {
    rmSync(stubDir, { recursive: true, force: true });
    rmSync(envDir, { recursive: true, force: true });
  }
});

test("haproxyValidate: docker branch passes --env-file to the certifying run", () => {
  const stubDir = tempDir("pl-stub-dkr-");
  const envDir = tempDir("pl-env-dkr-");
  try {
    writeFileSync(
      join(stubDir, "docker"),
      '#!/bin/sh\nif [ "$3" = "-i" ]; then\n  found=0\n  for a in "$@"; do [ "$a" = "--env-file" ] && found=1; done\n  if [ "$found" = "0" ]; then echo "env-file missing" >&2; exit 1; fi\n  exit 0\nfi\necho "HAProxy version 3.4.7 stub"\nexit 0\n',
      { mode: 0o755 },
    );
    writeFileSync(join(envDir, "keys.env"), "GREENPT_API_KEY=sk-greenpt-real\n", { mode: 0o600 });
    const store = deriveStoreFromModels({ providers: { greenpt: FIXTURE_MODELS.providers.greenpt } });
    const config = haproxyConfig(store, { GREENPT_API_KEY: "sk-greenpt-real" });
    assert.deepEqual(haproxyValidate(config, { path: stubDir, envFile: join(envDir, "keys.env") }), { tool: "docker", version: "3.4.7" });
  } finally {
    rmSync(stubDir, { recursive: true, force: true });
    rmSync(envDir, { recursive: true, force: true });
  }
});

function fakeDocker(pairs = []) {
  const calls = [];
  const fn = (args) => {
    const key = args.join(" ");
    calls.push(args);
    for (const [pattern, value] of pairs) {
      if (key.includes(pattern)) {
        if (value instanceof Error) throw value;
        return value;
      }
    }
    return "";
  };
  fn.calls = calls;
  return fn;
}

function tarOf(content, name = "usr/local/etc/haproxy/haproxy.cfg", mode = 0o644) {
  const header = Buffer.alloc(512);
  header.write(name, 0);
  header.write(mode.toString(8).padStart(7, "0") + "\0", 100, "ascii");
  header.write(content.length.toString(8).padStart(11, "0") + " ", 124, "ascii");
  header.write("ustar", 257, "ascii");
  header.write("00", 263, "ascii");
  const data = Buffer.from(content, "utf8");
  const pad = Buffer.alloc((512 - (data.length % 512)) % 512);
  return Buffer.concat([header, data, pad]).toString("latin1");
}

function tarOfWithPax(content, name = "usr/local/etc/haproxy/haproxy.cfg") {
  const paxBody = Buffer.from(`30 path=${name}\n`, "utf8");
  const paxHeader = Buffer.alloc(512);
  paxHeader.write("pax", 0);
  paxHeader.write(paxBody.length.toString(8).padStart(11, "0") + " ", 124, "ascii");
  paxHeader.write("x", 156, "ascii");
  paxHeader.write("ustar", 257, "ascii");
  paxHeader.write("00", 263, "ascii");
  const paxPad = Buffer.alloc((512 - (paxBody.length % 512)) % 512);
  const fileHeader = Buffer.alloc(512);
  fileHeader.write(name, 0);
  fileHeader.write((0o644).toString(8).padStart(7, "0") + "\0", 100, "ascii");
  fileHeader.write(content.length.toString(8).padStart(11, "0") + " ", 124, "ascii");
  fileHeader.write("0", 156, "ascii");
  fileHeader.write("ustar", 257, "ascii");
  fileHeader.write("00", 263, "ascii");
  const data = Buffer.from(content, "utf8");
  const pad = Buffer.alloc((512 - (data.length % 512)) % 512);
  return Buffer.concat([paxHeader, paxBody, paxPad, fileHeader, data, pad]).toString("latin1");
}

test("loadStore/loadKeys: refusal shapes", () => {
  const dir = tempDir("pl-store-");
  try {
    assert.throws(() => loadStore(dir), /bin\/bootstrap-store\.sh once[\s\S]*bin\/migrate-proxy-stage1\.sh/);
    writeFileSync(join(dir, "providers.json"), "{not json");
    assert.throws(() => loadStore(dir), /not valid JSON/);
    writeFileSync(join(dir, "providers.json"), JSON.stringify({ version: 2, providers: { a: { upstream: "https://x/v1", port: 8081 } } }));
    assert.throws(() => loadStore(dir), /version-1 provider store/);
    writeFileSync(join(dir, "providers.json"), JSON.stringify({ version: 1, providers: { a: { upstream: "https://x/v1", port: 80 } } }));
    assert.throws(() => loadStore(dir), /invalid port/);
    writeFileSync(join(dir, "providers.json"), JSON.stringify({ version: 1, providers: { a: { upstream: "https://x/v1", port: 8081, local: "false" } } }));
    assert.throws(() => loadStore(dir), /local must be true or false \(got "false"\)/, "a stringy boolean is a refusal, never a truthy transport switch");
    writeFileSync(join(dir, "providers.json"), JSON.stringify({ version: 1, providers: { a: { upstream: "https://x/v1", port: 8081, apiKeyEnv: "1BAD NAME" } } }));
    assert.throws(() => loadStore(dir), /apiKeyEnv must be a NAME-shaped env identifier or null \(got "1BAD NAME"\)/);
    writeFileSync(join(dir, "providers.json"), JSON.stringify({ version: 1, providers: { a: { upstream: "https://x/v1", port: 8081, apiKeyEnv: "" } } }));
    assert.throws(() => loadStore(dir), /apiKeyEnv/);
    writeFileSync(join(dir, "providers.json"), JSON.stringify({ version: 1, providers: { a: { upstream: "ftp://x/v1", port: 8081 } } }));
    assert.throws(() => loadStore(dir), /http:\/\/ or https:\/\//);
    writeFileSync(join(dir, "providers.json"), JSON.stringify({ version: 1, providers: { a: { upstream: "not a url at all", port: 8081 } } }));
    assert.throws(() => loadStore(dir), /is not a valid URL/, "a malformed upstream refuses at load as ProxyConfigError, not a raw TypeError at config generation");
    writeFileSync(join(dir, "providers.json"), JSON.stringify({ version: 1, providers: { a: { upstream: "https://x/v1", port: 8081, local: true, apiKeyEnv: "OK_NAME_1" } } }));
    assert.equal(loadStore(dir).providers.a.local, true, "a bare boolean local and a NAME-shaped apiKeyEnv load clean");
    assert.throws(() => loadKeys(dir), /no provider key file at .*provider-keys\.env — run bin\/migrate-proxy-stage1\.sh/);
    const keysFile = join(dir, "provider-keys.env");
    writeFileSync(keysFile, "K=v\n", { mode: 0o644 });
    assert.throws(() => loadKeys(dir), /not 0600/);
    chmodSync(keysFile, 0o600);
    writeFileSync(keysFile, "K=\n");
    assert.throws(() => loadKeys(dir), /empty value/);
    writeFileSync(keysFile, "K=v\n");
    assert.deepEqual(loadKeys(dir), { K: "v" });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("migrate: fresh migration moves keys into the store, proxies models.json, scopes .env, backs up", () => {
  const dir = tempDir("pl-migrate-");
  const storeDir = tempDir("pl-store-");
  try {
    const modelsPath = writeModels(dir);
    const envPath = writeEnv(dir);
    const plan = migrate({ modelsPath, envPath, storeDir });
    assert.equal(plan.fresh, true);
    assert.deepEqual(plan.providers, ["greenpt", "kapitsa", "splash", "tensorx"]);
    assert.deepEqual(plan.removedEnvKeys, ["GREENPT_API_KEY", "KAPITSA_API_KEY", "TENSORX_API_KEY"]);
    const store = loadStore(storeDir);
    assert.equal(store.providers.greenpt.upstream, "https://api.eu.greenpt.ai/v1");
    const keys = loadKeys(storeDir);
    assert.deepEqual(keys, { GREENPT_API_KEY: "sk-greenpt-real", KAPITSA_API_KEY: "sk-kapitsa-real", TENSORX_API_KEY: "sk-tensorx-real" });
    for (const f of ["providers.json", "provider-keys.env"]) {
      assert.equal(statSync(join(storeDir, f)).mode & 0o777, 0o600, `${f} must be 0600`);
    }
    const models = JSON.parse(readFileSync(modelsPath, "utf8"));
    assert.equal(models.providers.greenpt.baseUrl, "http://llmproxy:8081/v1");
    assert.equal(models.providers.greenpt.apiKey, KEYLESS_SENTINEL);
    assert.equal(models.providers.kapitsa.baseUrl, "http://llmproxy:8082/v1");
    assert.equal(models.providers.splash.baseUrl, "http://llmproxy:8083/v1");
    assert.equal(models.providers.tensorx.baseUrl, "http://llmproxy:8084/v1");
    const envAfter = readFileSync(envPath, "utf8");
    assert.ok(!envAfter.includes("GREENPT_API_KEY"));
    assert.ok(!envAfter.includes("TENSORX_API_KEY"));
    assert.ok(envAfter.includes("GH_TOKEN=gho-github-token"));
    assert.ok(envAfter.includes("TAILSCALE_AUTHKEY=tskey-auth-real"));
    const backup = readFileSync(join(storeDir, ".env.pre-proxy.bak"), "utf8");
    assert.ok(backup.includes("GREENPT_API_KEY=sk-greenpt-real"));
    const plan2 = migrate({ modelsPath, envPath, storeDir });
    assert.equal(plan2.fresh, false);
    assert.equal(plan2.modelsRewritten, false);
    assert.deepEqual(plan2.removedEnvKeys, []);
    const envAgain = readFileSync(envPath, "utf8");
    assert.ok(envAgain.includes("GH_TOKEN=gho-github-token"));
  } finally {
    rmSync(dir, { recursive: true, force: true });
    rmSync(storeDir, { recursive: true, force: true });
  }
});

test("migrate: a rotated key re-pasted into .env extends the store — adopted, stripped, backup refreshed", () => {
  const dir = tempDir("pl-rot-");
  const storeDir = tempDir("pl-rot-store-");
  try {
    const modelsPath = writeModels(dir);
    const envPath = writeEnv(dir);
    migrate({ modelsPath, envPath, storeDir });
    const backupBefore = readFileSync(join(storeDir, ".env.pre-proxy.bak"), "utf8");
    assert.ok(backupBefore.includes("GREENPT_API_KEY=sk-greenpt-real"));
    const rotated = FIXTURE_ENV.replace("GREENPT_API_KEY=sk-greenpt-real", "GREENPT_API_KEY=sk-greenpt-ROTATED");
    writeFileSync(envPath, rotated, { mode: 0o600 });
    const plan = migrate({ modelsPath, envPath, storeDir });
    assert.equal(plan.fresh, false);
    assert.deepEqual(plan.updatedKeys, ["GREENPT_API_KEY"], "the rotated value is adopted into the store, not ignored");
    assert.deepEqual(plan.removedEnvKeys, ["GREENPT_API_KEY", "KAPITSA_API_KEY", "TENSORX_API_KEY"]);
    assert.deepEqual(loadKeys(storeDir), { GREENPT_API_KEY: "sk-greenpt-ROTATED", KAPITSA_API_KEY: "sk-kapitsa-real", TENSORX_API_KEY: "sk-tensorx-real" }, "the store holds the rotated value; unrotated keys are untouched");
    const envAfter = readFileSync(envPath, "utf8");
    assert.ok(!envAfter.includes("GREENPT_API_KEY"), "the rotated line is stripped after adoption");
    assert.ok(envAfter.includes("GH_TOKEN=gho-github-token"));
    const backupAfter = readFileSync(join(storeDir, ".env.pre-proxy.bak"), "utf8");
    assert.ok(backupAfter.includes("GREENPT_API_KEY=sk-greenpt-ROTATED"), "the backup refreshes so the rotated value also survives outside the store");
    assert.ok(!backupAfter.includes("sk-greenpt-real"), "the refreshed backup reflects the env as it stood before this pass");
    assert.notEqual(backupBefore, backupAfter);
    const plan2 = migrate({ modelsPath, envPath, storeDir });
    assert.deepEqual(plan2.updatedKeys, []);
    assert.deepEqual(plan2.removedEnvKeys, []);
    assert.equal(readFileSync(join(storeDir, ".env.pre-proxy.bak"), "utf8"), backupAfter, "a verify-only pass leaves the backup untouched");
  } finally {
    rmSync(dir, { recursive: true, force: true });
    rmSync(storeDir, { recursive: true, force: true });
  }
});

test("migrate: a verify-only pass with no backup on disk writes no backup — the next key-moving pass re-creates it", () => {
  const dir = tempDir("pl-verify-nobak-");
  const storeDir = tempDir("pl-verify-nobak-store-");
  try {
    const modelsPath = writeModels(dir);
    const envPath = writeEnv(dir);
    migrate({ modelsPath, envPath, storeDir });
    const backupPath = join(storeDir, ".env.pre-proxy.bak");
    const strippedEnv = readFileSync(envPath, "utf8");
    rmSync(backupPath);
    const modelsBefore = readFileSync(modelsPath, "utf8");
    const plan = migrate({ modelsPath, envPath, storeDir });
    assert.equal(plan.fresh, false);
    assert.deepEqual(plan.updatedKeys, []);
    assert.ok(!existsSync(backupPath), "a pass that strips nothing creates no backup — pure verify writes no new state");
    assert.equal(readFileSync(envPath, "utf8"), strippedEnv);
    assert.equal(readFileSync(modelsPath, "utf8"), modelsBefore);
    writeFileSync(envPath, `${strippedEnv}TENSORX_API_KEY=sk-tensorx-ROTATED\n`, { mode: 0o600 });
    migrate({ modelsPath, envPath, storeDir });
    const backupRecreated = readFileSync(backupPath, "utf8");
    assert.ok(backupRecreated.includes("TENSORX_API_KEY=sk-tensorx-ROTATED"), "the next key-moving pass re-creates the backup from the env as it stood before that pass");
    assert.ok(!readFileSync(envPath, "utf8").includes("TENSORX_API_KEY"), "the rotated line is stripped again after adoption");
  } finally {
    rmSync(dir, { recursive: true, force: true });
    rmSync(storeDir, { recursive: true, force: true });
  }
});

test("migrate: the CLI reports created, extended, and verified passes apart", () => {
  const dir = tempDir("pl-rot-cli-");
  const storeDir = tempDir("pl-rot-cli-store-");
  try {
    const modelsPath = writeModels(dir);
    const envPath = writeEnv(dir);
    let r = spawnSync("node", [MODULE, "migrate", "--models", modelsPath, "--env", envPath, "--store-dir", storeDir], { encoding: "utf8" });
    assert.equal(r.status, 0, r.stderr);
    assert.ok(r.stdout.includes("store created"));
    writeFileSync(envPath, FIXTURE_ENV.replace("GREENPT_API_KEY=sk-greenpt-real", "GREENPT_API_KEY=sk-greenpt-ROTATED"), { mode: 0o600 });
    r = spawnSync("node", [MODULE, "migrate", "--models", modelsPath, "--env", envPath, "--store-dir", storeDir], { encoding: "utf8" });
    assert.equal(r.status, 0, r.stderr);
    assert.ok(r.stdout.includes("store extended"), r.stdout);
    assert.ok(r.stdout.includes("store keys updated from the env file [GREENPT_API_KEY]"), r.stdout);
    r = spawnSync("node", [MODULE, "migrate", "--models", modelsPath, "--env", envPath, "--store-dir", storeDir], { encoding: "utf8" });
    assert.equal(r.status, 0, r.stderr);
    assert.ok(r.stdout.includes("store verified"), r.stdout);
    assert.ok(!r.stdout.includes("store keys updated"), r.stdout);
  } finally {
    rmSync(dir, { recursive: true, force: true });
    rmSync(storeDir, { recursive: true, force: true });
  }
});

test("migrate: re-run over a loose store refuses loudly, keeps the check posture", () => {
  const dir = tempDir("pl-harden-");
  const storeDir = tempDir("pl-store-harden-");
  try {
    mkdirSync(storeDir, { recursive: true });
    const looseStore = { version: 1, providers: { greenpt: { upstream: "https://api.eu.greenpt.ai/v1", port: 8081, apiKeyEnv: "GREENPT_API_KEY" } } };
    writeFileSync(join(storeDir, "providers.json"), JSON.stringify(looseStore, null, 2), { mode: 0o644 });
    writeFileSync(join(storeDir, "provider-keys.env"), "GREENPT_API_KEY=sk-greenpt-real\n", { mode: 0o644 });
    const modelsPath = writeModels(dir, { providers: { greenpt: FIXTURE_MODELS.providers.greenpt } });
    const envPath = writeEnv(dir);
    assert.throws(() => migrate({ modelsPath, envPath, storeDir }), /not 0600/);
    assert.equal(statSync(join(storeDir, "provider-keys.env")).mode & 0o777, 0o644, "a loose store file must not be silently rewritten by a refused re-run");
  } finally {
    rmSync(dir, { recursive: true, force: true });
    rmSync(storeDir, { recursive: true, force: true });
  }
});

test("migrate: fresh migration over a pre-existing loose key file hardens it to 0600", () => {
  const dir = tempDir("pl-harden-fresh-");
  const storeDir = tempDir("pl-store-harden-fresh-");
  try {
    mkdirSync(storeDir, { recursive: true });
    writeFileSync(join(storeDir, "provider-keys.env"), "STALE=stale\n", { mode: 0o644 });
    const modelsPath = writeModels(dir);
    const envPath = writeEnv(dir);
    const plan = migrate({ modelsPath, envPath, storeDir });
    assert.equal(plan.fresh, true);
    for (const f of ["providers.json", "provider-keys.env"]) {
      assert.equal(statSync(join(storeDir, f)).mode & 0o777, 0o600, `${f} must be 0600 after a fresh migration over a pre-existing loose file`);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
    rmSync(storeDir, { recursive: true, force: true });
  }
});

test("migrate: dry-run touches nothing", () => {
  const dir = tempDir("pl-dry-");
  const storeDir = tempDir("pl-store-");
  try {
    const modelsPath = writeModels(dir);
    const envPath = writeEnv(dir);
    const plan = migrate({ modelsPath, envPath, storeDir, dryRun: true });
    assert.equal(plan.fresh, true);
    assert.ok(!existsSync(join(storeDir, "providers.json")), "dry-run must not create the store");
    assert.ok(readFileSync(envPath, "utf8").includes("GREENPT_API_KEY"));
    assert.ok(!JSON.parse(readFileSync(modelsPath, "utf8")).providers.greenpt.baseUrl.includes("llmproxy"));
  } finally {
    rmSync(dir, { recursive: true, force: true });
    rmSync(storeDir, { recursive: true, force: true });
  }
});

test("migrate: refusals — missing key, literal apiKey, provider absent from existing store", () => {
  const dir = tempDir("pl-ref-");
  const storeDir = tempDir("pl-store-");
  try {
    const partialEnv = writeEnv(dir, "GH_TOKEN=gho-x\nGREENPT_API_KEY=sk-real\n");
    const modelsPath = writeModels(dir);
    assert.throws(() => migrate({ modelsPath, envPath: partialEnv, storeDir }), /needs KAPITSA_API_KEY/);
    assert.ok(!existsSync(join(storeDir, "providers.json")), "refused migration must not create the store");
    const literalModels = JSON.parse(JSON.stringify(FIXTURE_MODELS));
    literalModels.providers.greenpt.apiKey = "sk-literal";
    writeFileSync(modelsPath, JSON.stringify(literalModels, null, 2));
    assert.throws(() => migrate({ modelsPath, envPath: partialEnv, storeDir }), /literal keys must never be copied/);
    writeEnv(dir);
    writeModels(dir);
    migrate({ modelsPath, envPath: join(dir, ".env"), storeDir });
    const extraModels = JSON.parse(JSON.stringify(FIXTURE_MODELS));
    extraModels.providers.newguy = { baseUrl: "https://new.example/v1", apiKey: "${NEW_API_KEY}" };
    writeFileSync(modelsPath, JSON.stringify(extraModels, null, 2));
    assert.throws(() => migrate({ modelsPath, envPath: join(dir, ".env"), storeDir }), /exists in models.json but not in the store/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
    rmSync(storeDir, { recursive: true, force: true });
  }
});

test("RPI_PROXY_STORE_DIR: the store half resolves the override exactly like the forwards half", async () => {
  const storeDir = tempDir("pl-envvar-store-");
  const dir = tempDir("pl-envvar-");
  const prev = process.env.RPI_PROXY_STORE_DIR;
  process.env.RPI_PROXY_STORE_DIR = storeDir;
  try {
    const modelsPath = writeModels(dir);
    const envPath = writeEnv(dir);
    const r = spawnSync("node", [MODULE, "migrate", "--models", modelsPath, "--env", envPath], { encoding: "utf8" });
    assert.equal(r.status, 0, r.stderr);
    assert.ok(existsSync(join(storeDir, "providers.json")), "migrate with no --store-dir writes into the overridden directory");
    assert.deepEqual(loadKeys(), { GREENPT_API_KEY: "sk-greenpt-real", KAPITSA_API_KEY: "sk-kapitsa-real", TENSORX_API_KEY: "sk-tensorx-real" }, "loadKeys resolves the env override");
    assert.equal(loadStore().providers.greenpt.port, 8081, "loadStore resolves the env override");
    const explicitDir = tempDir("pl-envvar-explicit-");
    mkdirSync(explicitDir, { recursive: true, mode: 0o700 });
    writeFileSync(join(explicitDir, "providers.json"), JSON.stringify({ version: 1, providers: { other: { upstream: "https://other.example/v1", port: 9091, apiKeyEnv: null, local: false } } }), { mode: 0o600 });
    writeFileSync(join(explicitDir, "provider-keys.env"), "", { mode: 0o600 });
    assert.equal(loadStore(explicitDir).providers.other.port, 9091, "an explicit storeDir argument beats the env override");
    const cfgText = haproxyConfig(loadStore(), loadKeys());
    const docker = fakeDocker([["network create", ""], ["create --name", ""], ["haproxy.cfg -", tarOf(cfgText)], ["cp", ""], ["inspect", "true"]]);
    const life = await startProxyLifecycle({ docker, noSignalHandlers: true });
    try {
      assert.equal(life.baseUrlFor("greenpt"), "http://llmproxy:8081/v1");
      const createCall = docker.calls.map((c) => c.join(" ")).find((c) => c.startsWith("create --name"));
      assert.ok(createCall.includes(`--env-file ${join(storeDir, "provider-keys.env")}`), "the sidecar's key file comes from the overridden store dir");
    } finally {
      await life.teardown();
    }
  } finally {
    if (prev === undefined) delete process.env.RPI_PROXY_STORE_DIR;
    else process.env.RPI_PROXY_STORE_DIR = prev;
    rmSync(dir, { recursive: true, force: true });
    rmSync(storeDir, { recursive: true, force: true });
  }
});

test("reapOrphans: age gate, running containers kept, occupied networks kept", () => {
  const nowSec = Math.floor(Date.now() / 1000);
  const old = nowSec - 3600;
  const fresh = nowSec - 60;
  const docker = fakeDocker([
    ["ps -a", `c-old|exited\nc-running|running\nc-fresh|exited\nc-nolabel|exited`],
    ["inspect c-old --format", String(old)],
    ["inspect c-fresh --format", String(fresh)],
    ["inspect c-nolabel --format", ""],
    ["network ls", "n-occupied\nn-free\nn-fresh"],
    ["network inspect n-occupied --format {{index .Labels", String(old)],
    ["network inspect n-free --format {{index .Labels", String(old)],
    ["network inspect n-fresh --format {{index .Labels", String(fresh)],
    ["network inspect n-occupied --format {{len .Containers}}", "1"],
    ["network inspect n-free --format {{len .Containers}}", "0"],
  ]);
  const removed = reapOrphans({ docker, minAgeMs: 15 * 60_000 });
  assert.deepEqual(removed.containers, ["c-old"]);
  assert.deepEqual(removed.networks, ["n-free"]);
  const joined = docker.calls.map((c) => c.join(" ")).join("\n");
  assert.ok(joined.includes("rm -f c-old"));
  assert.ok(!joined.includes("rm -f c-running"));
  assert.ok(!joined.includes("rm -f c-fresh"), "fresh exited containers stay inside the age gate");
  assert.ok(joined.includes("network rm n-free"));
  assert.ok(!joined.includes("network rm n-occupied"));
  assert.ok(!joined.includes("network rm n-fresh"));
});

test("reapOrphans: undated orphans are never reaped", () => {
  const docker = fakeDocker([
    ["ps -a", "c-undated|exited"],
    ["inspect c-undated --format", ""],
    ["network ls", "n-undated"],
    ["network inspect n-undated --format {{index .Labels", ""],
  ]);
  const removed = reapOrphans({ docker, minAgeMs: 0 });
  assert.deepEqual(removed.containers, []);
  assert.deepEqual(removed.networks, []);
});

test("startProxyLifecycle: create, run, verify, teardown sequence", async () => {
  const dir = tempDir("pl-life-");
  const storeDir = tempDir("pl-store-");
  try {
    mkdirSync(storeDir, { recursive: true, mode: 0o700 });
    writeFileSync(join(storeDir, "providers.json"), JSON.stringify(deriveStoreFromModels(FIXTURE_MODELS), null, 2), { mode: 0o600 });
    writeFileSync(join(storeDir, "provider-keys.env"), "GREENPT_API_KEY=sk-greenpt-real\nKAPITSA_API_KEY=sk-kapitsa-real\nTENSORX_API_KEY=sk-tensorx-real\n", { mode: 0o600 });
    const cfgText = haproxyConfig(loadStore(storeDir), loadKeys(storeDir));
    const docker = fakeDocker([["network create", ""], ["create --name", ""], ["haproxy.cfg -", tarOf(cfgText)], ["cp", ""], ["inspect", "true"]]);
    const life = await startProxyLifecycle({ storeDir, docker, noSignalHandlers: true });
    try {
      const joined = docker.calls.map((c) => c.join(" "));
      assert.ok(joined.some((c) => c.startsWith("network create") && c.includes("runpi.credproxy=stage1") && c.includes("runpi.credproxy-start=")));
      const createCall = joined.find((c) => c.startsWith("create --name rpi-proxy-"));
      assert.ok(createCall, "sidecar create call missing");
      assert.ok(createCall.includes("--network rpi-proxy-"), "sidecar must join the per-run network");
      assert.ok(createCall.includes("--network-alias llmproxy"));
      assert.ok(createCall.includes("--add-host host.docker.internal:host-gateway"));
      assert.ok(createCall.includes("--env-file"));
      assert.ok(createCall.includes(`--entrypoint haproxy ${HAPROXY_IMAGE} -f /usr/local/etc/haproxy/haproxy.cfg -db`));
      assert.ok(!joined.some((c) => c.includes("-v ") || c.startsWith("run ")), "no host bind mounts — config is copied in (host paths may be outside the docker VM mounts)");
      const cpCall = joined.find((c) => c.startsWith("cp "));
      assert.ok(cpCall, "sidecar config cp call missing");
      assert.match(cpCall, /cp [^ ]+haproxy\.cfg rpi-proxy-\S+:\/usr\/local\/etc\/haproxy\/haproxy\.cfg$/);
      assert.ok(joined.some((c) => c.startsWith("cp rpi-proxy-") && c.endsWith(" -")), "the copy must be verified byte-for-byte before start");
      const cfgPath = cpCall.split(" ")[1];
      const cfg = readFileSync(cfgPath, "utf8");
      assert.ok(cfg.includes("listen p_greenpt"));
      assert.ok(cfg.includes('set-header Authorization "Bearer ${GREENPT_API_KEY}"'));
      assert.ok(joined.some((c) => c.startsWith(`start ${life.container}`)), "sidecar must be started after the config copy");
      assert.equal(life.network.startsWith("rpi-proxy-"), true);
      assert.equal(life.container.startsWith("rpi-proxy-"), true);
      assert.equal(life.baseUrlFor("kapitsa"), "http://llmproxy:8082/v1");
      assert.throws(() => life.baseUrlFor("nope"), /no proxy route/);
      const preTeardown = docker.calls.length;
      await life.teardown();
      await life.teardown();
      const post = docker.calls.slice(preTeardown).map((c) => c.join(" "));
      assert.equal(post.filter((c) => c.startsWith("rm -f rpi-proxy-")).length, 1, "teardown must be idempotent");
      assert.ok(post.some((c) => c.startsWith("network rm rpi-proxy-")));
      assert.ok(!existsSync(cfgPath), "temp config dir must be removed on teardown");
    } catch (e) {
      await life.teardown();
      throw e;
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
    rmSync(storeDir, { recursive: true, force: true });
  }
});

test("startProxyLifecycle: dead sidecar throws the post-mortem and keeps the corpse", async () => {
  const storeDir = tempDir("pl-store-");
  try {
    mkdirSync(storeDir, { recursive: true, mode: 0o700 });
    writeFileSync(join(storeDir, "providers.json"), JSON.stringify(deriveStoreFromModels({ providers: { greenpt: FIXTURE_MODELS.providers.greenpt } }), null, 2), { mode: 0o600 });
    writeFileSync(join(storeDir, "provider-keys.env"), "GREENPT_API_KEY=sk-greenpt-real\n", { mode: 0o600 });
    const cfgText = haproxyConfig(loadStore(storeDir), loadKeys(storeDir));
    const docker = fakeDocker([["network create", ""], ["create --name", ""], ["haproxy.cfg -", tarOf(cfgText)], ["cp", ""], ["inspect", "false"], ["logs", "haproxy banner"]]);
    await assert.rejects(() => startProxyLifecycle({ storeDir, docker, noSignalHandlers: true }), /did not stay up/);
    const joined = docker.calls.map((c) => c.join(" "));
    assert.ok(joined.some((c) => c.includes("exit={{.State.ExitCode}}")), "post-mortem must capture exit code, OOM flag and State.Error");
    assert.ok(joined.some((c) => c.startsWith("cp rpi-proxy-")), "post-mortem must copy the config back out of the dead container");
    assert.ok(joined.some((c) => c.startsWith("events --filter")), "post-mortem must capture the docker events trail");
    assert.ok(joined.some((c) => c.includes("entrypoint={{json .Config.Entrypoint}}")), "post-mortem must capture the entrypoint/argv the container actually ran");
    assert.ok(!joined.some((c) => c.startsWith("rm -f rpi-proxy-")), "dead sidecar must be left for the reaper");
    assert.ok(!joined.some((c) => c.startsWith("network rm rpi-proxy-")), "dead network must be left for the reaper");
  } finally {
    rmSync(storeDir, { recursive: true, force: true });
  }
});

test("haproxyConfig: placeholder-only — real key bytes never reach the config file", async () => {
  const secret = "sk-greenpt-VERYREAL-abc123XYZ";
  const storeDir = tempDir("pl-store-");
  try {
    mkdirSync(storeDir, { recursive: true, mode: 0o700 });
    writeFileSync(join(storeDir, "providers.json"), JSON.stringify(deriveStoreFromModels({ providers: { greenpt: FIXTURE_MODELS.providers.greenpt } }), null, 2), { mode: 0o600 });
    writeFileSync(join(storeDir, "provider-keys.env"), `GREENPT_API_KEY=${secret}\n`, { mode: 0o600 });
    process.env.GREENPT_API_KEY = secret;
    try {
      const cfg = haproxyConfig(loadStore(storeDir), loadKeys(storeDir));
      assert.ok(!cfg.includes(secret), "the real key value must not appear in the generated config");
      assert.ok(!cfg.includes(`Bearer ${secret}`), "no Bearer-inlined key either");
      assert.ok(cfg.includes("${GREENPT_API_KEY}"), "the config references the env placeholder instead");
    } finally {
      delete process.env.GREENPT_API_KEY;
    }
  } finally {
    rmSync(storeDir, { recursive: true, force: true });
  }
});

test("startProxyLifecycle: an unreadable cp'd config is rejected before start", async () => {
  const storeDir = tempDir("pl-store-");
  try {
    mkdirSync(storeDir, { recursive: true, mode: 0o700 });
    writeFileSync(join(storeDir, "providers.json"), JSON.stringify(deriveStoreFromModels({ providers: { greenpt: FIXTURE_MODELS.providers.greenpt } }), null, 2), { mode: 0o600 });
    writeFileSync(join(storeDir, "provider-keys.env"), "GREENPT_API_KEY=sk-greenpt-real\n", { mode: 0o600 });
    const cfgText = haproxyConfig(loadStore(storeDir), loadKeys(storeDir));
    const docker = fakeDocker([["network create", ""], ["create --name", ""], ["haproxy.cfg -", tarOf(cfgText, undefined, 0o600)], ["cp", ""], ["inspect", "true"]]);
    await assert.rejects(
      () => startProxyLifecycle({ storeDir, docker, noSignalHandlers: true }),
      /not other-readable/,
      "a 0600 config inside the container must be caught before docker start",
    );
    assert.ok(!docker.calls.map((c) => c.join(" ")).some((c) => c.startsWith("start ")), "no docker start may follow an unreadable config");
  } finally {
    rmSync(storeDir, { recursive: true, force: true });
  }
});

test("startProxyLifecycle: generated config is world-readable before docker cp", async () => {
  const storeDir = tempDir("pl-store-");
  const configDirSeen = [];
  let captured;
  try {
    mkdirSync(storeDir, { recursive: true, mode: 0o700 });
    writeFileSync(join(storeDir, "providers.json"), JSON.stringify(deriveStoreFromModels({ providers: { greenpt: FIXTURE_MODELS.providers.greenpt } }), null, 2), { mode: 0o600 });
    writeFileSync(join(storeDir, "provider-keys.env"), "GREENPT_API_KEY=sk-greenpt-real\n", { mode: 0o600 });
    const cfgText = haproxyConfig(loadStore(storeDir), loadKeys(storeDir));
    const base = fakeDocker([
      ["network create", ""],
      ["create --name", ""],
      ["haproxy.cfg -", tarOf(cfgText)],
      ["cp", ""],
      ["inspect", "true"],
    ]);
    const docker = (args) => {
      if (args.join(" ").startsWith("cp /") && args.length >= 3 && !captured) captured = statSync(args[1]);
      return base(args);
    };
    await startProxyLifecycle({ storeDir, docker, noSignalHandlers: true });
    assert.ok(captured, "the lifecycle cp'd a generated config file");
    assert.equal(captured.mode & 0o044, 0o044, "the config must be readable by other uids — the image runs haproxy as the non-root haproxy user, and docker cp preserves the source mode");
  } finally {
    rmSync(storeDir, { recursive: true, force: true });
  }
});

test("startProxyLifecycle: config verify survives pax-prefixed tar streams", async () => {
  const storeDir = tempDir("pl-store-");
  try {
    mkdirSync(storeDir, { recursive: true, mode: 0o700 });
    writeFileSync(join(storeDir, "providers.json"), JSON.stringify(deriveStoreFromModels({ providers: { greenpt: FIXTURE_MODELS.providers.greenpt } }), null, 2), { mode: 0o600 });
    writeFileSync(join(storeDir, "provider-keys.env"), "GREENPT_API_KEY=sk-greenpt-real\n", { mode: 0o600 });
    const cfgText = haproxyConfig(loadStore(storeDir), loadKeys(storeDir));
    const docker = fakeDocker([["network create", ""], ["create --name", ""], ["haproxy.cfg -", tarOfWithPax(cfgText)], ["cp", ""], ["inspect", "true"]]);
    const life = await startProxyLifecycle({ storeDir, docker, noSignalHandlers: true });
    assert.ok(life.container.startsWith("rpi-proxy-"));
  } finally {
    rmSync(storeDir, { recursive: true, force: true });
  }
});

test("startProxyLifecycle: config copy that does not match is caught before start", async () => {
  const storeDir = tempDir("pl-store-");
  try {
    mkdirSync(storeDir, { recursive: true, mode: 0o700 });
    writeFileSync(join(storeDir, "providers.json"), JSON.stringify(deriveStoreFromModels({ providers: { greenpt: FIXTURE_MODELS.providers.greenpt } }), null, 2), { mode: 0o600 });
    writeFileSync(join(storeDir, "provider-keys.env"), "GREENPT_API_KEY=sk-greenpt-real\n", { mode: 0o600 });
    const docker = fakeDocker([["network create", ""], ["create --name", ""], ["haproxy.cfg -", tarOf("TAMPERED")], ["cp", ""]]);
    await assert.rejects(() => startProxyLifecycle({ storeDir, docker, noSignalHandlers: true }), /config copy verification failed/);
    const joined = docker.calls.map((c) => c.join(" "));
    assert.ok(!joined.some((c) => c.startsWith("start rpi-proxy-")), "a mismatched copy must never be started");
    assert.ok(!joined.some((c) => c.startsWith("rm -f rpi-proxy-")), "corpse stays for the reaper");
  } finally {
    rmSync(storeDir, { recursive: true, force: true });
  }
});

test("startProxyLifecycle: only the config-named tar entry is the config — an earlier differently-named entry is ignored", async () => {
  const storeDir = tempDir("pl-store-");
  try {
    mkdirSync(storeDir, { recursive: true, mode: 0o700 });
    writeFileSync(join(storeDir, "providers.json"), JSON.stringify(deriveStoreFromModels({ providers: { greenpt: FIXTURE_MODELS.providers.greenpt } }), null, 2), { mode: 0o600 });
    writeFileSync(join(storeDir, "provider-keys.env"), "GREENPT_API_KEY=sk-greenpt-real\n", { mode: 0o600 });
    const cfgText = haproxyConfig(JSON.parse(readFileSync(join(storeDir, "providers.json"), "utf8")), { GREENPT_API_KEY: "sk-greenpt-real" });
    const tar = tarOf("WRONG", "usr/local/etc/haproxy/other.cfg") + tarOf(cfgText);
    const docker = fakeDocker([["network create", ""], ["create --name", ""], ["haproxy.cfg -", tar], ["cp", ""], ["inspect", "true"]]);
    const life = await startProxyLifecycle({ storeDir, docker, noSignalHandlers: true });
    try {
      const startCall = docker.calls.map((c) => c.join(" ")).find((c) => c.startsWith("start rpi-proxy-"));
      assert.ok(startCall, "the real config entry is found despite an earlier non-config entry — the name rule selects the entry");
    } finally {
      await life.teardown();
    }
  } finally {
    rmSync(storeDir, { recursive: true, force: true });
  }
});

test("startProxyLifecycle: failed sidecar start leaves the corpse for the reaper and reports evidence", async () => {
  const storeDir = tempDir("pl-store-");
  try {
    mkdirSync(storeDir, { recursive: true, mode: 0o700 });
    writeFileSync(join(storeDir, "providers.json"), JSON.stringify(deriveStoreFromModels({ providers: { greenpt: FIXTURE_MODELS.providers.greenpt } }), null, 2), { mode: 0o600 });
    writeFileSync(join(storeDir, "provider-keys.env"), "GREENPT_API_KEY=sk-greenpt-real\n", { mode: 0o600 });
    const docker = fakeDocker([["create --name rpi-proxy-", new Error("docker: image not found")]]);
    await assert.rejects(() => startProxyLifecycle({ storeDir, docker, noSignalHandlers: true }), /image not found/);
    const joined = docker.calls.map((c) => c.join(" "));
    assert.ok(joined.some((c) => c.startsWith("network create") && c.includes("rpi-proxy-")));
    assert.ok(!joined.some((c) => c.startsWith("rm -f rpi-proxy-")), "failed start must NOT remove the container — the corpse is the post-mortem evidence");
    assert.ok(!joined.some((c) => c.startsWith("network rm rpi-proxy-")), "failed start must NOT remove the network — the reaper collects both");
    assert.ok(!joined.some((c) => c.startsWith("cp rpi-proxy-")), "a pre-start failure must not attempt the config copy-back");
  } finally {
    rmSync(storeDir, { recursive: true, force: true });
  }
});

test("proxySmoke: every provider probed, 2xx required on /v1/models, evidence on failure", async () => {
  const storeDir = tempDir("pl-smoke-");
  try {
    mkdirSync(storeDir, { recursive: true, mode: 0o700 });
    writeFileSync(join(storeDir, "providers.json"), JSON.stringify(deriveStoreFromModels(FIXTURE_MODELS), null, 2), { mode: 0o600 });
    writeFileSync(join(storeDir, "provider-keys.env"), "GREENPT_API_KEY=sk-greenpt-real\nKAPITSA_API_KEY=sk-kapitsa-real\nTENSORX_API_KEY=sk-tensorx-real\n", { mode: 0o600 });
    const cfgText = haproxyConfig(loadStore(storeDir), loadKeys(storeDir));
    const stubValidate = () => ({ tool: "fake", version: "0" });
    const base = (per) => [["network create", ""], ["create --name", ""], ["haproxy.cfg -", tarOf(cfgText)], ["cp", ""], ["inspect", "true"], ...per];
    const url = (n) => `http://llmproxy:${n}/v1/models`;
    const ok200 = 'HTTP/1.1 200 OK\nContent-Type: application/json\n\n{"object":"list","data":[]}';
    let docker = fakeDocker(base([[url(8081), ok200], [url(8082), ok200], [url(8083), ok200], [url(8084), ok200]]));
    let r = await proxySmoke({ storeDir, docker, noSignalHandlers: true, validateFn: stubValidate });
    assert.equal(r.ok, true);
    assert.equal(r.degraded, false);
    assert.deepEqual(r.probes.map((p) => p.provider), ["greenpt", "kapitsa", "splash", "tensorx"], "every listener is probed, not just the first provider in JSON order");
    assert.deepEqual(r.probes.map((p) => p.code), [200, 200, 200, 200]);
    let joined = docker.calls.map((c) => c.join(" "));
    const probeRuns = joined.filter((c) => c.startsWith("run --rm"));
    assert.equal(probeRuns.length, 4, "one probe per provider");
    for (const n of [8081, 8082, 8083, 8084]) {
      const probe = probeRuns.find((c) => c.includes(url(n)));
      assert.ok(probe, `probe for port ${n} missing`);
      assert.ok(probe.includes("--network rpi-proxy-"), "probes ride the per-run network, not the host");
      assert.ok(probe.includes("http://llmproxy"), "probes reach the listener through the llmproxy alias");
      assert.ok(!probe.includes("--publish"), "probe must not publish host ports");
    }
    assert.ok(joined.some((c) => c.startsWith("rm -f rpi-proxy-")), "smoke tears the sidecar down by default");
    assert.ok(joined.some((c) => c.startsWith("network rm rpi-proxy-")));

    docker = fakeDocker(base([[url(8081), ok200], [url(8082), "wget: server returned error: HTTP/1.1 401 Unauthorized"], [url(8083), ok200], [url(8084), ok200]]));
    r = await proxySmoke({ storeDir, docker, noSignalHandlers: true, validateFn: stubValidate });
    assert.equal(r.ok, false, "a 401 is the proxy failing to inject the stored key — exactly what smoke exists to catch");
    assert.equal(r.degraded, false, "a 4xx is a FAIL, not a DEGRADED");
    assert.equal(r.probes[0].ok, true);
    assert.equal(r.probes[1].ok, false);
    assert.ok(r.sidecarState !== undefined && r.sidecarLogs !== undefined, "a failed smoke captures the sidecar's state and logs");

    docker = fakeDocker(base([[url(8081), ok200], [url(8082), "HTTP/1.1 503 Service Unavailable\n\n<html>no server</html>"], [url(8083), ok200], [url(8084), ok200]]));
    r = await proxySmoke({ storeDir, docker, noSignalHandlers: true, validateFn: stubValidate });
    assert.equal(r.ok, false);
    assert.equal(r.degraded, true, "a 5xx through the sidecar is DEGRADED — listener up, upstream path broken");

    docker = fakeDocker(base([[url(8081), ok200], [url(8082), ok200], [url(8083), ok200], [url(8084), "wget: server returned error: HTTP/1.1 404 Not Found"]]));
    r = await proxySmoke({ storeDir, docker, noSignalHandlers: true, validateFn: stubValidate });
    assert.equal(r.ok, false, "a 200 on the first provider must not certify a 404 on a later one — a misrouted upstream is a FAIL");
    assert.equal(r.degraded, false);

    docker = fakeDocker(base([[url(8081), ok200], [url(8082), "some output with no status line at all"], [url(8083), ok200], [url(8084), ok200]]));
    r = await proxySmoke({ storeDir, docker, noSignalHandlers: true, validateFn: stubValidate });
    assert.equal(r.ok, false);
    assert.equal(r.degraded, false, "unparseable output is a FAIL, not a pass");

    docker = fakeDocker(base([[url(8081), "wget: can't connect to remote host (172.18.0.2): Connection refused"], [url(8082), ""], [url(8083), ""], [url(8084), ""]]));
    r = await proxySmoke({ storeDir, docker, noSignalHandlers: true, validateFn: stubValidate });
    assert.equal(r.ok, false);
    assert.equal(r.degraded, false, "connection refused is not a 5xx — FAIL, not DEGRADED");
    assert.ok(r.sidecarState !== undefined && r.sidecarLogs !== undefined, "a failed smoke captures the sidecar's state and logs");
    joined = docker.calls.map((c) => c.join(" "));
    assert.ok(joined.some((c) => c.startsWith("rm -f rpi-proxy-")), "failed smoke still tears down by default");
  } finally {
    rmSync(storeDir, { recursive: true, force: true });
  }
});

function smokeFixture() {
  const url = (port) => `http://llmproxy:${port}/v1/models`;
  const cert = { tool: "fake", version: "3.4.7" };
  const certLine = "smoke: config certified via fake (HAProxy 3.4.7, env-file expansion exercised)";
  const banner5xx = "a 5xx came back — a listener is up but its upstream path is broken; do NOT proceed to the TUI";
  const banner2xx = "at least one listener did not answer 2xx on /v1/models — do NOT proceed to the TUI";
  const probe = (provider, port, over = {}) => ({ provider, port, url: url(port), code: 200, output: "HTTP/1.1 200 OK\n\n{\"data\":[]}", ok: true, ...over });
  const runSmoke = async (result, rest = []) => {
    const seen = [];
    const chunks = [];
    const orig = process.stdout.write;
    process.stdout.write = (chunk) => {
      chunks.push(String(chunk));
      return true;
    };
    try {
      const rc = await cliSmoke(rest, (name) => (name === "store-dir" ? "/fake/store" : undefined), (...args) => {
        seen.push(args);
        return Promise.resolve(result);
      });
      return { rc, out: chunks.join(""), seen };
    } finally {
      process.stdout.write = orig;
    }
  };
  return { url, cert, certLine, banner5xx, banner2xx, probe, runSmoke };
}

async function assertAllListenersPass(fx) {
  const r = await fx.runSmoke({ ok: true, degraded: false, cert: fx.cert, probes: [fx.probe("greenpt", 8081), fx.probe("kapitsa", 8082)] });
  assert.equal(r.rc, 0, "every listener answered 2xx — the operator proceeds");
  assert.deepEqual(r.seen[0][0], { storeDir: "/fake/store", keep: false }, "the CLI passes its flags to the smoke run");
  assert.equal(
    r.out,
    [fx.certLine, `probe ${fx.url(8081)} (greenpt) → PASS (HTTP 200)`, `probe ${fx.url(8082)} (kapitsa) → PASS (HTTP 200)`].join("\n") + "\n",
    "the success shape is the cert line plus one PASS line per listener — no banner, no sidecar dump",
  );
  return r;
}

async function assertKeepFlagReachesRun(fx) {
  const r = await fx.runSmoke({ ok: true, degraded: false, cert: fx.cert, probes: [fx.probe("greenpt", 8081)] }, ["--keep"]);
  assert.deepEqual(r.seen[0][0], { storeDir: "/fake/store", keep: true }, "--keep reaches the smoke run");
  return r;
}

async function assertFiveXXReadsDegraded(fx) {
  const r = await fx.runSmoke({
    ok: false,
    degraded: true,
    cert: fx.cert,
    sidecarState: "exited (0)",
    sidecarLogs: "haproxy: upstream splash unreachable",
    probes: [fx.probe("greenpt", 8081), fx.probe("kapitsa", 8082, { code: 503, ok: false, output: "HTTP/1.1 503 Service Unavailable\n\n<html>no server</html>" })],
  });
  assert.equal(r.rc, 1, "a 5xx refuses to proceed");
  assert.equal(
    r.out,
    [
      fx.certLine,
      `probe ${fx.url(8081)} (greenpt) → PASS (HTTP 200)`,
      `probe ${fx.url(8082)} (kapitsa) → DEGRADED (HTTP 503)`,
      `${fx.url(8082)} output:`,
      "HTTP/1.1 503 Service Unavailable",
      "",
      "<html>no server</html>",
      fx.banner5xx,
      "sidecar state: exited (0)",
      "sidecar logs:",
      "haproxy: upstream splash unreachable",
    ].join("\n") + "\n",
    "a 5xx reads DEGRADED and names the broken upstream path, not a dead listener",
  );
  return r;
}

async function assertUnreachableListenerReadsFail(fx) {
  const r = await fx.runSmoke({
    ok: false,
    degraded: false,
    cert: fx.cert,
    sidecarState: "exited (1)",
    sidecarLogs: "haproxy: no upstream answered",
    probes: [fx.probe("greenpt", 8081), fx.probe("splash", 8083, { code: undefined, ok: false, output: "wget: can't connect to remote host (172.18.0.2): Connection refused" })],
  });
  assert.equal(r.rc, 1, "an unreachable listener refuses to proceed");
  assert.equal(
    r.out,
    [
      fx.certLine,
      `probe ${fx.url(8081)} (greenpt) → PASS (HTTP 200)`,
      `probe ${fx.url(8083)} (splash) → FAIL (no HTTP status — unreachable or unparseable)`,
      `${fx.url(8083)} output:`,
      "wget: can't connect to remote host (172.18.0.2): Connection refused",
      fx.banner2xx,
      "sidecar state: exited (1)",
      "sidecar logs:",
      "haproxy: no upstream answered",
    ].join("\n") + "\n",
    "no HTTP status reads FAIL and takes the did-not-answer-2xx banner",
  );
  return r;
}

async function assertFailingProbesDumpTheirOutput(fx) {
  const r = await fx.runSmoke({
    ok: false,
    degraded: false,
    cert: fx.cert,
    probes: [
      fx.probe("tensorx", 8084, { code: 401, ok: false, output: "  wget: server returned error: HTTP/1.1 401 Unauthorized\n\n" }),
      fx.probe("splash", 8083, { code: undefined, ok: false, output: "   \n" }),
    ],
  });
  assert.equal(r.rc, 1);
  assert.equal(
    r.out,
    [
      fx.certLine,
      `probe ${fx.url(8084)} (tensorx) → FAIL (HTTP 401)`,
      `probe ${fx.url(8083)} (splash) → FAIL (no HTTP status — unreachable or unparseable)`,
      `${fx.url(8084)} output:`,
      "wget: server returned error: HTTP/1.1 401 Unauthorized",
      `${fx.url(8083)} output:`,
      "(no probe output)",
      fx.banner2xx,
      "sidecar state: unknown",
      "sidecar logs:",
      "(empty)",
    ].join("\n") + "\n",
    "each failing probe's captured output is printed under its url — blank output reads (no probe output), absent sidecar evidence reads unknown/(empty)",
  );
  return r;
}

test("CLI smoke: every listener answered 2xx — exit 0, one PASS line per listener, no banner", async () => {
  await assertAllListenersPass(smokeFixture());
});

test("CLI smoke: --keep reaches the smoke run", async () => {
  await assertKeepFlagReachesRun(smokeFixture());
});

test("CLI smoke: a 5xx reads DEGRADED and refuses to proceed", async () => {
  await assertFiveXXReadsDegraded(smokeFixture());
});

test("CLI smoke: a listener that never answered 2xx reads FAIL and takes the banner", async () => {
  await assertUnreachableListenerReadsFail(smokeFixture());
});

test("CLI smoke: each failing probe's captured output is printed under its url", async () => {
  await assertFailingProbesDumpTheirOutput(smokeFixture());
});

test("CLI smoke: the verdicts, banner and sidecar dump an operator reads, exit code included", async () => {
  const fx = smokeFixture();
  await assertAllListenersPass(fx);
  await assertKeepFlagReachesRun(fx);
  await assertFiveXXReadsDegraded(fx);
  await assertUnreachableListenerReadsFail(fx);
  await assertFailingProbesDumpTheirOutput(fx);
});

test("CLI: migrate, check, print-config, reap, usage", () => {
  const dir = tempDir("pl-cli-");
  const storeDir = tempDir("pl-cli-store-");
  try {
    const modelsPath = writeModels(dir);
    const envPath = writeEnv(dir);
    const stubDir = tempDir("pl-cli-haproxy-");
    writeFileSync(
      join(stubDir, "haproxy"),
      '#!/bin/sh\ncase "$1" in\n  -v) echo "HAProxy version 3.4.7 test" ;;\n  -c) echo "Configuration file is valid" ;;\nesac\nexit 0\n',
      { mode: 0o755 },
    );
    let r = spawnSync("node", [MODULE, "validate", "--models", modelsPath, "--env", envPath], { encoding: "utf8", env: { ...process.env, PATH: `${stubDir}:${process.env.PATH}` } });
    assert.equal(r.status, 0, r.stderr);
    assert.ok(r.stdout.includes("validate OK via haproxy"), "derive-mode must certify the pre-migration candidate before any store exists");
    r = spawnSync("node", [MODULE, "migrate", "--models", modelsPath, "--env", envPath, "--store-dir", storeDir], { encoding: "utf8" });
    assert.equal(r.status, 0, r.stderr);
    assert.ok(r.stdout.includes("store created"));
    assert.ok(r.stdout.includes("GREENPT_API_KEY, KAPITSA_API_KEY, TENSORX_API_KEY"));
    r = spawnSync("node", [MODULE, "check", "--store-dir", storeDir], { encoding: "utf8" });
    assert.equal(r.status, 0, r.stderr);
    assert.ok(r.stdout.includes("check OK: 4 provider"));
    r = spawnSync("node", [MODULE, "print-config", "--store-dir", storeDir], { encoding: "utf8" });
    assert.equal(r.status, 0, r.stderr);
    assert.ok(r.stdout.includes("listen p_greenpt"));
    r = spawnSync("node", [MODULE, "validate", "--store-dir", storeDir], { encoding: "utf8", env: { ...process.env, PATH: `${stubDir}:${process.env.PATH}` } });
    assert.equal(r.status, 0, r.stderr);
    assert.ok(r.stdout.includes("validate OK via haproxy (HAProxy 3.4.7, env-file expansion exercised)"), r.stdout);
    rmSync(stubDir, { recursive: true, force: true });
    r = spawnSync("node", [MODULE, "reap"], { encoding: "utf8" });
    assert.equal(r.status, 0, r.stderr);
    assert.ok(r.stdout.includes("reap: removed"));
    r = spawnSync("node", [MODULE], { encoding: "utf8" });
    assert.equal(r.status, 2);
    r = spawnSync("node", [MODULE, "check", "--store-dir", join(tmpdir(), "pl-nope")], { encoding: "utf8" });
    assert.equal(r.status, 1);
    assert.ok(r.stderr.includes("bin/migrate-proxy-stage1.sh"), "#357: the store-absent check refusal names both remedies");
    assert.ok(r.stderr.includes("bin/bootstrap-store.sh"));
  } finally {
    rmSync(dir, { recursive: true, force: true });
    rmSync(storeDir, { recursive: true, force: true });
  }
});

test("CLI bootstrap: derives from fd 0 keys, rewrites models.json, and refuses the misuse matrix", () => {
  const dir = tempDir("pl-bootstrap-");
  const storeDir = tempDir("pl-bootstrap-store-");
  try {
    const modelsPath = writeModels(dir);
    const before = readFileSync(modelsPath, "utf8");
    let r = spawnSync("node", [MODULE, "bootstrap", "--models", modelsPath, "--store-dir", storeDir, "--print-required-keys"], { encoding: "utf8", input: "" });
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.stdout, "GREENPT_API_KEY\nKAPITSA_API_KEY\nTENSORX_API_KEY\n", "print-only lists exactly the derived key names");
    assert.ok(r.stderr.includes("bootstrap pre-check OK"), "the pre-check summary rides stderr so stdout stays machine-readable");
    assert.ok(!existsSync(join(storeDir, "providers.json")), "print-only writes nothing");
    assert.equal(readFileSync(modelsPath, "utf8"), before, "print-only leaves models.json alone");
    r = spawnSync("node", [MODULE, "bootstrap", "--models", modelsPath, "--store-dir", storeDir], { encoding: "utf8", input: "GREENPT_API_KEY=sk-greenpt-boot\nKAPITSA_API_KEY=sk-kapitsa-boot\nTENSORX_API_KEY=sk-tensorx-boot\n" });
    assert.equal(r.status, 0, r.stderr);
    assert.ok(r.stdout.includes("store created"), r.stdout);
    assert.ok(r.stdout.includes("keys written [GREENPT_API_KEY, KAPITSA_API_KEY, TENSORX_API_KEY]"));
    assert.ok(r.stdout.includes("models.json rewritten to proxy mode"));
    const store = loadStore(storeDir);
    assert.equal(Object.keys(store.providers).length, 4);
    assert.deepEqual(loadKeys(storeDir), { GREENPT_API_KEY: "sk-greenpt-boot", KAPITSA_API_KEY: "sk-kapitsa-boot", TENSORX_API_KEY: "sk-tensorx-boot" });
    const after = JSON.parse(readFileSync(modelsPath, "utf8"));
    assert.ok(after.providers.greenpt.baseUrl.includes(NETWORK_ALIAS), "models.json points at the proxy");
    r = spawnSync("node", [MODULE, "check", "--store-dir", storeDir], { encoding: "utf8" });
    assert.equal(r.status, 0, r.stderr);
    r = spawnSync("node", [MODULE, "bootstrap", "--models", modelsPath, "--store-dir", storeDir], { encoding: "utf8", input: "a\nb\nc\n" });
    assert.equal(r.status, 1);
    assert.ok(r.stderr.includes("nothing to bootstrap"), "a live store plus proxy-shaped models is the already-done state");
    writeFileSync(modelsPath, before);
    r = spawnSync("node", [MODULE, "bootstrap", "--models", modelsPath, "--store-dir", storeDir, "--rederive"], { encoding: "utf8", input: "GREENPT_API_KEY=sk-greenpt2\nKAPITSA_API_KEY=sk-kapitsa2\nTENSORX_API_KEY=sk-tensorx2\n" });
    assert.equal(r.status, 0, r.stderr);
    assert.deepEqual(loadKeys(storeDir), { GREENPT_API_KEY: "sk-greenpt2", KAPITSA_API_KEY: "sk-kapitsa2", TENSORX_API_KEY: "sk-tensorx2" }, "--rederive replaces the keys");
  } finally {
    rmSync(dir, { recursive: true, force: true });
    rmSync(storeDir, { recursive: true, force: true });
  }
});

test("CLI bootstrap refusals: missing key, unexpected stdin name, clobbered store", () => {
  const dir = tempDir("pl-bootref-");
  const storeDir = tempDir("pl-bootref-store-");
  try {
    const modelsPath = writeModels(dir);
    let r = spawnSync("node", [MODULE, "bootstrap", "--models", modelsPath, "--store-dir", storeDir], { encoding: "utf8", input: "GREENPT_API_KEY=sk-greenpt\nKAPITSA_API_KEY=sk-kapitsa\n" });
    assert.equal(r.status, 1);
    assert.ok(r.stderr.includes("TENSORX_API_KEY"), "the missing key is named");
    assert.ok(r.stderr.includes("fd 0"), "the supply channel is named");
    r = spawnSync("node", [MODULE, "bootstrap", "--models", modelsPath, "--store-dir", storeDir], { encoding: "utf8", input: "GREENPT_API_KEY=sk-greenpt\nKAPITSA_API_KEY=sk-kapitsa\nTENSORX_API_KEY=sk-tensorx\nGH_TOKEN=not-a-provider-key\n" });
    assert.equal(r.status, 1);
    assert.ok(r.stderr.includes("does not require: GH_TOKEN"), "the unexpected stdin name is named");
    assert.ok(r.stderr.includes("forwards.env"), "forwards are routed to forwards.env");
    assert.ok(!existsSync(join(storeDir, "providers.json")), "no store is written on refusal");
    const proxyModels = JSON.parse(JSON.stringify(FIXTURE_MODELS));
    proxyModels.providers.greenpt.baseUrl = `http://${NETWORK_ALIAS}:8081/v1`;
    const proxyPath = writeModels(dir, proxyModels);
    r = spawnSync("node", [MODULE, "bootstrap", "--models", proxyPath, "--store-dir", storeDir], { encoding: "utf8", input: "" });
    assert.equal(r.status, 1);
    assert.ok(r.stderr.includes("re-paste the upstreams"), "the proxy-shaped refusal names the paste remedy");
    assert.ok(r.stderr.includes("~/.pi/agent/models.json"), "the proxy-shaped refusal names the restore source");
    writeModels(dir);
    const partialStore = join(storeDir, "partial");
    mkdirSync(partialStore, { recursive: true });
    writeFileSync(join(partialStore, "providers.json"), JSON.stringify({ image: HAPROXY_IMAGE, portBase: DEFAULT_PORT_BASE, providers: { greenpt: { baseUrl: "https://api.eu.greenpt.ai/v1", port: 8081, apiKeyEnv: "GREENPT_API_KEY", local: false } } }, null, 2) + "\n", { mode: 0o600 });
    writeFileSync(join(partialStore, "provider-keys.env"), "GREENPT_API_KEY=sk-x\n", { mode: 0o600 });
    r = spawnSync("node", [MODULE, "bootstrap", "--models", modelsPath, "--store-dir", partialStore], { encoding: "utf8", input: "" });
    assert.equal(r.status, 1);
    assert.ok(r.stderr.includes("never clobbers an existing store"), "the clobber refusal");
    assert.ok(r.stderr.includes("bin/migrate-proxy-stage1.sh"), "the clobber refusal names the migrate remedy");
  } finally {
    rmSync(dir, { recursive: true, force: true });
    rmSync(storeDir, { recursive: true, force: true });
  }
});

test("CLI check-forwards: 0600 + allowlist + required-name validation", () => {
  const storeDir = tempDir("pl-fwdchk-");
  const write = (text, mode = 0o600) => {
    writeFileSync(join(storeDir, "forwards.env"), text, { mode });
    chmodSync(join(storeDir, "forwards.env"), mode);
  };
  try {
    let r = spawnSync("node", [MODULE, "check-forwards", "--store-dir", storeDir], { encoding: "utf8" });
    assert.equal(r.status, 1);
    assert.ok(r.stderr.includes("no forwards file"), "the missing file is named");
    assert.ok(r.stderr.includes("bin/bootstrap-store.sh"), "the remedy names the bootstrap writer");
    write("GH_TOKEN=gho-x\nTAILSCALE_AUTHKEY=ts-x\n");
    r = spawnSync("node", [MODULE, "check-forwards", "--store-dir", storeDir], { encoding: "utf8" });
    assert.equal(r.status, 0, r.stderr);
    assert.ok(r.stdout.includes("GH_TOKEN, TAILSCALE_AUTHKEY"));
    write("GH_TOKEN=gho-x\n");
    chmodSync(join(storeDir, "forwards.env"), 0o644);
    r = spawnSync("node", [MODULE, "check-forwards", "--store-dir", storeDir], { encoding: "utf8" });
    assert.equal(r.status, 1);
    assert.ok(r.stderr.includes("not 0600"), "the mode refusal");
    write("TAILSCALE_AUTHKEY=ts-x\n");
    r = spawnSync("node", [MODULE, "check-forwards", "--store-dir", storeDir], { encoding: "utf8" });
    assert.equal(r.status, 1);
    assert.ok(r.stderr.includes("missing the required forward(s): GH_TOKEN"), "the required-name refusal");
    write("GH_TOKEN=gho-x\nGREENPT_API_KEY=sk-leak\n");
    r = spawnSync("node", [MODULE, "check-forwards", "--store-dir", storeDir], { encoding: "utf8" });
    assert.equal(r.status, 1);
    assert.ok(r.stderr.includes("GREENPT_API_KEY not on the forwardable allowlist"), "the provider-key-name refusal");
    assert.ok(r.stderr.includes("provider-keys.env"), "the refusal routes provider keys to provider-keys.env");
    write("GH_TOKEN=\n");
    r = spawnSync("node", [MODULE, "check-forwards", "--store-dir", storeDir], { encoding: "utf8" });
    assert.equal(r.status, 1);
    assert.ok(r.stderr.includes("carry an empty value"), "the empty-value refusal");
  } finally {
    rmSync(storeDir, { recursive: true, force: true });
  }
});

test("ADR-0024: the tracked .sandcastle copies are rendered artifacts byte-equal to the service-folder sources", () => {
  for (const mod of ["proxylifecycle.mjs", "forwards.mjs"]) {
    assert.ok(
      readFileSync(resolve(import.meta.dirname, "..", "..", ".sandcastle", mod)).equals(readFileSync(resolve(import.meta.dirname, "..", "src", mod))),
      `.sandcastle/${mod} drifted from credential-proxy/${mod} — edit the service folder and re-provision (bin/init-repo.sh), never the rendered copy`,
    );
  }
});

test("bin/migrate-proxy-stage1.sh: no .env with a live store is a clean no-op; no .env and no store names the bootstrap", () => {
  const dir = mkdtempSync(join(tmpdir(), "pl-migrate-"));
  const storeDir = tempDir("pl-migrate-store-");
  try {
    mkdirSync(join(dir, ".sandcastle"), { recursive: true });
    mkdirSync(join(dir, "bin", "lib"), { recursive: true });
    copyFileSync(resolve(import.meta.dirname, "..", "..", "bin", "migrate-proxy-stage1.sh"), join(dir, "bin", "migrate-proxy-stage1.sh"));
    copyFileSync(resolve(import.meta.dirname, "..", "..", "bin", "lib", "envcheck.sh"), join(dir, "bin", "lib", "envcheck.sh"));
    copyFileSync(MODULE, join(dir, ".sandcastle", "proxylifecycle.mjs"));
    copyFileSync(resolve(import.meta.dirname, "..", "src", "forwards.mjs"), join(dir, ".sandcastle", "forwards.mjs"));
    writeFileSync(join(dir, ".sandcastle", "models.json"), JSON.stringify(FIXTURE_MODELS, null, 2) + "\n");
    writeFileSync(join(dir, ".sandcastle", ".env"), FIXTURE_ENV, { mode: 0o600 });
    let r = spawnSync("bash", [join(dir, "bin", "migrate-proxy-stage1.sh")], { encoding: "utf8", env: { ...process.env, RPI_PROXY_STORE_DIR: storeDir } });
    assert.equal(r.status, 0, r.stderr);
    assert.ok(existsSync(join(dir, ".sandcastle", ".env")), "the fixture keeps its .env for the next cell");
    const watched = [join(storeDir, "providers.json"), join(storeDir, "provider-keys.env"), join(storeDir, ".env.pre-proxy.bak")];
    const before = Object.fromEntries(watched.map((p) => [p, readFileSync(p, "utf8")]));
    rmSync(join(dir, ".sandcastle", ".env"));
    r = spawnSync("bash", [join(dir, "bin", "migrate-proxy-stage1.sh")], { encoding: "utf8", env: { ...process.env, RPI_PROXY_STORE_DIR: storeDir } });
    assert.equal(r.status, 0, "a live store with no .env is nothing to migrate, not an error");
    assert.ok(r.stdout.includes("already live"), r.stdout);
    assert.ok(r.stdout.includes("nothing to migrate"), r.stdout);
    assert.deepEqual(Object.fromEntries(watched.map((p) => [p, readFileSync(p, "utf8")])), before, "the already-live path writes nothing");
    const dir2 = mkdtempSync(join(tmpdir(), "pl-migrate2-"));
    try {
      mkdirSync(join(dir2, ".sandcastle"), { recursive: true });
      mkdirSync(join(dir2, "bin", "lib"), { recursive: true });
      copyFileSync(resolve(import.meta.dirname, "..", "..", "bin", "migrate-proxy-stage1.sh"), join(dir2, "bin", "migrate-proxy-stage1.sh"));
      copyFileSync(resolve(import.meta.dirname, "..", "..", "bin", "lib", "envcheck.sh"), join(dir2, "bin", "lib", "envcheck.sh"));
      copyFileSync(MODULE, join(dir2, ".sandcastle", "proxylifecycle.mjs"));
      copyFileSync(resolve(import.meta.dirname, "..", "src", "forwards.mjs"), join(dir2, ".sandcastle", "forwards.mjs"));
      writeFileSync(join(dir2, ".sandcastle", "models.json"), JSON.stringify(FIXTURE_MODELS, null, 2) + "\n");
      const emptyStore = tempDir("pl-migrate-empty-");
      r = spawnSync("bash", [join(dir2, "bin", "migrate-proxy-stage1.sh")], { encoding: "utf8", env: { ...process.env, RPI_PROXY_STORE_DIR: emptyStore } });
      assert.equal(r.status, 1, "no .env and no store must refuse");
      assert.ok(r.stderr.includes("bin/bootstrap-store.sh"), "the refusal names the fresh-host bootstrap");
      assert.ok(!existsSync(join(emptyStore, "providers.json")), "nothing is written");
      rmSync(emptyStore, { recursive: true, force: true });
    } finally {
      rmSync(dir2, { recursive: true, force: true });
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
    rmSync(storeDir, { recursive: true, force: true });
  }
});
