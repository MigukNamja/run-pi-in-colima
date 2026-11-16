/**
 * #334: env_refuse_proxy_provider_env_entries — valued and empty provider
 * lines, the keyless sentinel, and the half-migration/remedy verdicts over
 * models.json custody.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runLib, withEnvFile } from "./envcheck-helpers.mjs";

test("#334: env_refuse_proxy_provider_env_entries passes a clean .env with a sentinel-shaped models file", () => {
  withEnvFile("GH_TOKEN=gho_test_value\nTRACKER_BLOCK=keep\n", (f) => {
    chmodSync(f, 0o600);
    const dir = mkdtempSync(join(tmpdir(), "envcheck-334-"));
    const models = join(dir, "models.json");
    writeFileSync(models, JSON.stringify({ providers: { greenpt: { baseUrl: "http://llmproxy:8081/v1", apiKey: "no key required", models: [] } } }));
    try {
      const r = runLib(`env_refuse_proxy_provider_env_entries "${f}" "${models}" GREENPT_API_KEY KAPITSA_API_KEY`);
      assert.equal(r.status, 0, r.stderr);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

test("#334: env_refuse_proxy_provider_env_entries refuses a valued provider line and never echoes the value", () => {
  const SECRET = "sk-test-DO-NOT-ECHO-9f3a2b";
  withEnvFile(`GREENPT_API_KEY=${SECRET}\nGH_TOKEN=gho_test_value\n`, (f) => {
    chmodSync(f, 0o600);
    const dir = mkdtempSync(join(tmpdir(), "envcheck-334-"));
    const models = join(dir, "models.json");
    writeFileSync(models, JSON.stringify({ providers: { greenpt: { baseUrl: "http://llmproxy:8081/v1", apiKey: "no key required", models: [] } } }));
    try {
      const r = runLib(`env_refuse_proxy_provider_env_entries "${f}" "${models}" GREENPT_API_KEY KAPITSA_API_KEY`);
      assert.equal(r.status, 1, "a valued provider line must refuse in proxy mode");
      assert.match(r.stderr, /GREENPT_API_KEY/);
      assert.match(r.stderr, /docker run -e/, "the carrier is named");
      assert.match(r.stderr, /migrate-proxy-stage1\.sh/, "the remedy is named");
      assert.ok(!r.stderr.includes(SECRET) && !r.stdout.includes(SECRET), "the refusal must never echo the key value");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

test("#334: env_refuse_proxy_provider_env_entries refuses an EMPTY provider line as the ambient channel", () => {
  withEnvFile("KAPITSA_API_KEY=\nGH_TOKEN=gho_test_value\n", (f) => {
    chmodSync(f, 0o600);
    const dir = mkdtempSync(join(tmpdir(), "envcheck-334-"));
    const models = join(dir, "models.json");
    writeFileSync(models, JSON.stringify({ providers: { greenpt: { baseUrl: "http://llmproxy:8081/v1", apiKey: "no key required", models: [] } } }));
    try {
      const r = runLib(`env_refuse_proxy_provider_env_entries "${f}" "${models}" GREENPT_API_KEY KAPITSA_API_KEY`);
      assert.equal(r.status, 1, "an empty declaration re-opens the ambient channel and must refuse");
      assert.match(r.stderr, /KAPITSA_API_KEY/);
      assert.match(r.stderr, /ambient host shell env/, "the #334 channel is named");
      assert.match(r.stderr, /#334/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

test("#334: env_refuse_proxy_provider_env_entries refuses the keyless sentinel itself in .env (no flow may park it there)", () => {
  withEnvFile("GREENPT_API_KEY=no key required\n", (f) => {
    chmodSync(f, 0o600);
    const dir = mkdtempSync(join(tmpdir(), "envcheck-334-"));
    const models = join(dir, "models.json");
    writeFileSync(models, JSON.stringify({ providers: { greenpt: { baseUrl: "http://llmproxy:8081/v1", apiKey: "no key required", models: [] } } }));
    try {
      const r = runLib(`env_refuse_proxy_provider_env_entries "${f}" "${models}" GREENPT_API_KEY`);
      assert.equal(r.status, 1, "a sentinel-valued provider line is still a provider line in .env");
      assert.match(r.stderr, /GREENPT_API_KEY/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

test("#334: env_refuse_proxy_provider_env_entries names the half-migrated remedy when models.json still declares refs", () => {
  withEnvFile("GREENPT_API_KEY=sk-still-legacy\n", (f) => {
    chmodSync(f, 0o600);
    const dir = mkdtempSync(join(tmpdir(), "envcheck-334-"));
    const models = join(dir, "models.json");
    writeFileSync(models, JSON.stringify({ providers: { greenpt: { baseUrl: "https://api.eu.greenpt.ai/v1", apiKey: "${GREENPT_API_KEY}", models: [] } } }));
    try {
      const r = runLib(`env_refuse_proxy_provider_env_entries "${f}" "${models}" GREENPT_API_KEY`);
      assert.equal(r.status, 1);
      assert.match(r.stderr, /half-done/);
      assert.match(r.stderr, /migrate-proxy-stage1\.sh/, "the migrate remedy wins while models.json still declares refs");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

test("#334: env_refuse_proxy_provider_env_entries refuses refs-models + store + clean .env (re-provision reverted the proxy shape)", () => {
  withEnvFile("GH_TOKEN=gho_test_value\n", (f) => {
    chmodSync(f, 0o600);
    const dir = mkdtempSync(join(tmpdir(), "envcheck-334-"));
    const models = join(dir, "models.json");
    writeFileSync(models, JSON.stringify({ providers: { greenpt: { baseUrl: "https://api.eu.greenpt.ai/v1", apiKey: "${GREENPT_API_KEY}", models: [] } } }));
    try {
      const r = runLib(`env_refuse_proxy_provider_env_entries "${f}" "${models}" GREENPT_API_KEY`);
      assert.equal(r.status, 1, "store live + direct-upstream models is an incoherent launch");
      assert.match(r.stderr, /direct upstreams/);
      assert.match(r.stderr, /migrate-proxy-stage1\.sh/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

test("#334: env_refuse_proxy_provider_env_entries passes clean .env when the models file is missing (undetermined shape)", () => {
  withEnvFile("GH_TOKEN=gho_test_value\n", (f) => {
    chmodSync(f, 0o600);
    const r = runLib(`env_refuse_proxy_provider_env_entries "${f}" "${join(tmpdir(), "envcheck-334-none", "models.json")}" GREENPT_API_KEY`);
    assert.equal(r.status, 0, r.stderr);
  });
});
