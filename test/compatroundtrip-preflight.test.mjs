import { test } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { materialize, runInstaller } from "../harness/lib/compatmaterialize.mjs";
import { launcherPreflightScript, liveStoreFixture, runMatrixScript } from "../harness/lib/compatrender.mjs";

test("the post-upgrade preflight matrix refuses store-absent, then the era .env's valued lines, then passes once the store is live and .env is names-only", () => {
  const work = mkdtempSync(join(tmpdir(), "compatrt-preflight-"));
  try {
    const m = materialize(work);
    const run = runInstaller(m);
    assert.equal(run.status, 0, `the installer round trip must succeed first: ${run.stderr.slice(-2000)}`);

    const matrix = launcherPreflightScript(m);
    const before = runMatrixScript(work, m, matrix.script);
    assert.notEqual(before.status, 0, "no store on the host: the post-upgrade launcher must refuse (#357: launching fails closed)");
    assert.match(before.stderr, /no credential-proxy store at .* — the store is the one credential source/);
    assert.match(before.stderr, /run bin\/bootstrap-store\.sh/, "the refusal must name the fresh-host remedy");
    assert.match(before.stderr, /run bin\/migrate-proxy-stage1\.sh/, "the refusal must name the era-.env remedy");

    liveStoreFixture(m);
    const namesOnly = runMatrixScript(work, m, matrix.script);
    assert.notEqual(namesOnly.status, 0, "the era .env carries valued provider lines: proxy mode is names-only, the preflight must refuse");
    assert.match(namesOnly.stderr, /2 provider key line\(s\) for \[GREENPT_API_KEY, TENSORX_API_KEY\] in \.sandcastle\/\.env while the store is live and \.sandcastle\/models\.json still declares env refs — the migration is half-done/);
    assert.match(namesOnly.stderr, /run bin\/migrate-proxy-stage1\.sh — it moves the values into the store and rewrites \.sandcastle\/models\.json to the proxy shape/);

    const envPath = join(m.repo, ".sandcastle", ".env");
    const migrated = readFileSync(envPath, "utf8")
      .split("\n")
      .filter((l) => !/^(GREENPT_API_KEY|TENSORX_API_KEY|GH_TOKEN|COMPAT_CANARY)=/.test(l))
      .join("\n");
    writeFileSync(envPath, migrated);
    chmodSync(envPath, 0o600);
    const modelsPath = join(m.repo, ".sandcastle", "models.json");
    const models = JSON.parse(readFileSync(modelsPath, "utf8"));
    for (const p of Object.values(models.providers)) if (p.apiKey?.startsWith("${")) p.apiKey = "no key required";
    writeFileSync(modelsPath, JSON.stringify(models, null, 2) + "\n");
    const after = runMatrixScript(work, m, matrix.script);
    assert.equal(
      after.status,
      0,
      `after the store is live and .env is names-only the preflight matrix must pass\n--- stderr ---\n${after.stderr.slice(-2000)}`,
    );
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
});
