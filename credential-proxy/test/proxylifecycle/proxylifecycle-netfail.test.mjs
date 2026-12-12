import { after, test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startProxyLifecycle } from "../../src/proxylifecycle/proxylifecycle.mjs";
import { fakeDockerFor, lifeFixture } from "./proxylifecycle-lifecycle-cases.mjs";

const scratchTmp = mkdtempSync(join(tmpdir(), "pl-netfail-tmp-"));
process.env.TMPDIR = scratchTmp;
after(() => rmSync(scratchTmp, { recursive: true, force: true }));

test("startProxyLifecycle: a refused network create removes the run dir and rethrows, starting nothing", async () => {
  const f = lifeFixture();
  try {
    const docker = fakeDockerFor(f.cfgText, { networkError: new Error("permission denied while creating the network") });
    await assert.rejects(
      () => startProxyLifecycle({ storeDir: f.storeDir, docker, noSignalHandlers: true }),
      /permission denied while creating the network/,
      "the network create failure propagates out of the lifecycle untouched",
    );
    assert.deepEqual(
      readdirSync(scratchTmp).filter((n) => n.startsWith("rpi-proxy-")),
      [],
      "the run config dir the refused network orphaned is removed",
    );
    assert.ok(!docker.calls.some((c) => c[0] === "start"), "nothing starts after the network refuses");
    assert.ok(!docker.calls.some((c) => c[0] === "rm"), "nothing is torn down, no container was ever created");
  } finally {
    f.dispose();
  }
});
