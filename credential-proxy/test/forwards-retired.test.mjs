import { test } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { checkForwards, FORWARDABLE_NAMES, loadForwards, planEnv, RETIRED_NAMES } from "../src/forwards.mjs";
import { ProxyConfigError } from "../src/proxylifecycle/proxylifecycle.mjs";
import { disposeStore, storeFixture } from "./forwards-fixture.mjs";
import { captureStderr } from "./stderrcapture-fixture.mjs";

test("#1332: RETIRED_NAMES is exported and order-stable, and the retired name is off the forwardable vocabulary", () => {
  assert.deepEqual(RETIRED_NAMES, ["TAILSCALE_AUTHKEY"]);
  assert.ok(!FORWARDABLE_NAMES.includes(RETIRED_NAMES[0]), "a retired name must not still forward");
});

test("#1332: a leftover TAILSCALE_AUTHKEY line refuses checkForwards with the one-line repair", () => {
  const dir = storeFixture("GH_TOKEN=gho_ok\nTAILSCALE_AUTHKEY=tskey-x\n");
  try {
    assert.throws(() => checkForwards({ storeDir: dir }), (e) => {
      assert.ok(e instanceof ProxyConfigError);
      const file = join(dir, "forwards.env");
      assert.equal(
        e.message,
        `TAILSCALE_AUTHKEY is a retired forward (the sandbox no longer joins the tailnet) — delete the TAILSCALE_AUTHKEY= line from ${file}, then re-run`,
      );
      return true;
    });
  } finally {
    disposeStore(dir);
  }
});

test("#1332: an empty leftover TAILSCALE_AUTHKEY line gets the retired refusal too — retirement outranks the empty-value check", () => {
  const dir = storeFixture("TAILSCALE_AUTHKEY=\n");
  try {
    assert.throws(() => checkForwards({ storeDir: dir }), (e) => {
      assert.ok(e instanceof ProxyConfigError);
      assert.match(e.message, /retired forward/);
      return true;
    });
  } finally {
    disposeStore(dir);
  }
});

test("#1332: loadForwards drops a leftover TAILSCALE_AUTHKEY value instead of refusing — the layer below checkForwards stays launch-shaped", () => {
  const dir = storeFixture("GH_TOKEN=gho_ok\nTAILSCALE_AUTHKEY=tskey-x\n");
  const err = captureStderr();
  let map;
  try {
    map = loadForwards({ storeDir: dir });
  } finally {
    err.restore();
    disposeStore(dir);
  }
  assert.deepEqual(map, { GH_TOKEN: "gho_ok" });
  assert.match(err.text(), /TAILSCALE_AUTHKEY/, "the drop names itself on stderr, never the value");
  assert.doesNotMatch(err.text(), /tskey-x/);
});

test("#1332: order pin — the empty-leftover drop runs before refuseEmptyForwards, so a retired empty line never throws while a declared empty name still does", () => {
  const tolerant = storeFixture("GH_TOKEN=gho_ok\nTAILSCALE_AUTHKEY=\n");
  try {
    assert.deepEqual(loadForwards({ storeDir: tolerant }), { GH_TOKEN: "gho_ok" });
  } finally {
    disposeStore(tolerant);
  }
  const refusing = storeFixture("GH_TOKEN=\nTAILSCALE_AUTHKEY=\n");
  try {
    assert.throws(() => loadForwards({ storeDir: refusing }), (e) => {
      assert.ok(e instanceof ProxyConfigError);
      assert.match(e.message, /GH_TOKEN/);
      assert.doesNotMatch(e.message, /TAILSCALE_AUTHKEY/, "the retired name is already gone when the empty check runs");
      return true;
    });
  } finally {
    disposeStore(refusing);
  }
});

test("#1332: planEnv never forwards the retired name — the sandbox env layer stays clean", () => {
  const plan = planEnv({
    declared: FORWARDABLE_NAMES,
    forwards: { GH_TOKEN: "gho_ok", TAILSCALE_AUTHKEY: "tskey-x" },
    exclude: ["TAILSCALE_AUTHKEY"],
  });
  assert.deepEqual(plan.forwarded, { GH_TOKEN: "gho_ok" });
  assert.ok(!("TAILSCALE_AUTHKEY" in plan.forwarded), "the retired name ships nowhere");
  assert.deepEqual(plan.undeclared, [], "the excluded retired name is not reported as an undeclared residual");
});

test("#1332: the layers that keep the containers clean hold — GUARD_DELETES removes the ambient copy and buildPassthroughEnv is a whitelist, so the pin is defence in depth, not the only wall", () => {
  assert.equal(planEnv({ declared: ["GH_TOKEN"], forwards: { GH_TOKEN: "gho_x" } }).forwarded.GH_TOKEN, "gho_x");
  assert.deepEqual(planEnv({ declared: [], forwards: { TAILSCALE_AUTHKEY: "tskey-x" } }).toDelete, []);
  assert.deepEqual(RETIRED_NAMES, ["TAILSCALE_AUTHKEY"], "GUARD_DELETES (bin/lib/test/interactiveslice.test.mjs, afkslicemainmts.test.mjs) deletes the ambient copy and the tui-run passthrough whitelist names no Tailscale credential after this ticket");
});
