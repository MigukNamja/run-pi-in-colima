import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { KEYLESS_SENTINEL, loadKeys, loadStore, migrate } from "../../src/proxylifecycle/proxylifecycle.mjs";
import { FIXTURE_ENV, FIXTURE_MODELS, tempDir, writeEnv, writeModels } from "./proxylifecycle-fixture.mjs";

function migrateFixture(run, prefix) {
  const dir = tempDir(`pl-migrate-${prefix}`);
  const storeDir = tempDir(`pl-store-${prefix}`);
  try {
    return run({ dir, storeDir, modelsPath: writeModels(dir), envPath: writeEnv(dir) });
  } finally {
    rmSync(dir, { recursive: true, force: true });
    rmSync(storeDir, { recursive: true, force: true });
  }
}

test("migrate: a fresh migration plans every provider and strips its key from .env", () => {
  migrateFixture(({ dir, storeDir, modelsPath, envPath }) => {
    const plan = migrate({ modelsPath, envPath, storeDir });
    assert.equal(plan.fresh, true, "the first pass over an un-proxied models.json is the fresh one");
    assert.deepEqual(plan.providers, ["greenpt", "kapitsa", "splash", "tensorx"]);
    assert.deepEqual(plan.removedEnvKeys, ["GREENPT_API_KEY", "KAPITSA_API_KEY", "TENSORX_API_KEY"]);
    const envAfter = readFileSync(envPath, "utf8");
    assert.ok(!envAfter.includes("GREENPT_API_KEY"));
    assert.ok(!envAfter.includes("TAILSCALE_AUTHKEY"), "the retired forward name is not in the fixture env, and none appears after the migrate");
  }, "fresh");
});

test("migrate: a fresh pass stores the keys 0600 and re-points models.json at the proxy", () => {
  migrateFixture(({ dir, storeDir, modelsPath }) => {
    const plan = migrate({ modelsPath, envPath: writeEnv(dir), storeDir });
    assert.equal(plan.fresh, true, "the first pass is the fresh one");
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
    assert.equal(loadStore(storeDir).providers.greenpt.upstream, "https://api.eu.greenpt.ai/v1");
  }, "fresh-store");
});

test("migrate: a second pass over an already-migrated tree rewrites nothing", () => {
  migrateFixture(({ dir, storeDir, modelsPath, envPath }) => {
    migrate({ modelsPath, envPath, storeDir });
    const plan2 = migrate({ modelsPath, envPath, storeDir });
    assert.equal(plan2.fresh, false);
    assert.equal(plan2.modelsRewritten, false);
    assert.deepEqual(plan2.removedEnvKeys, []);
    assert.ok(readFileSync(envPath, "utf8").includes("GH_TOKEN=gho-github-token"));
  }, "second");
});

test("migrate: the first pass backs up the env it is about to strip", () => {
  migrateFixture(({ dir, storeDir, envPath }) => {
    migrate({ modelsPath: writeModels(dir), envPath, storeDir });
    const backup = readFileSync(join(storeDir, ".env.pre-proxy.bak"), "utf8");
    assert.ok(backup.includes("GREENPT_API_KEY=sk-greenpt-real"), "the pre-proxy env survives in the store's backup");
    assert.ok(!readFileSync(envPath, "utf8").includes("GREENPT_API_KEY"));
  }, "backup");
});

test("migrate: a provider added to models.json extends the store on the next free port — existing providers never move", () => {
  migrateFixture(({ dir, storeDir, modelsPath, envPath }) => {
    migrate({ modelsPath, envPath, storeDir });
    const grown = JSON.parse(readFileSync(modelsPath, "utf8"));
    grown.providers.omlx = { baseUrl: "http://host.docker.internal:8000/v1", api: "openai-completions", apiKey: KEYLESS_SENTINEL, models: [{ id: "omlx-model" }] };
    writeFileSync(modelsPath, JSON.stringify(grown, null, 2));
    const plan = migrate({ modelsPath, envPath, storeDir });
    assert.equal(plan.fresh, false);
    assert.deepEqual(plan.added, ["omlx"]);
    const store = loadStore(storeDir);
    assert.equal(store.providers.splash.port, 8083, "an added provider never renumbers the store it lands in");
    assert.equal(store.providers.tensorx.port, 8084);
    assert.deepEqual(store.providers.omlx, { port: 8085, upstream: "http://host.docker.internal:8000/v1", apiKeyEnv: null, local: true });
    const rewritten = JSON.parse(readFileSync(modelsPath, "utf8"));
    assert.equal(rewritten.providers.omlx.baseUrl, "http://llmproxy:8085/v1");
  }, "extend-provider");
});

test("migrate: several providers missing from the store land in models.json order on consecutive ports", () => {
  migrateFixture(({ dir, storeDir, modelsPath, envPath }) => {
    migrate({ modelsPath, envPath, storeDir });
    const grown = JSON.parse(readFileSync(modelsPath, "utf8"));
    grown.providers.zeta = { baseUrl: "https://zeta.example/v1", apiKey: KEYLESS_SENTINEL };
    grown.providers.alpha = { baseUrl: "https://alpha.example/v1", apiKey: KEYLESS_SENTINEL };
    writeFileSync(modelsPath, JSON.stringify(grown, null, 2));
    const dry = migrate({ modelsPath, envPath, storeDir, dryRun: true });
    assert.deepEqual(dry.added, ["zeta", "alpha"], "the dry-run reports the additions it would make");
    assert.deepEqual(loadStore(storeDir).providers.omlx ?? null, null, "a dry-run adds nothing to the store");
    assert.equal(JSON.parse(readFileSync(modelsPath, "utf8")).providers.zeta.baseUrl, "https://zeta.example/v1", "a dry-run leaves models.json untouched");
    const plan = migrate({ modelsPath, envPath, storeDir });
    assert.deepEqual(plan.added, ["zeta", "alpha"]);
    const store = loadStore(storeDir);
    assert.equal(store.providers.zeta.port, 8085);
    assert.equal(store.providers.alpha.port, 8086);
    assert.equal(store.providers.splash.port, 8083);
  }, "extend-many");
});

test("migrate: a rotated key re-pasted into .env extends the store — adopted, stripped, backup refreshed", async (t) => {
  migrateFixture(({ dir, storeDir, modelsPath, envPath }) => {
    migrate({ modelsPath, envPath, storeDir });
    const backupBefore = readFileSync(join(storeDir, ".env.pre-proxy.bak"), "utf8");
    assert.ok(backupBefore.includes("GREENPT_API_KEY=sk-greenpt-real"));
    writeFileSync(envPath, FIXTURE_ENV.replace("GREENPT_API_KEY=sk-greenpt-real", "GREENPT_API_KEY=sk-greenpt-ROTATED"), { mode: 0o600 });
    const plan = migrate({ modelsPath, envPath, storeDir });
    assert.equal(plan.fresh, false);
    assert.deepEqual(plan.updatedKeys, ["GREENPT_API_KEY"], "the rotated value is adopted into the store, not ignored");
    assert.deepEqual(plan.removedEnvKeys, ["GREENPT_API_KEY", "KAPITSA_API_KEY", "TENSORX_API_KEY"]);
    assert.deepEqual(loadKeys(storeDir), { GREENPT_API_KEY: "sk-greenpt-ROTATED", KAPITSA_API_KEY: "sk-kapitsa-real", TENSORX_API_KEY: "sk-tensorx-real" }, "the store holds the rotated value; unrotated keys are untouched");
    const envAfter = readFileSync(envPath, "utf8");
    assert.ok(!envAfter.includes("GREENPT_API_KEY"), "the rotated line is stripped after adoption");
    assert.ok(envAfter.includes("GH_TOKEN=gho-github-token"));
  }, "rot");
});

test("migrate: the refreshed backup carries the rotated value and a verify pass leaves it alone", () => {
  migrateFixture(({ dir, storeDir, modelsPath, envPath }) => {
    migrate({ modelsPath, envPath, storeDir });
    const backupBefore = readFileSync(join(storeDir, ".env.pre-proxy.bak"), "utf8");
    writeFileSync(envPath, FIXTURE_ENV.replace("GREENPT_API_KEY=sk-greenpt-real", "GREENPT_API_KEY=sk-greenpt-ROTATED"), { mode: 0o600 });
    migrate({ modelsPath, envPath, storeDir });
    const backupAfter = readFileSync(join(storeDir, ".env.pre-proxy.bak"), "utf8");
    assert.ok(backupAfter.includes("GREENPT_API_KEY=sk-greenpt-ROTATED"), "the backup refreshes so the rotated value also survives outside the store");
    assert.ok(!backupAfter.includes("sk-greenpt-real"), "the refreshed backup reflects the env as it stood before this pass");
    assert.notEqual(backupBefore, backupAfter);
    const plan2 = migrate({ modelsPath, envPath, storeDir });
    assert.deepEqual(plan2.updatedKeys, []);
    assert.equal(readFileSync(join(storeDir, ".env.pre-proxy.bak"), "utf8"), backupAfter, "a verify-only pass leaves the backup untouched");
  }, "rot-backup");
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
