/**
 * #334/#357: the provider sweep keeps the runner-parse semantics, the
 * empty-name reporter's runner-declared verdict, and the resolveEnv shape
 * canary.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { runLib, withEnvFile } from "./envcheck-helpers.mjs";

test("#334/#357: the provider sweep keeps the runner-parse semantics (whitespace/quote shapes refuse) — the names come from the store", () => {
  const dir = mkdtempSync(join(tmpdir(), "envcheck-334-shapes2-"));
  try {
    const SECRET = "FAKE-legacy-SHAPE-4c7d";
    const models = join(dir, "models.json");
    writeFileSync(models, JSON.stringify({ providers: { greenpt: { baseUrl: "http://llmproxy:8081/v1", apiKey: "no key required", models: [] } } }));
    withEnvFile(`  GREENPT_API_KEY=${SECRET}\n`, (f) => {
      chmodSync(f, 0o600);
      const r = runLib(`env_refuse_proxy_provider_env_entries "${f}" "${models}" GREENPT_API_KEY`);
      assert.equal(r.status, 1, "leading spaces: must refuse");
      assert.match(r.stderr, /GREENPT_API_KEY/, "leading spaces: the name is named");
      assert.ok(!r.stderr.includes(SECRET), "leading spaces: the value is never echoed");
    });
    withEnvFile(`GREENPT_API_KEY = ${SECRET}\n`, (f) => {
      chmodSync(f, 0o600);
      const r = runLib(`env_refuse_proxy_provider_env_entries "${f}" "${models}" GREENPT_API_KEY`);
      assert.equal(r.status, 1, "space before =: must refuse");
      assert.match(r.stderr, /GREENPT_API_KEY/, "space before =: the name is named");
      assert.ok(!r.stderr.includes(SECRET), "space before =: the value is never echoed");
    });
    withEnvFile(`GREENPT_API_KEY=${SECRET}\r\n`, (f) => {
      chmodSync(f, 0o600);
      const r = runLib(`env_refuse_proxy_provider_env_entries "${f}" "${models}" GREENPT_API_KEY`);
      assert.equal(r.status, 1, "CRLF: must refuse");
      assert.match(r.stderr, /GREENPT_API_KEY/, "CRLF: the name is named");
      assert.ok(!r.stderr.includes(SECRET), "CRLF: the value is never echoed");
    });
    withEnvFile(`export GREENPT_API_KEY=${SECRET}\n`, (f) => {
      chmodSync(f, 0o600);
      const r = runLib(`env_refuse_proxy_provider_env_entries "${f}" "${models}" GREENPT_API_KEY`);
      assert.equal(r.status, 0, r.stderr, "an export-prefixed line is not a runner declaration — no refusal");
    });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("#334: env_forward_empty_names reports runner-declared empty names only (parser semantics)", () => {
  withEnvFile("  GREENPT_API_KEY=\n", (f) => {
    const r = runLib(`env_forward_empty_names "${f}"`);
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.stdout.trim(), "GREENPT_API_KEY");
  });
  withEnvFile("KAPITSA_API_KEY = \n", (f) => {
    const r = runLib(`env_forward_empty_names "${f}"`);
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.stdout.trim(), "KAPITSA_API_KEY");
  });
  withEnvFile("GREENPT_API_KEY=\r\n", (f) => {
    const r = runLib(`env_forward_empty_names "${f}"`);
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.stdout.trim(), "GREENPT_API_KEY");
  });
  withEnvFile("export GREENPT_API_KEY=\n# GREENPT_API_KEY=\nGREENPT_API_KEY=  valued  \n", (f) => {
    const r = runLib(`env_forward_empty_names "${f}"`);
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.stdout.trim(), "", "export-prefixed, commented, and valued lines are not empty declarations");
  });
});

test("#334: canary — the runner's resolveEnv ambient fallback shape is still the installed one (documented, not patched)", () => {
  const distPath = resolve(import.meta.dirname, "..", "..", "..", "node_modules", "@ai-hero", "sandcastle", "dist", "index.js");
  assert.ok(existsSync(distPath), "@ai-hero/sandcastle dist not found — locate the new env construction before trusting the #334 ambient-fallback premises");
  const dist = readFileSync(distPath, "utf8");
  const i = dist.indexOf("var resolveEnv");
  assert.ok(i > -1, "resolveEnv not found in the installed dist — if it was renamed or moved, re-verify the refusal's empty-line premise and the smoke's approximation posture against the new code");
  const body = dist.slice(i, i + 2000);
  assert.match(body, /parseEnvFile\(/, "resolveEnv must still read the parsed .env file");
  assert.match(body, /Object\.(keys|entries)\(sandcastleEnv\)/, "resolveEnv must still iterate DECLARED keys only — the any-line refusal's premise");
  assert.match(body, /\|\|\s*\(?process\.env\[/, "the ambient fallback (sandcastleEnv[key] || process.env[key]) is the #334 carrier — if this shape changed, the empty-line refusal may over- or under-refuse; re-verify");
});
