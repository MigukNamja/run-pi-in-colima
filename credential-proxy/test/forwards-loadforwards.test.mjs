import { test } from "node:test";
import assert from "node:assert/strict";
import { chmodSync } from "node:fs";
import { join } from "node:path";
import { loadForwards } from "../src/forwards.mjs";
import { ProxyConfigError } from "../src/proxylifecycle/proxylifecycle.mjs";
import { FORWARDABLE_NAMES } from "../src/forwards.mjs";
import { captureStderr, disposeStore, storeFixture } from "./forwards-fixture.mjs";

test("loadForwards: no forwards.env means nothing is forwarded", () => {
  const dir = storeFixture();
  try {
    assert.deepEqual(loadForwards({ storeDir: dir }), {});
  } finally {
    disposeStore(dir);
  }
});

test("loadForwards: a 0600 forwards.env yields its name/value map", () => {
  const dir = storeFixture("GH_TOKEN=gho_test_value\nTAILSCALE_AUTHKEY=tskey_test\n");
  try {
    assert.deepEqual(loadForwards({ storeDir: dir }), {
      GH_TOKEN: "gho_test_value",
      TAILSCALE_AUTHKEY: "tskey_test",
    });
  } finally {
    disposeStore(dir);
  }
});

test("loadForwards: quoted values are unquoted like every other env map", () => {
  const dir = storeFixture('GH_TOKEN="gho_quoted"\n');
  try {
    assert.deepEqual(loadForwards({ storeDir: dir }), { GH_TOKEN: "gho_quoted" });
  } finally {
    disposeStore(dir);
  }
});

test("loadForwards: a loose forwards.env refuses (fail-closed, loadKeys posture)", () => {
  const dir = storeFixture("GH_TOKEN=gho_test_value\n");
  chmodSync(join(dir, "forwards.env"), 0o644);
  try {
    assert.throws(() => loadForwards({ storeDir: dir }), (e) => {
      assert.ok(e instanceof ProxyConfigError);
      assert.match(e.message, /not 0600/);
      return true;
    });
  } finally {
    disposeStore(dir);
  }
});

test("loadForwards: an empty value is a declared-but-unsupplied name — refuses naming both", () => {
  const dir = storeFixture("GH_TOKEN=gho_ok\nTAILSCALE_AUTHKEY=\n");
  try {
    assert.throws(() => loadForwards({ storeDir: dir }), (e) => {
      assert.ok(e instanceof ProxyConfigError);
      assert.match(e.message, /TAILSCALE_AUTHKEY/);
      assert.match(e.message, /forwards\.env/);
      return true;
    });
  } finally {
    disposeStore(dir);
  }
});

test("loadForwards: the exclude list drops launcher-scoped names (afk never carries TAILSCALE)", () => {
  const dir = storeFixture("GH_TOKEN=gho_test_value\nTAILSCALE_AUTHKEY=tskey_test\n");
  try {
    assert.deepEqual(loadForwards({ storeDir: dir, exclude: ["TAILSCALE_AUTHKEY"] }), {
      GH_TOKEN: "gho_test_value",
    });
  } finally {
    disposeStore(dir);
  }
});

test("#343: a provider name in forwards.env is dropped from the map and warned about by name — the value never ships to the runner env", () => {
  const dir = storeFixture("GH_TOKEN=gho_ok\nGREENPT_API_KEY=pk-leak-DO-NOT-ECHO\n");
  const err = captureStderr();
  let map;
  try {
    map = loadForwards({ storeDir: dir });
  } finally {
    err.restore();
    disposeStore(dir);
  }
  assert.deepEqual(map, { GH_TOKEN: "gho_ok" });
  const warned = err.text();
  assert.match(warned, /GREENPT_API_KEY/, "the warning must name the dropped forward");
  assert.doesNotMatch(warned, /pk-leak-DO-NOT-ECHO/, "the warning must never echo the value");
  assert.match(warned, /provider-keys\.env/, "the warning must point at the only legitimate supply path for provider keys");
});

test("#343: default-deny — an unlisted non-provider name is dropped too; the three stage-1 forwardable names survive", () => {
  const dir = storeFixture("GH_TOKEN=gho_ok\nTAILSCALE_AUTHKEY=tskey_ok\nOBSIDIAN_API_KEY=obs_ok\nMYSERVICE_TOKEN=tok_unknown\n");
  const err = captureStderr();
  let map;
  try {
    map = loadForwards({ storeDir: dir });
  } finally {
    err.restore();
    disposeStore(dir);
  }
  assert.deepEqual(map, {
    GH_TOKEN: "gho_ok",
    TAILSCALE_AUTHKEY: "tskey_ok",
    OBSIDIAN_API_KEY: "obs_ok",
  });
  assert.match(err.text(), /MYSERVICE_TOKEN/);
});

test("#343: an empty-valued provider name in forwards.env still refuses (declared-but-unsupplied outranks the drop)", () => {
  const dir = storeFixture("GH_TOKEN=gho_ok\nGREENPT_API_KEY=\n");
  try {
    assert.throws(() => loadForwards({ storeDir: dir }), (e) => {
      assert.ok(e instanceof ProxyConfigError);
      assert.match(e.message, /GREENPT_API_KEY/);
      return true;
    });
  } finally {
    disposeStore(dir);
  }
});

test("loadForwards: an excluded name is removed before the allowlist drop — the drop note never names it", () => {
  const dir = storeFixture("MYSERVICE_TOKEN=tok_off_list\n");
  const err = captureStderr();
  let map;
  try {
    map = loadForwards({ storeDir: dir, exclude: ["MYSERVICE_TOKEN"] });
  } finally {
    err.restore();
    disposeStore(dir);
  }
  assert.deepEqual(map, {});
  assert.doesNotMatch(err.text(), /MYSERVICE_TOKEN/, "an excluded name is deleted silently — the drop note is for names that survive the exclusion");
});
