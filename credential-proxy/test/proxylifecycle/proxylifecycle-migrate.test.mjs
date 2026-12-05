import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { KEYLESS_SENTINEL, loadKeys, loadStore, migrate } from "../../src/proxylifecycle/proxylifecycle.mjs";
import { FIXTURE_ENV, FIXTURE_MODELS, tempDir, writeEnv, writeModels } from "./proxylifecycle-fixture.mjs";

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
    assert.ok(!envAfter.includes("TAILSCALE_AUTHKEY"), "the retired forward name is not in the fixture env, and none appears after the migrate");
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
