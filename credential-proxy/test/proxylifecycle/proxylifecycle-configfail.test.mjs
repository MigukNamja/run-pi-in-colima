import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { deriveStoreFromModels, startProxyLifecycle, GITHUB_TOKEN_NAME } from "../../src/proxylifecycle/proxylifecycle.mjs";
import { FIXTURE_MODELS, fakeDockerFor, tempDir, writeStoreDir } from "./proxylifecycle-fixture.mjs";

test("startProxyLifecycle: a config-generation failure removes the run dir and rethrows, starting nothing", async () => {
  const dir = tempDir("pl-cfgfail-");
  const scratchTmp = mkdtempSync(join(tmpdir(), "pl-tmproot-"));
  const emptyBin = join(dir, "bin");
  mkdirSync(emptyBin);
  const saved = { TMPDIR: process.env.TMPDIR, PATH: process.env.PATH };
  try {
    const storeDir = join(dir, "store");
    const store = deriveStoreFromModels({ providers: { greenpt: FIXTURE_MODELS.providers.greenpt } });
    writeStoreDir(storeDir, store, `GREENPT_API_KEY=sk-greenpt-real\n${GITHUB_TOKEN_NAME}=ghfake-readonly-token-0000\n`);
    const docker = fakeDockerFor("");
    process.env.TMPDIR = scratchTmp;
    process.env.PATH = emptyBin;
    await assert.rejects(
      () => startProxyLifecycle({ storeDir, docker, noSignalHandlers: true }),
      /openssl req failed while generating the GitHub route's CA/,
    );
    assert.deepEqual(readdirSync(scratchTmp), [], "the half-built run config dir is removed");
    assert.equal(docker.calls.length, 0, "no docker call happens after the failure");
  } finally {
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    rmSync(scratchTmp, { recursive: true, force: true });
    rmSync(dir, { recursive: true, force: true });
  }
});
