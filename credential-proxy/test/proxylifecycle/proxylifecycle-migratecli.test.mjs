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

test("rederive: the CLI rebuilds the store from the picked set, preserves the keys, and rewrites --out to proxy mode", () => {
  const dir = tempDir("pl-rederive-");
  const storeDir = tempDir("pl-rederive-store-");
  try {
    const modelsPath = writeModels(dir);
    const envPath = writeEnv(dir);
    migrate({ modelsPath, envPath, storeDir });
    const keysBefore = readFileSync(join(storeDir, "provider-keys.env"), "utf8");
    const changed = JSON.parse(JSON.stringify(FIXTURE_MODELS));
    changed.providers.splash.baseUrl = "http://host.docker.internal:8006/v1";
    const pickedPath = join(dir, "picked.json");
    writeFileSync(pickedPath, JSON.stringify(changed, null, 2) + "\n");
    const outPath = join(dir, "sandbox-models.json");
    writeFileSync(outPath, readFileSync(modelsPath, "utf8"));
    const r = spawnSync("node", [MODULE, "rederive", "--models", pickedPath, "--store-dir", storeDir, "--out", outPath], { encoding: "utf8" });
    assert.equal(r.status, 0, r.stderr);
    assert.ok(r.stdout.includes("store re-derived at"), r.stdout);
    assert.ok(r.stdout.includes("keys preserved [GREENPT_API_KEY, KAPITSA_API_KEY, TENSORX_API_KEY]"), r.stdout);
    const store = loadStore(storeDir);
    assert.equal(store.providers.splash.upstream, "http://host.docker.internal:8006/v1", "the host-config change reaches the store's upstream");
    assert.equal(store.providers.greenpt.upstream, "https://api.eu.greenpt.ai/v1", "the untouched providers keep their upstreams");
    const out = JSON.parse(readFileSync(outPath, "utf8"));
    assert.equal(out.providers.splash.baseUrl, "http://llmproxy:8083/v1", "the sandbox file points at the re-derived listener port");
    assert.equal(readFileSync(join(storeDir, "provider-keys.env"), "utf8"), keysBefore, "the store's keys are preserved verbatim");
  } finally {
    rmSync(dir, { recursive: true, force: true });
    rmSync(storeDir, { recursive: true, force: true });
  }
});

test("rederive: the CLI refuses a missing or aliased --out before any write", () => {
  const dir = tempDir("pl-rederive-usage-");
  const storeDir = tempDir("pl-rederive-usage-store-");
  try {
    const modelsPath = writeModels(dir);
    const envPath = writeEnv(dir);
    migrate({ modelsPath, envPath, storeDir });
    const storeBefore = readFileSync(join(storeDir, "providers.json"), "utf8");
    const pickedPath = join(dir, "picked.json");
    writeFileSync(pickedPath, JSON.stringify(FIXTURE_MODELS, null, 2) + "\n");
    const pickedBefore = readFileSync(pickedPath, "utf8");
    const rNoOut = spawnSync("node", [MODULE, "rederive", "--models", pickedPath, "--store-dir", storeDir], { encoding: "utf8" });
    assert.equal(rNoOut.status, 1, rNoOut.stderr);
    assert.ok(rNoOut.stderr.includes("--models and --out"), rNoOut.stderr);
    const rAliased = spawnSync("node", [MODULE, "rederive", "--models", pickedPath, "--store-dir", storeDir, "--out", pickedPath], { encoding: "utf8" });
    assert.equal(rAliased.status, 1, rAliased.stderr);
    assert.ok(rAliased.stderr.includes("--out === --models"), rAliased.stderr);
    assert.equal(readFileSync(join(storeDir, "providers.json"), "utf8"), storeBefore, "the store is untouched by a refused rederive");
    assert.equal(readFileSync(pickedPath, "utf8"), pickedBefore, "the picked set is never overwritten");
  } finally {
    rmSync(dir, { recursive: true, force: true });
    rmSync(storeDir, { recursive: true, force: true });
  }
});

test("rederive: a picked provider whose key the store lacks refuses before any write", () => {
  const dir = tempDir("pl-rederive-missing-");
  const storeDir = tempDir("pl-rederive-missing-store-");
  try {
    const modelsPath = writeModels(dir);
    const envPath = writeEnv(dir);
    migrate({ modelsPath, envPath, storeDir });
    const storeBefore = readFileSync(join(storeDir, "providers.json"), "utf8");
    const keysBefore = readFileSync(join(storeDir, "provider-keys.env"), "utf8");
    const added = JSON.parse(JSON.stringify(FIXTURE_MODELS));
    added.providers.newguy = { baseUrl: "https://new.example/v1", apiKey: "${NEW_API_KEY}", models: [{ id: "n-1" }] };
    const pickedPath = join(dir, "picked.json");
    writeFileSync(pickedPath, JSON.stringify(added, null, 2) + "\n");
    const outPath = join(dir, "out.json");
    writeFileSync(outPath, "{}\n");
    const r = spawnSync("node", [MODULE, "rederive", "--models", pickedPath, "--store-dir", storeDir, "--out", outPath], { encoding: "utf8" });
    assert.equal(r.status, 1, r.stderr);
    assert.ok(r.stderr.includes("NEW_API_KEY"), r.stderr);
    assert.ok(r.stderr.includes("provider-keys.env"), r.stderr);
    assert.equal(readFileSync(join(storeDir, "providers.json"), "utf8"), storeBefore, "the store is untouched on refusal");
    assert.equal(readFileSync(join(storeDir, "provider-keys.env"), "utf8"), keysBefore, "the keys are untouched on refusal");
    assert.equal(readFileSync(outPath, "utf8"), "{}\n", "the out file is untouched on refusal");
  } finally {
    rmSync(dir, { recursive: true, force: true });
    rmSync(storeDir, { recursive: true, force: true });
  }
});

test("rederive: re-running over an unchanged picked set is byte-idempotent", () => {
  const dir = tempDir("pl-rederive-idem-");
  const storeDir = tempDir("pl-rederive-idem-store-");
  try {
    const modelsPath = writeModels(dir);
    const envPath = writeEnv(dir);
    migrate({ modelsPath, envPath, storeDir });
    const pickedPath = join(dir, "picked.json");
    writeFileSync(pickedPath, JSON.stringify(FIXTURE_MODELS, null, 2) + "\n");
    const outPath = join(dir, "out.json");
    writeFileSync(outPath, readFileSync(modelsPath, "utf8"));
    let r = spawnSync("node", [MODULE, "rederive", "--models", pickedPath, "--store-dir", storeDir, "--out", outPath], { encoding: "utf8" });
    assert.equal(r.status, 0, r.stderr);
    const outFirst = readFileSync(outPath, "utf8");
    const storeFirst = readFileSync(join(storeDir, "providers.json"), "utf8");
    r = spawnSync("node", [MODULE, "rederive", "--models", pickedPath, "--store-dir", storeDir, "--out", outPath], { encoding: "utf8" });
    assert.equal(r.status, 0, r.stderr);
    assert.equal(readFileSync(outPath, "utf8"), outFirst, "the second re-derive leaves the models file byte-identical");
    assert.equal(readFileSync(join(storeDir, "providers.json"), "utf8"), storeFirst, "the second re-derive leaves the store byte-identical");
  } finally {
    rmSync(dir, { recursive: true, force: true });
    rmSync(storeDir, { recursive: true, force: true });
  }
});

test("rederive: a corrupt store refuses and is left untouched", () => {
  const dir = tempDir("pl-rederive-corrupt-");
  const storeDir = tempDir("pl-rederive-corrupt-store-");
  try {
    mkdirSync(storeDir, { recursive: true });
    writeFileSync(join(storeDir, "providers.json"), "{ not json\n", { mode: 0o600 });
    writeFileSync(join(storeDir, "provider-keys.env"), "GREENPT_API_KEY=***\n", { mode: 0o600 });
    const pickedPath = join(dir, "picked.json");
    writeFileSync(pickedPath, JSON.stringify(FIXTURE_MODELS, null, 2) + "\n");
    const outPath = join(dir, "out.json");
    writeFileSync(outPath, "{}\n");
    const r = spawnSync("node", [MODULE, "rederive", "--models", pickedPath, "--store-dir", storeDir, "--out", outPath], { encoding: "utf8" });
    assert.equal(r.status, 1, r.stderr);
    assert.ok(r.stderr.includes("providers.json"), r.stderr);
    assert.equal(readFileSync(join(storeDir, "providers.json"), "utf8"), "{ not json\n", "the corrupt store is left for the operator, never silently rewritten");
    assert.equal(readFileSync(outPath, "utf8"), "{}\n");
  } finally {
    rmSync(dir, { recursive: true, force: true });
    rmSync(storeDir, { recursive: true, force: true });
  }
});
