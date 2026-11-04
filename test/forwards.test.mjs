import { test } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadForwards } from "../.sandcastle/forwards.mjs";
import { ProxyConfigError } from "../.sandcastle/proxylifecycle.mjs";

function storeFixture(files) {
  const dir = join(tmpdir(), "forwards-", `t${Date.now()}-${Math.random().toString(16).slice(2)}`);
  mkdirSync(dir, { recursive: true });
  for (const [name, content] of Object.entries(files)) {
    writeFileSync(join(dir, name), content);
    chmodSync(join(dir, name), 0o600);
  }
  return dir;
}

test("loadForwards: no forwards.env means nothing is forwarded", () => {
  const dir = storeFixture({});
  try {
    assert.deepEqual(loadForwards({ storeDir: dir }), {});
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("loadForwards: a 0600 forwards.env yields its name/value map", () => {
  const dir = storeFixture({ "forwards.env": "GH_TOKEN=gho_test_value\nTAILSCALE_AUTHKEY=tskey_test\n" });
  try {
    assert.deepEqual(loadForwards({ storeDir: dir }), {
      GH_TOKEN: "gho_test_value",
      TAILSCALE_AUTHKEY: "tskey_test",
    });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("loadForwards: quoted values are unquoted like every other env map", () => {
  const dir = storeFixture({ "forwards.env": 'GH_TOKEN="gho_quoted"\n' });
  try {
    assert.deepEqual(loadForwards({ storeDir: dir }), { GH_TOKEN: "gho_quoted" });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("loadForwards: a loose forwards.env refuses (fail-closed, loadKeys posture)", () => {
  const dir = storeFixture({ "forwards.env": "GH_TOKEN=gho_test_value\n" });
  chmodSync(join(dir, "forwards.env"), 0o644);
  try {
    assert.throws(() => loadForwards({ storeDir: dir }), (e) => {
      assert.ok(e instanceof ProxyConfigError);
      assert.match(e.message, /not 0600/);
      return true;
    });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("loadForwards: an empty value is a declared-but-unsupplied name — refuses naming both", () => {
  const dir = storeFixture({ "forwards.env": "GH_TOKEN=gho_ok\nTAILSCALE_AUTHKEY=\n" });
  try {
    assert.throws(() => loadForwards({ storeDir: dir }), (e) => {
      assert.ok(e instanceof ProxyConfigError);
      assert.match(e.message, /TAILSCALE_AUTHKEY/);
      assert.match(e.message, /forwards\.env/);
      return true;
    });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("loadForwards: the exclude list drops launcher-scoped names (afk never carries TAILSCALE)", () => {
  const dir = storeFixture({ "forwards.env": "GH_TOKEN=gho_test_value\nTAILSCALE_AUTHKEY=tskey_test\n" });
  try {
    assert.deepEqual(loadForwards({ storeDir: dir, exclude: ["TAILSCALE_AUTHKEY"] }), {
      GH_TOKEN: "gho_test_value",
    });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("loadForwards: RPI_PROXY_STORE_DIR steers the store when storeDir is not passed", () => {
  const dir = storeFixture({ "forwards.env": "GH_TOKEN=gho_via_env\n" });
  const prev = process.env.RPI_PROXY_STORE_DIR;
  process.env.RPI_PROXY_STORE_DIR = dir;
  try {
    assert.deepEqual(loadForwards(), { GH_TOKEN: "gho_via_env" });
  } finally {
    if (prev === undefined) delete process.env.RPI_PROXY_STORE_DIR;
    else process.env.RPI_PROXY_STORE_DIR = prev;
    rmSync(dir, { recursive: true, force: true });
  }
});
