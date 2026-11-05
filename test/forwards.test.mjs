import { test } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadForwards } from "../.sandcastle/forwards.mjs";
import { ProxyConfigError } from "../.sandcastle/proxylifecycle.mjs";
import { FORWARDABLE_NAMES } from "../.sandcastle/forwards.mjs";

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

test("#343: a provider name in forwards.env is dropped from the map and warned about by name — the value never ships to the runner env", () => {
  const dir = storeFixture({ "forwards.env": "GH_TOKEN=gho_ok\nGREENPT_API_KEY=pk-leak-DO-NOT-ECHO\n" });
  const chunks = [];
  const orig = process.stderr.write.bind(process.stderr);
  process.stderr.write = (s, ...a) => (chunks.push(String(s)), true);
  try {
    assert.deepEqual(loadForwards({ storeDir: dir }), { GH_TOKEN: "gho_ok" });
  } finally {
    process.stderr.write = orig;
    rmSync(dir, { recursive: true, force: true });
  }
  const warned = chunks.join("");
  assert.match(warned, /GREENPT_API_KEY/, "the warning must name the dropped forward");
  assert.doesNotMatch(warned, /pk-leak-DO-NOT-ECHO/, "the warning must never echo the value");
  assert.match(warned, /provider-keys\.env/, "the warning must point at the only legitimate supply path for provider keys");
});

test("#343: default-deny — an unlisted non-provider name is dropped too; the three stage-1 forwardable names survive", () => {
  const dir = storeFixture({
    "forwards.env": "GH_TOKEN=gho_ok\nTAILSCALE_AUTHKEY=tskey_ok\nOBSIDIAN_API_KEY=obs_ok\nMYSERVICE_TOKEN=tok_unknown\n",
  });
  const chunks = [];
  const orig = process.stderr.write.bind(process.stderr);
  process.stderr.write = (s, ...a) => (chunks.push(String(s)), true);
  try {
    assert.deepEqual(loadForwards({ storeDir: dir }), {
      GH_TOKEN: "gho_ok",
      TAILSCALE_AUTHKEY: "tskey_ok",
      OBSIDIAN_API_KEY: "obs_ok",
    });
  } finally {
    process.stderr.write = orig;
    rmSync(dir, { recursive: true, force: true });
  }
  assert.match(chunks.join(""), /MYSERVICE_TOKEN/);
});

test("#343: an empty-valued provider name in forwards.env still refuses (declared-but-unsupplied outranks the drop)", () => {
  const dir = storeFixture({ "forwards.env": "GH_TOKEN=gho_ok\nGREENPT_API_KEY=\n" });
  try {
    assert.throws(() => loadForwards({ storeDir: dir }), (e) => {
      assert.ok(e instanceof ProxyConfigError);
      assert.match(e.message, /GREENPT_API_KEY/);
      return true;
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

test("#347: the module exports FORWARDABLE_NAMES — the supply gate's vocabulary and loadForwards' allowlist are one literal", () => {
  assert.ok(Array.isArray(FORWARDABLE_NAMES) && FORWARDABLE_NAMES.length > 0, "the export must exist for bin/lib/envcheck.sh to extract");
  assert.deepEqual(FORWARDABLE_NAMES, ["GH_TOKEN", "TAILSCALE_AUTHKEY", "OBSIDIAN_API_KEY"]);
  for (const n of FORWARDABLE_NAMES) {
    assert.match(n, /^[A-Za-z_][A-Za-z0-9_]*$/, "every vocabulary entry is a plain NAME the bash gate can pattern-match");
  }
});

test("#347: the vocabulary is loadForwards' effective allowlist — every exported name is injected, a name just off it is dropped", () => {
  const forwards = [...FORWARDABLE_NAMES.map((n) => `${n}=v-${n}`), "ZZZ_OFF_VOCAB=v-off"].join("\n") + "\n";
  const dir = storeFixture({ "forwards.env": forwards });
  const chunks = [];
  const orig = process.stderr.write.bind(process.stderr);
  process.stderr.write = (s, ...a) => (chunks.push(String(s)), true);
  try {
    const map = loadForwards({ storeDir: dir });
    for (const n of FORWARDABLE_NAMES) {
      assert.equal(map[n], `v-${n}`, `the vocabulary entry ${n} must be injected — the preflight treats it as supplied`);
    }
    assert.ok(!("ZZZ_OFF_VOCAB" in map), "a name one step off the vocabulary is dropped runner-side — the gate must not call it supplied");
  } finally {
    process.stderr.write = orig;
    rmSync(dir, { recursive: true, force: true });
  }
  assert.match(chunks.join(""), /ZZZ_OFF_VOCAB/, "the off-vocabulary drop names itself on stderr — the silent-residual is observable, not invisible");
});
