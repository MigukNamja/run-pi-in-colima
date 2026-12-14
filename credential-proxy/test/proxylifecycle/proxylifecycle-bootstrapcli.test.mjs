import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DEFAULT_PORT_BASE, HAPROXY_IMAGE, NETWORK_ALIAS, loadKeys, loadStore } from "../../src/proxylifecycle/proxylifecycle.mjs";
import { FIXTURE_MODELS, MODULE, tempDir, writeModels } from "./proxylifecycle-fixture.mjs";

const GREENPT_ONLY = { providers: { greenpt: { ...FIXTURE_MODELS.providers.greenpt } } };

function runBootstrap(args, input) {
  return spawnSync("node", [MODULE, "bootstrap", ...args], { input, encoding: "utf8" });
}

test("bootstrap CLI: fd-0 keys, 0600 store, rewritten models, next-step banner", () => {
  const dir = tempDir("pl-bootstrap-cli-");
  const storeDir = tempDir("pl-bootstrap-cli-store-");
  try {
    const modelsPath = writeModels(dir, GREENPT_ONLY);
    const r = runBootstrap(["--models", modelsPath, "--store-dir", storeDir], "GREENPT_API_KEY=sk-greenpt-real\n");
    assert.equal(r.status, 0, r.stderr + r.stdout);
    const store = loadStore(storeDir);
    assert.deepEqual(store.providers.greenpt, { port: DEFAULT_PORT_BASE, upstream: "https://api.eu.greenpt.ai/v1", apiKeyEnv: "GREENPT_API_KEY", local: false });
    assert.deepEqual(loadKeys(storeDir), { GREENPT_API_KEY: "sk-greenpt-real" });
    const models = JSON.parse(readFileSync(modelsPath, "utf8"));
    assert.equal(models.providers.greenpt.baseUrl, `http://${NETWORK_ALIAS}:${DEFAULT_PORT_BASE}/v1`);
    assert.match(r.stdout, /store created at/);
    assert.match(r.stdout, /models\.json rewritten to proxy mode; next step bin\/tui\.sh/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
    rmSync(storeDir, { recursive: true, force: true });
  }
});

test("bootstrap CLI: --print-required-keys pre-checks without a store or stdin", () => {
  const dir = tempDir("pl-bootstrap-print-");
  const storeDir = tempDir("pl-bootstrap-print-store-");
  try {
    const modelsPath = writeModels(dir, GREENPT_ONLY);
    const before = readFileSync(modelsPath, "utf8");
    const r = runBootstrap(["--models", modelsPath, "--store-dir", storeDir, "--print-required-keys"], "");
    assert.equal(r.status, 0, r.stderr + r.stdout);
    assert.equal(r.stdout, "GREENPT_API_KEY\n", "print-only lists exactly the derived key names");
    assert.ok(r.stderr.includes("bootstrap pre-check OK"), "the pre-check summary rides stderr so stdout stays machine-readable");
    assert.ok(!existsSync(join(storeDir, "providers.json")), "the pre-check writes no store");
    assert.equal(readFileSync(modelsPath, "utf8"), before, "print-only leaves models.json alone");
  } finally {
    rmSync(dir, { recursive: true, force: true });
    rmSync(storeDir, { recursive: true, force: true });
  }
});

test("bootstrap CLI: --rederive re-derives over an existing store", () => {
  const dir = tempDir("pl-bootstrap-red-");
  const storeDir = tempDir("pl-bootstrap-red-store-");
  try {
    const modelsPath = writeModels(dir, GREENPT_ONLY);
    let r = runBootstrap(["--models", modelsPath, "--store-dir", storeDir], "GREENPT_API_KEY=sk-greenpt-real\n");
    assert.equal(r.status, 0, r.stderr);
    const modelsPath2 = writeModels(dir, { providers: { splash: { ...FIXTURE_MODELS.providers.splash } } });
    r = runBootstrap(["--models", modelsPath2, "--store-dir", storeDir, "--rederive"], "");
    assert.equal(r.status, 0, r.stderr + r.stdout);
    assert.match(r.stdout, /bootstrap \(--rederive\): store created/);
    const store = loadStore(storeDir);
    assert.deepEqual(Object.keys(store.providers), ["splash"]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
    rmSync(storeDir, { recursive: true, force: true });
  }
});

const TWO_PROVIDERS = { providers: { greenpt: { ...FIXTURE_MODELS.providers.greenpt }, tensorx: { ...FIXTURE_MODELS.providers.tensorx } } };

test("bootstrap CLI: a stdin that omits a derived key refuses and names the key", () => {
  const dir = tempDir("pl-bootstrap-ref-");
  const storeDir = tempDir("pl-bootstrap-ref-store-");
  try {
    const modelsPath = writeModels(dir, TWO_PROVIDERS);
    const r = runBootstrap(["--models", modelsPath, "--store-dir", storeDir], "GREENPT_API_KEY=sk-greenpt\n");
    assert.equal(r.status, 1);
    assert.ok(r.stderr.includes("TENSORX_API_KEY"), "the missing key is named");
    assert.ok(r.stderr.includes("fd 0"), "the supply channel is named");
    assert.ok(!existsSync(join(storeDir, "providers.json")), "no store is written on refusal");
  } finally {
    rmSync(dir, { recursive: true, force: true });
    rmSync(storeDir, { recursive: true, force: true });
  }
});

test("bootstrap CLI: a stdin name the derivation does not require refuses and points at forwards.env", () => {
  const dir = tempDir("pl-bootstrap-ref-");
  const storeDir = tempDir("pl-bootstrap-ref-store-");
  try {
    const modelsPath = writeModels(dir, TWO_PROVIDERS);
    const r = runBootstrap(["--models", modelsPath, "--store-dir", storeDir], "GREENPT_API_KEY=sk-greenpt\nTENSORX_API_KEY=sk-tensorx\nGH_TOKEN=not-a-provider-key\n");
    assert.equal(r.status, 1);
    assert.ok(r.stderr.includes("does not require: GH_TOKEN"), "the unexpected stdin name is named");
    assert.ok(r.stderr.includes("forwards.env"), "forwards are routed to forwards.env");
    assert.ok(!existsSync(join(storeDir, "providers.json")), "no store is written on refusal");
  } finally {
    rmSync(dir, { recursive: true, force: true });
    rmSync(storeDir, { recursive: true, force: true });
  }
});

test("bootstrap CLI: a live store with proxy-shaped models is the already-done refusal", () => {
  const dir = tempDir("pl-bootstrap-ref-");
  const storeDir = tempDir("pl-bootstrap-ref-store-");
  try {
    const modelsPath = writeModels(dir, TWO_PROVIDERS);
    const first = runBootstrap(["--models", modelsPath, "--store-dir", storeDir], "GREENPT_API_KEY=sk-greenpt\nTENSORX_API_KEY=sk-tensorx\n");
    assert.equal(first.status, 0, first.stderr + first.stdout);
    const proxyModels = JSON.parse(JSON.stringify(FIXTURE_MODELS));
    proxyModels.providers.greenpt.baseUrl = `http://${NETWORK_ALIAS}:8081/v1`;
    const r = runBootstrap(["--models", writeModels(dir, proxyModels), "--store-dir", storeDir], "");
    assert.equal(r.status, 1);
    assert.ok(r.stderr.includes("nothing to bootstrap"), "a live store plus proxy-shaped models is the already-done state");
  } finally {
    rmSync(dir, { recursive: true, force: true });
    rmSync(storeDir, { recursive: true, force: true });
  }
});

test("bootstrap CLI: --rederive needs a key for every provider and replaces the store's keys", () => {
  const dir = tempDir("pl-bootstrap-ref-");
  const storeDir = tempDir("pl-bootstrap-ref-store-");
  try {
    const prePath = join(dir, "pre.json");
    writeFileSync(prePath, JSON.stringify({ providers: { greenpt: { baseUrl: "https://api.eu.greenpt.ai/v1", apiKey: "${GREENPT_API_KEY}" } } }, null, 2));
    const missing = runBootstrap(["--models", prePath, "--store-dir", storeDir, "--rederive"], "");
    assert.equal(missing.status, 1);
    assert.match(missing.stderr, /needs a non-empty value for GREENPT_API_KEY/);
    const r = runBootstrap(["--models", prePath, "--store-dir", storeDir, "--rederive"], "GREENPT_API_KEY=sk-greenpt2\n");
    assert.equal(r.status, 0, r.stderr + r.stdout);
    assert.deepEqual(loadKeys(storeDir), { GREENPT_API_KEY: "sk-greenpt2" }, "--rederive replaces the keys");
  } finally {
    rmSync(dir, { recursive: true, force: true });
    rmSync(storeDir, { recursive: true, force: true });
  }
});

test("bootstrap CLI: the image knob flows through to the derived store", () => {
  const dir = tempDir("pl-bootstrap-img-");
  const storeDir = tempDir("pl-bootstrap-img-store-");
  try {
    const modelsPath = writeModels(dir, { providers: { a: { ...FIXTURE_MODELS.providers.greenpt }, b: { ...FIXTURE_MODELS.providers.tensorx } } });
    const r = runBootstrap(["--models", modelsPath, "--store-dir", storeDir, "--image", "haproxytest:9.9"], "GREENPT_API_KEY=sk-g\nTENSORX_API_KEY=sk-t\n");
    assert.equal(r.status, 0, r.stderr + r.stdout);
    const store = loadStore(storeDir);
    assert.equal(store.image, "haproxytest:9.9");
    assert.deepEqual(Object.fromEntries(Object.entries(store.providers).map(([n, e]) => [n, e.port])), { a: DEFAULT_PORT_BASE, b: DEFAULT_PORT_BASE + 1 });
  } finally {
    rmSync(dir, { recursive: true, force: true });
    rmSync(storeDir, { recursive: true, force: true });
  }
});
