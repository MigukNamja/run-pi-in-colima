import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DEFAULT_PORT_BASE, NETWORK_ALIAS, loadStore } from "../../src/proxylifecycle/proxylifecycle.mjs";
import { tempDir, writeModels, writeStoreDir } from "./proxylifecycle-fixture.mjs";

const RESYNC_MODULE = join(import.meta.dirname, "..", "..", "src", "proxylifecycle", "proxylifecycle-resync.mjs");

const PRE_PROXY = {
  providers: {
    splash: { baseUrl: "http://127.0.0.1:8010/v1", api: "openai-completions", apiKey: "${SPLASH_API_KEY}", models: [{ id: "qwen4-35b" }, { id: "m5-nano-q4" }] },
  },
};

const STALE_STORE = {
  version: 1,
  image: "haproxy:3.4-alpine",
  portBase: DEFAULT_PORT_BASE,
  providers: {
    splash: { port: DEFAULT_PORT_BASE, upstream: "http://127.0.0.1:8001/v1", apiKeyEnv: "SPLASH_API_KEY", local: true },
    "splash-m5nano": { port: DEFAULT_PORT_BASE + 2, upstream: "http://127.0.0.1:8005/v1", apiKeyEnv: "SPLASH_M5NANO_API_KEY", local: true },
  },
};
const STALE_KEYS = "SPLASH_API_KEY=sk-splash\nSPLASH_M5NANO_API_KEY=sk-m5nano\n";

function runResync(args) {
  return spawnSync("node", [RESYNC_MODULE, ...args], { encoding: "utf8" });
}

function clean(dir, storeDir) {
  rmSync(dir, { recursive: true, force: true });
  rmSync(storeDir, { recursive: true, force: true });
}

test("resync: a live store re-derives from the consolidated host config, preserves keys byte-for-byte, rewrites models to proxy mode", () => {
  const dir = tempDir("pl-resync-");
  const storeDir = tempDir("pl-resync-store-");
  try {
    const modelsPath = writeModels(dir, PRE_PROXY);
    writeStoreDir(storeDir, STALE_STORE, STALE_KEYS);
    const keysBefore = readFileSync(join(storeDir, "provider-keys.env"), "utf8");

    const r = runResync(["--models", modelsPath, "--store-dir", storeDir]);
    assert.equal(r.status, 0, r.stderr + r.stdout);

    assert.equal(readFileSync(join(storeDir, "provider-keys.env"), "utf8"), keysBefore, "resync preserves the keys file byte-for-byte — it never invents, replaces or drops a key");
    const store = loadStore(storeDir);
    assert.deepEqual(Object.keys(store.providers), ["splash"], "the re-derived store carries exactly the host config's providers — the split splash-m5nano is gone");
    assert.equal(store.providers.splash.upstream, "http://127.0.0.1:8010/v1", "the re-derived splash pins the consolidated host router upstream");
    assert.equal(store.providers.splash.apiKeyEnv, "SPLASH_API_KEY", "the re-derived splash keeps its key env name");

    const models = JSON.parse(readFileSync(modelsPath, "utf8"));
    assert.equal(models.providers.splash.baseUrl, `http://${NETWORK_ALIAS}:${DEFAULT_PORT_BASE}/v1`, "the models doc is rewritten to proxy mode");
    assert.equal(models.providers.splash.apiKey, "no key required", "a keyed provider's models apiKey becomes the keyless sentinel");
    assert.deepEqual(models.providers.splash.models.map((m) => m.id), ["qwen4-35b", "m5-nano-q4"], "both served models survive the rewrite");
    assert.match(r.stdout, /resync committed/, "the report announces a committed re-sync");
    assert.match(r.stdout, /SPLASH_API_KEY/, "the report names the preserved key");
  } finally {
    clean(dir, storeDir);
  }
});

test("resync: a required key the store does not hold refuses and changes nothing", () => {
  const dir = tempDir("pl-resync-");
  const storeDir = tempDir("pl-resync-store-");
  try {
    const preProxy = { providers: {
      splash: { ...PRE_PROXY.providers.splash },
      tensorx: { baseUrl: "https://api.tensorx.example/v1", api: "openai-completions", apiKey: "${TENSORX_API_KEY}", models: [{ id: "tx-1" }] },
    } };
    const modelsPath = writeModels(dir, preProxy);
    writeStoreDir(storeDir, STALE_STORE, "SPLASH_API_KEY=sk-splash\n");
    const storeBefore = readFileSync(join(storeDir, "providers.json"), "utf8");
    const modelsBefore = readFileSync(modelsPath, "utf8");

    const r = runResync(["--models", modelsPath, "--store-dir", storeDir]);
    assert.equal(r.status, 1, `a missing key must refuse: ${r.stderr}`);
    assert.ok(r.stderr.includes("TENSORX_API_KEY"), `the missing key is named in the refusal: ${r.stderr}`);
    assert.ok(r.stderr.includes("provider-keys.env"), `the remedy names the keys file: ${r.stderr}`);
    assert.equal(readFileSync(join(storeDir, "providers.json"), "utf8"), storeBefore, "a refused resync leaves providers.json untouched");
    assert.equal(readFileSync(modelsPath, "utf8"), modelsBefore, "a refused resync leaves models.json untouched");
  } finally {
    clean(dir, storeDir);
  }
});

test("resync: a store with no keys file refuses and names how to establish the keys", () => {
  const dir = tempDir("pl-resync-");
  const storeDir = tempDir("pl-resync-store-");
  try {
    const modelsPath = writeModels(dir, PRE_PROXY);
    mkdirSync(storeDir, { recursive: true, mode: 0o700 });
    writeFileSync(join(storeDir, "providers.json"), JSON.stringify(STALE_STORE, null, 2), { mode: 0o600 });
    const modelsBefore = readFileSync(modelsPath, "utf8");

    const r = runResync(["--models", modelsPath, "--store-dir", storeDir]);
    assert.equal(r.status, 1, `a missing keys file must refuse: ${r.stderr}`);
    assert.ok(r.stderr.includes("provider-keys.env"), `the refusal names the keys file: ${r.stderr}`);
    assert.equal(readFileSync(modelsPath, "utf8"), modelsBefore, "a refused resync leaves models.json untouched");
    assert.ok(!existsSync(join(storeDir, "provider-keys.env")), "a refused resync never creates a keys file");
  } finally {
    clean(dir, storeDir);
  }
});

test("resync: no live store refuses and points at the store-establishing commands", () => {
  const dir = tempDir("pl-resync-");
  const storeDir = tempDir("pl-resync-store-");
  try {
    const modelsPath = writeModels(dir, PRE_PROXY);
    const r = runResync(["--models", modelsPath, "--store-dir", storeDir]);
    assert.equal(r.status, 1, `a missing store must refuse: ${r.stderr}`);
    assert.ok(r.stderr.includes("bin/bootstrap-store.sh"), `the refusal names the fresh-host store command: ${r.stderr}`);
    assert.ok(r.stderr.includes("bin/migrate-proxy-stage1.sh"), `the refusal names the migration store command: ${r.stderr}`);
    assert.ok(!existsSync(join(storeDir, "providers.json")), "a refused resync creates no store");
  } finally {
    clean(dir, storeDir);
  }
});

test("resync: proxy-shaped input refuses before any store mutation because the real upstreams are unrecoverable from it", () => {
  const dir = tempDir("pl-resync-");
  const storeDir = tempDir("pl-resync-store-");
  try {
    const proxyModels = JSON.parse(JSON.stringify(PRE_PROXY));
    proxyModels.providers.splash.baseUrl = `http://${NETWORK_ALIAS}:${DEFAULT_PORT_BASE}/v1`;
    const modelsPath = writeModels(dir, proxyModels);
    writeStoreDir(storeDir, STALE_STORE, STALE_KEYS);
    const storeBefore = readFileSync(join(storeDir, "providers.json"), "utf8");
    const keysBefore = readFileSync(join(storeDir, "provider-keys.env"), "utf8");
    const modelsBefore = readFileSync(modelsPath, "utf8");

    const r = runResync(["--models", modelsPath, "--store-dir", storeDir]);
    assert.equal(r.status, 1, `proxy-shaped input must refuse: ${r.stderr}`);
    assert.ok(r.stderr.includes("already proxy-shaped"), `the refusal names the proxy-shape problem: ${r.stderr}`);
    assert.ok(r.stderr.includes(NETWORK_ALIAS), `the refusal names the proxy alias: ${r.stderr}`);
    assert.equal(readFileSync(join(storeDir, "providers.json"), "utf8"), storeBefore, "a refused resync leaves providers.json untouched — the proxy-shape rejection runs before the store is rewritten");
    assert.equal(readFileSync(join(storeDir, "provider-keys.env"), "utf8"), keysBefore, "a refused resync leaves the keys file untouched");
    assert.equal(readFileSync(modelsPath, "utf8"), modelsBefore, "a refused resync leaves models.json untouched");
  } finally {
    clean(dir, storeDir);
  }
});

test("resync: a models doc with no providers object refuses before touching the store", () => {
  const dir = tempDir("pl-resync-");
  const storeDir = tempDir("pl-resync-store-");
  try {
    const modelsPath = writeModels(dir, { models: [] });
    const r = runResync(["--models", modelsPath, "--store-dir", storeDir]);
    assert.equal(r.status, 1, `a providers-less doc must refuse: ${r.stderr}`);
    assert.ok(r.stderr.includes("no providers object"), `the refusal names the missing providers object: ${r.stderr}`);
    assert.ok(!existsSync(join(storeDir, "providers.json")), "a providers-less refusal writes no store");
  } finally {
    clean(dir, storeDir);
  }
});

test("resync: --dry-run validates and reports without writing the store or the models", () => {
  const dir = tempDir("pl-resync-");
  const storeDir = tempDir("pl-resync-store-");
  try {
    const modelsPath = writeModels(dir, PRE_PROXY);
    writeStoreDir(storeDir, STALE_STORE, STALE_KEYS);
    const storeBefore = readFileSync(join(storeDir, "providers.json"), "utf8");
    const modelsBefore = readFileSync(modelsPath, "utf8");

    const r = runResync(["--models", modelsPath, "--store-dir", storeDir, "--dry-run"]);
    assert.equal(r.status, 0, r.stderr + r.stdout);
    assert.match(r.stdout, /dry-run/, "the report announces a dry run");
    assert.equal(readFileSync(join(storeDir, "providers.json"), "utf8"), storeBefore, "a dry run leaves providers.json untouched");
    assert.equal(readFileSync(modelsPath, "utf8"), modelsBefore, "a dry run leaves models.json untouched");
  } finally {
    clean(dir, storeDir);
  }
});

test("resync: re-deriving from the same pre-proxy input is deterministic across runs", () => {
  const dir = tempDir("pl-resync-");
  const storeDir = tempDir("pl-resync-store-");
  try {
    const modelsPath = writeModels(dir, PRE_PROXY);
    writeStoreDir(storeDir, STALE_STORE, STALE_KEYS);
    const first = runResync(["--models", modelsPath, "--store-dir", storeDir]);
    assert.equal(first.status, 0, first.stderr + first.stdout);
    const storeFirst = readFileSync(join(storeDir, "providers.json"), "utf8");
    const modelsFirst = readFileSync(modelsPath, "utf8");

    writeStoreDir(storeDir, STALE_STORE, STALE_KEYS);
    writeModels(dir, PRE_PROXY);
    const second = runResync(["--models", modelsPath, "--store-dir", storeDir]);
    assert.equal(second.status, 0, second.stderr + second.stdout);
    assert.equal(readFileSync(join(storeDir, "providers.json"), "utf8"), storeFirst, "the re-derived store is byte-identical across runs — an unchanged host config produces no spurious change");
    assert.equal(readFileSync(modelsPath, "utf8"), modelsFirst, "the rewritten models doc is byte-identical across runs");
  } finally {
    clean(dir, storeDir);
  }
});