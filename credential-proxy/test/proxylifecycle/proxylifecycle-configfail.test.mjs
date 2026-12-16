import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { deriveStoreFromModels, startProxyLifecycle, GITHUB_TOKEN_NAME } from "../../src/proxylifecycle/proxylifecycle.mjs";
import { FIXTURE_MODELS, fakeDockerFor, tempDir, withEnv, writeStoreDir } from "./proxylifecycle-fixture.mjs";
import { removeConfigDir } from "../../src/proxylifecycle/proxylifecycle-lifecycle.mjs";

test("startProxyLifecycle: a config-generation failure removes the run dir and rethrows, starting nothing", async () => {
  const dir = tempDir("pl-cfgfail-");
  const scratchTmp = mkdtempSync(join(tmpdir(), "pl-tmproot-"));
  const emptyBin = join(dir, "bin");
  mkdirSync(emptyBin);
  try {
    const storeDir = join(dir, "store");
    const store = deriveStoreFromModels({ providers: { greenpt: FIXTURE_MODELS.providers.greenpt } });
    writeStoreDir(storeDir, store, `GREENPT_API_KEY=sk-greenpt-real\n${GITHUB_TOKEN_NAME}=ghfake-readonly-token-0000\n`);
    const docker = fakeDockerFor("");
    await withEnv({ TMPDIR: scratchTmp, PATH: emptyBin }, async () => {
      await assert.rejects(
        () => startProxyLifecycle({ storeDir, docker, noSignalHandlers: true }),
        /openssl req failed while generating the GitHub route's CA/,
      );
      assert.deepEqual(readdirSync(scratchTmp), [], "the half-built run config dir is removed");
      assert.equal(docker.calls.length, 0, "no docker call happens after the failure");
    });
  } finally {
    rmSync(scratchTmp, { recursive: true, force: true });
    rmSync(dir, { recursive: true, force: true });
  }
});

test("startProxyLifecycle: a network-create failure removes the generated run dir and rethrows the docker error", async () => {
  const dir = tempDir("pl-netfail-");
  const scratchTmp = mkdtempSync(join(tmpdir(), "pl-tmproot-"));
  try {
    const storeDir = join(dir, "store");
    const store = deriveStoreFromModels({ providers: { greenpt: FIXTURE_MODELS.providers.greenpt } });
    writeStoreDir(storeDir, store, "GREENPT_API_KEY=sk-greenpt-real\n");
    const docker = fakeDockerFor("", { networkError: new Error("network create failed: driver error") });
    await withEnv({ TMPDIR: scratchTmp }, async () => {
      await assert.rejects(
        () => startProxyLifecycle({ storeDir, docker, noSignalHandlers: true }),
        /network create failed: driver error/,
      );
      assert.deepEqual(readdirSync(scratchTmp), [], "the generated run config dir is removed once the network create fails");
    });
    assert.ok(
      docker.calls.some((call) => call[0] === "network" && call[1] === "create"),
      "the network create was attempted, so the run dir above was the one this failure orphaned",
    );
  } finally {
    rmSync(scratchTmp, { recursive: true, force: true });
    rmSync(dir, { recursive: true, force: true });
  }
});

test("removeConfigDir: a removal that throws is forgiven with a teardown warning, not rethrown", () => {
  const base = mkdtempSync(join(tmpdir(), "rpi-proxy-cfg-"));
  try {
    const blocker = join(base, "not-a-dir");
    writeFileSync(blocker, "x");
    assert.doesNotThrow(() => removeConfigDir(join(blocker, "sub")));
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});
