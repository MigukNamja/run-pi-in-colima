import { test } from "node:test";
import assert from "node:assert/strict";
import { rmSync } from "node:fs";
import { startProxyLifecycle } from "../../src/proxylifecycle/proxylifecycle.mjs";
import { haproxyConfig, gatewayConfigLines, GATEWAY_PORT } from "../../src/proxylifecycle/proxylifecycle-config.mjs";
import { fakeDockerFor, lifeFixture, tarOfWithPax } from "./proxylifecycle-lifecycle-cases.mjs";

test("verifyCopiedConfig: a pax-extended archive (GNU tar) still yields the exact config bytes", async () => {
  const f = lifeFixture();
  try {
    const docker = fakeDockerFor(f.cfgText, { cpOut: tarOfWithPax(f.cfgText) });
    const life = await startProxyLifecycle({ storeDir: f.storeDir, docker, noSignalHandlers: true });
    assert.match(life.container, /^rpi-proxy-/, "a pax-extended archive verifies clean and the run proceeds");
    await life.teardown();
  } finally {
    f.dispose();
  }
});

test("verifyCopiedConfig: the cp-out verification happens after cp and before start", async () => {
  const f = lifeFixture();
  try {
    const docker = fakeDockerFor(f.cfgText);
    const life = await startProxyLifecycle({ storeDir: f.storeDir, docker, noSignalHandlers: true });
    const cpIn = docker.calls.findIndex((c) => c[0] === "cp" && c[1].endsWith(".cfg") && !c[1].startsWith("rpi-proxy-"));
    const cpOut = docker.calls.findIndex((c) => c[0] === "cp" && c[c.length - 1] === "-");
    const start = docker.calls.findIndex((c) => c[0] === "start");
    assert.ok(cpIn >= 0 && cpOut >= 0, `both copies are recorded on the docker stub (cp-in ${cpIn}, cp-out ${cpOut})`);
    assert.ok(cpIn >= 0 && cpOut > cpIn && start > cpOut, `ordering must be cp-in (${cpIn}) → cp-out verify (${cpOut}) → start (${start})`);
    await life.teardown();
  } finally {
    f.dispose();
  }
});

test("verifyCopiedConfig: a sha-mismatching copy names the container and the byte count", async () => {
  const f = lifeFixture();
  try {
    const docker = fakeDockerFor(f.cfgText, { cpOut: tarOfWithPax(f.cfgText + "\n# rogue line\n") });
    await assert.rejects(
      () => startProxyLifecycle({ storeDir: f.storeDir, docker, noSignalHandlers: true }),
      /config copy verification failed[\s\S]*usr\/local\/etc\/haproxy\/haproxy\.cfg: \d+ bytes/,
    );
  } finally {
    f.dispose();
  }
});

test("verifyCopiedConfig: a 0644 copy (other-readable, non-writable) passes the mode gate", async () => {
  const f = lifeFixture();
  try {
    const docker = fakeDockerFor(f.cfgText);
    const life = await startProxyLifecycle({ storeDir: f.storeDir, docker, noSignalHandlers: true });
    assert.match(life.container, /^rpi-proxy-/, "an other-readable copy passes the mode gate and the run proceeds to start");
    await life.teardown();
  } finally {
    f.dispose();
  }
});

test("haproxyConfig: an https keyed provider and a local http provider render their listeners", () => {
  const store = { providers: {
    "a b": { port: 4001, upstream: "https://api.example.com/v1", apiKeyEnv: "A_KEY" },
    local: { port: 4002, upstream: "http://127.0.0.1:8080" },
  } };
  const cfg = haproxyConfig(store, { A_KEY: "k" });
  assert.match(cfg, /listen p_a_b\n {2}bind \*:4001/);
  assert.match(cfg, /server upstream api\.example\.com:443 ssl verify required/);
  assert.match(cfg, /set-header Authorization "Bearer \$\{A_KEY\}"/);
  assert.match(cfg, /listen p_local\n[\s\S]*set-header Host 127\.0\.0\.1:8080[\s\S]*server upstream 127\.0\.0\.1:8080\n/);
  assert.match(cfg, /METH_GET !\{ path_reg \^\/v1\/models\$ \} !\{ path_reg \^\/health\$ \} !\{ path_reg \^\/props\$ \}/);
  assert.equal(cfg.endsWith("\n"), true);
});

test("haproxyConfig: a missing key, a non-http upstream and a bad subnet or port are refused", () => {
  const keyed = { providers: { p: { port: 1, upstream: "https://x.test", apiKeyEnv: "K" } } };
  assert.throws(() => haproxyConfig(keyed, {}), /needs a non-empty K/);
  assert.throws(() => haproxyConfig({ providers: { p: { port: 1, upstream: "ftp://x.test" } } }, {}), /must be an http/);
  assert.throws(() => gatewayConfigLines("nope", 80), /needs the run network's IPv4 subnet/);
  assert.throws(() => gatewayConfigLines("10.0.0.0/24", 0), /needs the agent gateway's port/);
});

test("haproxyConfig: the steward and gateway listeners are appended when enabled", () => {
  const cfg = haproxyConfig({ providers: {} }, {}, { steward: true, stewardSubnet: "10.1.0.0/24", gateway: { port: 4999 }, gatewaySubnet: "10.2.0.0/24" });
  assert.match(cfg, /listen steward[\s\S]*src 10\.1\.0\.0\/24/);
  assert.match(cfg, /listen gateway[\s\S]*src 10\.2\.0\.0\/24[\s\S]*server gateway host\.docker\.internal:4999/);
  assert.match(gatewayConfigLines("10.2.0.0/24", 4999).join("\n"), new RegExp(`bind \\*:${GATEWAY_PORT}`));
});
