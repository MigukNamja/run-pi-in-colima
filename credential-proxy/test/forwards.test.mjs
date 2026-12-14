import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { loadForwards, planEnv } from "../src/forwards.mjs";
import { parseEnvText } from "../src/proxylifecycle/proxylifecycle.mjs";
import { FORWARDABLE_NAMES, RETIRED_NAMES } from "../src/forwards.mjs";
import { disposeStore, storeFixture } from "./forwards-fixture.mjs";
import { captureStderr } from "./stderrcapture-fixture.mjs";

test("the .sandcastle twin stays byte-identical to the source module", () => {
  const twin = readFileSync(new URL("../../.sandcastle/forwards.mjs", import.meta.url));
  const src = readFileSync(new URL("../src/forwards.mjs", import.meta.url));
  assert.ok(twin.equals(src), "the provisioned copy is the source — regenerate it when src/forwards.mjs changes");
});

test("the public surface stays pinned: loadForwards, planEnv and the FORWARDABLE_NAMES vocabulary", () => {
  assert.equal(typeof loadForwards, "function");
  assert.equal(typeof planEnv, "function");
  assert.ok(Array.isArray(FORWARDABLE_NAMES) && FORWARDABLE_NAMES.length > 0, "the export must exist for bin/lib/envcheck.sh to extract");
});

test("#1332: the module exports FORWARDABLE_NAMES — the supply gate's vocabulary and loadForwards' allowlist are one literal, without the retired name", () => {
  assert.deepEqual(FORWARDABLE_NAMES, ["GH_TOKEN", "OBSIDIAN_API_KEY"]);
  assert.deepEqual(RETIRED_NAMES, ["TAILSCALE_AUTHKEY"]);
  for (const n of FORWARDABLE_NAMES) {
    assert.match(n, /^[A-Za-z_][A-Za-z0-9_]*$/, "every vocabulary entry is a plain NAME the bash gate can pattern-match");
  }
});

test("#347: the vocabulary is loadForwards' effective allowlist — every exported name is injected, a name just off it is dropped", () => {
  const forwards = [...FORWARDABLE_NAMES.map((n) => `${n}=v-${n}`), "ZZZ_OFF_VOCAB=v-off"].join("\n") + "\n";
  const dir = storeFixture(forwards);
  const err = captureStderr();
  let map;
  try {
    map = loadForwards({ storeDir: dir });
  } finally {
    err.restore();
    disposeStore(dir);
  }
  for (const n of FORWARDABLE_NAMES) {
    assert.equal(map[n], `v-${n}`, `the vocabulary entry ${n} must be injected — the preflight treats it as supplied`);
  }
  assert.ok(!("ZZZ_OFF_VOCAB" in map), "a name one step off the vocabulary is dropped runner-side — the gate must not call it supplied");
  assert.match(err.text(), /ZZZ_OFF_VOCAB/, "the off-vocabulary drop names itself on stderr — the silent-residual is observable, not invisible");
});

test("loadForwards: RPI_PROXY_STORE_DIR steers the store when storeDir is not passed", () => {
  const dir = storeFixture("GH_TOKEN=gho_via_env\n");
  let prev;
  try {
    prev = process.env.RPI_PROXY_STORE_DIR;
    process.env.RPI_PROXY_STORE_DIR = dir;
    assert.deepEqual(loadForwards(), { GH_TOKEN: "gho_via_env" });
  } finally {
    if (prev === undefined) delete process.env.RPI_PROXY_STORE_DIR;
    else process.env.RPI_PROXY_STORE_DIR = prev;
    disposeStore(dir);
  }
});

test("planEnv: the real host manifest parses into a full delete list without echoing values", () => {
  const envPath = join(import.meta.dirname, "..", "..", ".sandcastle", ".env");
  if (!existsSync(envPath)) return;
  const manifest = parseEnvText(readFileSync(envPath, "utf8"));
  const plan = planEnv({ declared: Object.keys(manifest), forwards: {} });
  assert.deepEqual(plan.toDelete.sort(), Object.keys(manifest).sort());
  assert.deepEqual(plan.forwarded, {});
});
