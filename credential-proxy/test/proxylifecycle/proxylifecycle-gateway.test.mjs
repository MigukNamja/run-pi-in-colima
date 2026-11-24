import { test } from "node:test";
import assert from "node:assert/strict";
import { deriveStoreFromModels, haproxyConfig, loadKeys, loadStore, startProxyLifecycle } from "../../src/proxylifecycle/proxylifecycle.mjs";
import { GATEWAY_PORT, STEWARD_PORT, gatewayConfigLines } from "../../src/proxylifecycle/proxylifecycle-config.mjs";
import { FIXTURE_MODELS } from "./proxylifecycle-fixture.mjs";
import { fakeDockerFor, lifeFixture } from "./proxylifecycle-lifecycle-cases.mjs";

const store = () => deriveStoreFromModels({ providers: { greenpt: FIXTURE_MODELS.providers.greenpt } });
const KEYS = { GREENPT_API_KEY: "sk-greenpt-real" };
const SUBNET = "172.22.0.0/16";
const GW = { port: 51234 };

test("#1045 the gateway listener is absent unless asked for and never rides with the steward listener", () => {
  const plain = haproxyConfig(store(), KEYS);
  const cfg = haproxyConfig(store(), KEYS, { gateway: GW, gatewaySubnet: SUBNET });
  assert.ok(!plain.includes("listen gateway"));
  assert.ok(cfg.startsWith(plain.trimEnd()));
  assert.ok(!cfg.includes("listen steward"));
  assert.notEqual(GATEWAY_PORT, STEWARD_PORT);
});

test("#1045 the gateway listener forwards to the per-run host port and keeps the bearer header", () => {
  const cfg = haproxyConfig(store(), KEYS, { gateway: GW, gatewaySubnet: SUBNET });
  assert.match(cfg, new RegExp(`listen gateway\\n {2}bind \\*:${GATEWAY_PORT}\\n`));
  assert.match(cfg, /server gateway host\.docker\.internal:51234/);
  assert.match(cfg, /set-header Host 127\.0\.0\.1:51234/);
  assert.ok(!cfg.includes("del-header Authorization"));
  for (const h of ["Origin", "x-vito-token", "x-vito-host-token", "Forwarded"]) assert.ok(cfg.includes(`del-header ${h}`), h);
});

test("#1045 only the gateway's own routes pass the listener's path allowlist", () => {
  const rule = gatewayConfigLines(SUBNET, 5000).find((l) => l.includes("path_reg ^/v1/"));
  const re = new RegExp(rule.match(/path_reg (\S+) /)[1]);
  for (const ok of ["/v1/report", "/v1/dispatch", "/v1/issues/7", "/v1/issues/7/labels"]) assert.ok(re.test(ok), ok);
  for (const no of ["/v1/issues", "/v1/issues/x", "/v1/issues/7/labels/x", "/api/vito/health", "/v1/report/x", "/"]) assert.ok(!re.test(no), no);
});

test("#1045 the gateway listener refuses sources outside the subnet before reading any request", () => {
  const lines = gatewayConfigLines(SUBNET, 5000);
  const reject = lines.indexOf(`  tcp-request connection reject unless { src ${SUBNET} }`);
  assert.ok(reject > lines.indexOf(`  bind *:${GATEWAY_PORT}`));
  assert.ok(reject < lines.findIndex((l) => l.includes("http-request")));
});

test("#1045 a gateway listener without a usable subnet or port refuses to render", () => {
  for (const bad of [undefined, "", "none", "0.0.0.0/0; x"]) assert.throws(() => gatewayConfigLines(bad, 5000), /subnet/, String(bad));
  for (const bad of [undefined, 0, 70000, 1.5, "80"]) assert.throws(() => gatewayConfigLines(SUBNET, bad), /port/, String(bad));
});

test("#1045 a gateway run pins the listener to the new network's subnet before the sidecar starts", async () => {
  const f = lifeFixture();
  try {
    const cfgText = haproxyConfig(loadStore(f.storeDir), loadKeys(f.storeDir), { gateway: GW, gatewaySubnet: SUBNET });
    const base = fakeDockerFor(cfgText);
    const docker = (args) => {
      if (args[0] !== "network" || args[1] !== "inspect") return base(args);
      base.calls.push(args);
      return `${SUBNET}\n`;
    };
    docker.calls = base.calls;
    const life = await startProxyLifecycle({ storeDir: f.storeDir, docker, noSignalHandlers: true, internalNetwork: true, gateway: GW });
    const idx = (a, b) => docker.calls.findIndex((c) => c[0] === a && c[1] === b);
    assert.ok(idx("network", "create") < idx("network", "inspect"));
    assert.ok(idx("network", "inspect") < docker.calls.findIndex((c) => c[0] === "start"));
    await life.teardown();
  } finally {
    f.dispose();
  }
});

test("#1045 a gateway run on a network with no readable subnet fails closed and removes the network", async () => {
  const f = lifeFixture();
  try {
    const base = fakeDockerFor("");
    const docker = (args) => {
      if (args[0] !== "network" || args[1] !== "inspect") return base(args);
      base.calls.push(args);
      return "\n";
    };
    docker.calls = base.calls;
    await assert.rejects(() => startProxyLifecycle({ storeDir: f.storeDir, docker, noSignalHandlers: true, gateway: GW }), /subnet/);
    assert.ok(docker.calls.some((c) => c[0] === "network" && c[1] === "rm"));
    assert.ok(!docker.calls.some((c) => c[0] === "start"));
  } finally {
    f.dispose();
  }
});
