import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";
import { KEYLESS_SENTINEL, loadKeys, loadStore } from "../../src/proxylifecycle/proxylifecycle.mjs";
import { MODULE, FIXTURE_ENV, FIXTURE_MODELS, tempDir, writeEnv, writeModels } from "./proxylifecycle-fixture.mjs";

test("stage1 migration: dry-run announces the plan and writes nothing", async () => {
  const dir = tempDir("pl-stage1-");
  const storeDir = tempDir("pl-stage1-store-");
  try {
    const modelsPath = writeModels(dir);
    const envPath = writeEnv(dir);
    const r = spawnSync("node", [MODULE, "migrate", "--models", modelsPath, "--env", envPath, "--store-dir", storeDir, "--dry-run"], { encoding: "utf8" });
    assert.equal(r.status, 0, r.stderr + r.stdout);
    assert.ok(!existsSync(join(storeDir, "providers.json")), "dry-run must not create the store");
    assert.ok(r.stdout.includes("(dry-run, nothing written)"));
    assert.ok(r.stdout.includes("models.json rewritten to proxy mode"), "the dry-run plan announces the models rewrite");
  } finally {
    rmSync(dir, { recursive: true, force: true });
    rmSync(storeDir, { recursive: true, force: true });
  }
});

test("stage1 migration: the subprocess run lands store, keys, proxied models and a scoped env", async () => {
  const dir = tempDir("pl-stage1-real-");
  const storeDir = tempDir("pl-stage1-real-store-");
  try {
    const modelsPath = writeModels(dir);
    const envPath = writeEnv(dir);
    const r = spawnSync("node", [MODULE, "migrate", "--models", modelsPath, "--env", envPath, "--store-dir", storeDir], { encoding: "utf8" });
    assert.equal(r.status, 0, r.stderr + r.stdout);
    const store = loadStore(storeDir);
    assert.deepEqual(loadKeys(storeDir), { GREENPT_API_KEY: "sk-greenpt-real", KAPITSA_API_KEY: "sk-kapitsa-real", TENSORX_API_KEY: "sk-tensorx-real" });
    assert.equal(store.providers.greenpt.upstream, "https://api.eu.greenpt.ai/v1", "the env-driven pass pins the real upstream");
    for (const f of ["providers.json", "provider-keys.env"]) {
      assert.equal(statSync(join(storeDir, f)).mode & 0o777, 0o600, `${f} must be 0600`);
    }
    const models = JSON.parse(readFileSync(modelsPath, "utf8"));
    assert.equal(models.providers.greenpt.baseUrl, "http://llmproxy:8081/v1");
    assert.equal(models.providers.greenpt.apiKey, KEYLESS_SENTINEL);
    assert.equal(models.providers.splash.baseUrl, "http://llmproxy:8083/v1");
    assert.equal(models.providers.splash.apiKey, KEYLESS_SENTINEL);
    const envAfter = readFileSync(envPath, "utf8");
    assert.ok(!envAfter.includes("GREENPT_API_KEY") && envAfter.includes("GH_TOKEN=gho-github-token"));
    assert.ok(readFileSync(join(storeDir, ".env.pre-proxy.bak"), "utf8").includes("GREENPT_API_KEY=sk-greenpt-real"), "the pre-proxy env rides the backup inside the store");
  } finally {
    rmSync(dir, { recursive: true, force: true });
    rmSync(storeDir, { recursive: true, force: true });
  }
});

test("stage1 migration: a refused run leaves the tree untouched — no store, no rewritten models", async () => {
  const dir = tempDir("pl-stage1-ref-");
  const storeDir = tempDir("pl-stage1-ref-store-");
  try {
    const modelsPath = writeModels(dir);
    const envPath = writeEnv(dir, "GH_TOKEN=gho-x\nGREENPT_API_KEY=sk-real\n");
    const r = spawnSync("node", [MODULE, "migrate", "--models", modelsPath, "--env", envPath, "--store-dir", storeDir], { encoding: "utf8" });
    assert.equal(r.status, 1, "a missing KAPITSA_API_KEY must refuse the subprocess run");
    assert.ok(r.stderr.includes("needs KAPITSA_API_KEY"), r.stderr);
    assert.ok(!r.stderr.match(/^\s+at /m), "no stack frames on the refusal");
    assert.ok(!existsSync(join(storeDir, "providers.json")), "no store may exist after a refused migration");
    assert.ok(!JSON.parse(readFileSync(modelsPath, "utf8")).providers.greenpt.baseUrl.includes("llmproxy"), "models.json is untouched by a refused run");
    assert.ok(readFileSync(envPath, "utf8").includes("GREENPT_API_KEY"), "the env file is untouched by a refused run");
    void FIXTURE_MODELS;
  } finally {
    rmSync(dir, { recursive: true, force: true });
    rmSync(storeDir, { recursive: true, force: true });
  }
});

test("stage1 migration: FIXTURE_ENV carries the forward names the store must not swallow", () => {
  assert.ok(FIXTURE_ENV.includes("GH_TOKEN=gho-github-token"), "the fixture env carries the github forward");
  assert.ok(FIXTURE_ENV.includes("TAILSCALE_AUTHKEY=tskey-auth-real"), "the fixture env carries the tailscale forward");
  assert.ok(FIXTURE_ENV.endsWith("\n"));
});
