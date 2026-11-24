import { test } from "node:test";
import assert from "node:assert/strict";
import { deriveStoreFromModels, haproxyConfig } from "../../src/proxylifecycle/proxylifecycle.mjs";
import { STEWARD_PORT, stewardConfigLines } from "../../src/proxylifecycle/proxylifecycle-config.mjs";
import { MANAGER_STEWARD_PORT, managerAllowlist } from "../../src/proxylifecycle/proxylifecycle-manager.mjs";
import { FIXTURE_MODELS } from "./proxylifecycle-fixture.mjs";

const store = () => deriveStoreFromModels({ providers: { greenpt: FIXTURE_MODELS.providers.greenpt } });
const SUBNET = "172.22.0.0/16";
const KEYS = { GREENPT_API_KEY: "sk-greenpt-real" };

test("#1029 the steward listener is absent unless asked for and leaves the provider listeners unchanged", () => {
  const plain = haproxyConfig(store(), KEYS);
  assert.ok(!plain.includes("listen steward"));
  assert.ok(haproxyConfig(store(), KEYS, { steward: true, stewardSubnet: SUBNET }).startsWith(plain.trimEnd()));
});

test("#1029 the steward listener forwards to the host with a loopback Host and no browser identity", () => {
  const cfg = haproxyConfig(store(), KEYS, { steward: true, stewardSubnet: SUBNET });
  assert.match(cfg, /listen steward\n {2}bind \*:4400\n/);
  assert.match(cfg, /server steward host\.docker\.internal:4400/);
  assert.match(cfg, /set-header Host 127\.0\.0\.1:4400/);
  for (const h of ["Origin", "x-vito-token", "Forwarded"]) assert.ok(cfg.includes(`del-header ${h}`), h);
  assert.match(cfg, /deny deny_status 403 if !METH_POST !METH_GET/);
});

test("#1029 only health and the manager routes pass the listener's path allowlist, never decision or the browser token route", () => {
  const rule = stewardConfigLines(SUBNET).find((l) => l.includes("path_reg ^/api/vito/"));
  const re = new RegExp(rule.match(/path_reg (\S+) /)[1]);
  for (const ok of ["/api/vito/health", "/api/vito/managers/m1/tasks", "/api/vito/managers/m1/task-message", "/api/vito/managers/m1/task-cancel", "/api/vito/managers/m1/task-retry", "/api/vito/managers/m1/actions"]) assert.ok(re.test(ok), ok);
  for (const no of ["/api/vito/token", "/api/vito/runs", "/api/vito/managers/m1/decision", "/api/vito/managers/m1/tasks/x", "/api/vito/health/x", "/api/v1/runs", "/"]) assert.ok(!re.test(no), no);
});

test("#1029 the allowlist's steward port is the listener's port", () => {
  assert.equal(MANAGER_STEWARD_PORT, STEWARD_PORT);
  assert.equal(managerAllowlist().reachable[0].ports, STEWARD_PORT);
});

test("#1029 the steward listener refuses every source outside the run network's subnet, before any request is read", () => {
  const lines = stewardConfigLines(SUBNET);
  const reject = lines.indexOf(`  tcp-request connection reject unless { src ${SUBNET} }`);
  assert.ok(reject > lines.indexOf("  bind *:4400"), "the rule sits in the steward listener");
  assert.ok(reject < lines.findIndex((l) => l.includes("http-request")), "the rule precedes every http-request rule");
});

test("#1029 a steward listener without a usable subnet refuses to render rather than listening to every source", () => {
  for (const bad of [undefined, "", "none", "172.22.0.0", "any", "0.0.0.0/0; x"]) {
    assert.throws(() => stewardConfigLines(bad), /subnet/, String(bad));
  }
  assert.throws(() => haproxyConfig(store(), KEYS, { steward: true }), /subnet/);
});
