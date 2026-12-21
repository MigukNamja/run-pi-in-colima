import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { loadKeys, loadStore, migrate } from "../../src/proxylifecycle/proxylifecycle.mjs";
import { FIXTURE_ENV, FIXTURE_MODELS, MODULE, tempDir, writeEnv, writeModels } from "./proxylifecycle-fixture.mjs";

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

test("migrate: refusals — missing key, literal apiKey, and a new provider whose key is missing from env", () => {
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
    assert.throws(() => migrate({ modelsPath, envPath: join(dir, ".env"), storeDir }), /needs NEW_API_KEY/);
    writeFileSync(join(dir, ".env"), `${readFileSync(join(dir, ".env"), "utf8")}NEW_API_KEY=***\n`, { mode: 0o600 });
    const extended = migrate({ modelsPath, envPath: join(dir, ".env"), storeDir });
    assert.deepEqual(extended.added, ["newguy"]);
    assert.equal(loadStore(storeDir).providers.newguy.port, 8085);
    assert.equal(loadKeys(storeDir).NEW_API_KEY, "***");
    assert.equal(loadStore(storeDir).providers.splash.port, 8083);
  } finally {
    rmSync(dir, { recursive: true, force: true });
    rmSync(storeDir, { recursive: true, force: true });
  }
});
