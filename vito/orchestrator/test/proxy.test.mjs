import { test } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { FORWARD_NAMES, proxySummaryOf, startCredProxy } from "../src/proxy.mjs";
import { PROXY_LABEL, PROXY_LABEL_STAGE } from "../../../.sandcastle/proxylifecycle/proxylifecycle.mjs";
import { cleanup, fakeDocker, tempDir } from "./proxy-fixture.mjs";
import { FORWARD_TOKEN, SENTINEL_KEY_VALUE, writeStore } from "./proxy-scenario.mjs";

test("FORWARD_NAMES is the forwardable manifest", () => {
  assert.deepEqual(FORWARD_NAMES, ["GH_TOKEN", "TAILSCALE_AUTHKEY", "OBSIDIAN_API_KEY"]);
});

test("startCredProxy: one labeled network + sidecar, forwards cross, teardown removes both", async () => {
  const storeDir = tempDir("vito-proxy-store-");
  writeStore(storeDir);
  const docker = fakeDocker();
  try {
    const handle = await startCredProxy({ storeDir, docker, noSignalHandlers: true });
    try {
      assert.ok(handle.runId, "handle carries a runId");
      assert.match(handle.network, /^rpi-proxy-/);
      assert.equal(handle.container, handle.network);
      assert.deepEqual(handle.env, { GH_TOKEN: FORWARD_TOKEN });
      assert.deepEqual(proxySummaryOf(handle), { runId: handle.runId, network: handle.network, container: handle.container });

      const joined = docker.calls.map((c) => c.join(" "));
      assert.equal(joined.filter((c) => c.startsWith("network create")).length, 1, "exactly one network");
      const createCalls = joined.filter((c) => c.startsWith("create --name"));
      assert.equal(createCalls.length, 1, "exactly one sidecar");
      assert.ok(createCalls[0].includes(`--label ${PROXY_LABEL}=${PROXY_LABEL_STAGE}`), "the sidecar carries the credproxy label");
      assert.ok(createCalls[0].includes("--network-alias llmproxy"));
      assert.ok(createCalls[0].includes(`--network ${handle.network}`));
      assert.ok(createCalls[0].includes(`--env-file ${join(storeDir, "provider-keys.env")}`), "only the sidecar reads the key file");
      assert.ok(joined.some((c) => c.startsWith("cp ") && c.endsWith(" -")), "the config copy is verified before start");
      assert.ok(joined.some((c) => c.startsWith(`start ${handle.container}`)));
      const allArgv = joined.join("\n");
      assert.ok(!allArgv.includes(SENTINEL_KEY_VALUE), "the key value never rides a docker argv");
    } finally {
      const pre = docker.calls.length;
      await handle.teardown();
      await handle.teardown();
      const post = docker.calls.slice(pre).map((c) => c.join(" "));
      assert.equal(post.filter((c) => c.startsWith("rm -f rpi-proxy-")).length, 1, "sidecar removed exactly once");
      assert.ok(post.some((c) => c.startsWith(`network rm ${handle.network}`)), "network removed with the sidecar");
    }
  } finally {
    cleanup([storeDir]);
  }
});
