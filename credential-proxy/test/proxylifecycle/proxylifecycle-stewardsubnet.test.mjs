import { test } from "node:test";
import assert from "node:assert/strict";
import { haproxyConfig, loadKeys, loadStore, startProxyLifecycle } from "../../src/proxylifecycle/proxylifecycle.mjs";
import { fakeDockerFor, lifeFixture } from "./proxylifecycle-lifecycle-cases.mjs";

const SUBNET = "172.22.0.0/16";

function dockerWithSubnet(cfgText, subnet) {
  const base = fakeDockerFor(cfgText);
  const fn = (args) => {
    if (args[0] !== "network" || args[1] !== "inspect") return base(args);
    base.calls.push(args);
    return subnet;
  };
  fn.calls = base.calls;
  return fn;
}

test("#1029 a steward run reads the new network's subnet and pins the listener to it before the sidecar starts", async () => {
  const f = lifeFixture();
  try {
    const cfgText = haproxyConfig(loadStore(f.storeDir), loadKeys(f.storeDir), { steward: true, stewardSubnet: SUBNET });
    const docker = dockerWithSubnet(cfgText, `${SUBNET}\n`);
    const life = await startProxyLifecycle({ storeDir: f.storeDir, docker, noSignalHandlers: true, internalNetwork: true, steward: true });
    const idx = (a, b) => docker.calls.findIndex((c) => c[0] === a && c[1] === b);
    assert.ok(idx("network", "create") < idx("network", "inspect"), "the subnet is read after the network exists");
    assert.ok(idx("network", "inspect") < docker.calls.findIndex((c) => c[0] === "start"), "and before the sidecar starts");
    await life.teardown();
  } finally {
    f.dispose();
  }
});

test("#1029 a steward run on a network with no readable IPv4 subnet fails closed and removes the network", async () => {
  const f = lifeFixture();
  try {
    const docker = dockerWithSubnet("", "\n");
    await assert.rejects(() => startProxyLifecycle({ storeDir: f.storeDir, docker, noSignalHandlers: true, steward: true }), /subnet/);
    assert.ok(docker.calls.some((c) => c[0] === "network" && c[1] === "rm"), "the half-made network is removed");
    assert.ok(!docker.calls.some((c) => c[0] === "start"), "no sidecar starts");
  } finally {
    f.dispose();
  }
});
