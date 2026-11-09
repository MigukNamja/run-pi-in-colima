import { test } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { existsSync, readFileSync } from "node:fs";
import { loadForwards, planEnv } from "../src/forwards.mjs";
import { parseEnvText } from "../src/proxylifecycle.mjs";
import { ProxyConfigError } from "../src/proxylifecycle.mjs";
import { FORWARDABLE_NAMES } from "../src/forwards.mjs";

function storeFixture(content) {
  const dir = join(tmpdir(), "forwards-", `t${Date.now()}-${Math.random().toString(16).slice(2)}`);
  mkdirSync(dir, { recursive: true });
  if (content !== undefined) {
    writeFileSync(join(dir, "forwards.env"), content);
    chmodSync(join(dir, "forwards.env"), 0o600);
  }
  return dir;
}

test("loadForwards: no forwards.env means nothing is forwarded", () => {
  const dir = storeFixture();
  try {
    assert.deepEqual(loadForwards({ storeDir: dir }), {});
  } finally {
    rmSync(dir, { recursive: true, force: true });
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
    rmSync(dir, { recursive: true, force: true });
  }
});

test("loadForwards: quoted values are unquoted like every other env map", () => {
  const dir = storeFixture('GH_TOKEN="gho_quoted"\n');
  try {
    assert.deepEqual(loadForwards({ storeDir: dir }), { GH_TOKEN: "gho_quoted" });
  } finally {
    rmSync(dir, { recursive: true, force: true });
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
    rmSync(dir, { recursive: true, force: true });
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
    rmSync(dir, { recursive: true, force: true });
  }
});

test("loadForwards: the exclude list drops launcher-scoped names (afk never carries TAILSCALE)", () => {
  const dir = storeFixture("GH_TOKEN=gho_test_value\nTAILSCALE_AUTHKEY=tskey_test\n");
  try {
    assert.deepEqual(loadForwards({ storeDir: dir, exclude: ["TAILSCALE_AUTHKEY"] }), {
      GH_TOKEN: "gho_test_value",
    });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("#343: a provider name in forwards.env is dropped from the map and warned about by name — the value never ships to the runner env", () => {
  const dir = storeFixture("GH_TOKEN=gho_ok\nGREENPT_API_KEY=pk-leak-DO-NOT-ECHO\n");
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
  const dir = storeFixture("GH_TOKEN=gho_ok\nTAILSCALE_AUTHKEY=tskey_ok\nOBSIDIAN_API_KEY=obs_ok\nMYSERVICE_TOKEN=tok_unknown\n");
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
  const dir = storeFixture("GH_TOKEN=gho_ok\nGREENPT_API_KEY=\n");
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
  const dir = storeFixture("GH_TOKEN=gho_via_env\n");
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
  const dir = storeFixture(forwards);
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

test("loadForwards: an excluded name is removed before the allowlist drop — the drop note never names it", () => {
  const dir = storeFixture("MYSERVICE_TOKEN=tok_off_list\n");
  const chunks = [];
  const orig = process.stderr.write.bind(process.stderr);
  process.stderr.write = (s, ...a) => (chunks.push(String(s)), true);
  try {
    assert.deepEqual(loadForwards({ storeDir: dir, exclude: ["MYSERVICE_TOKEN"] }), {});
  } finally {
    process.stderr.write = orig;
    rmSync(dir, { recursive: true, force: true });
  }
  assert.doesNotMatch(chunks.join(""), /MYSERVICE_TOKEN/, "an excluded name is deleted silently — the drop note is for names that survive the exclusion");
});

test("planEnv: a declared-but-unsupplied name is deleted from ambient and never forwarded (the defect-B foot-gun)", () => {
  const plan = planEnv({ declared: ["GH_TOKEN", "OBSIDIAN_API_KEY"], forwards: { GH_TOKEN: "gho_supply" } });
  assert.deepEqual(plan.toDelete.sort(), ["GH_TOKEN", "OBSIDIAN_API_KEY"]);
  assert.deepEqual(plan.forwarded, { GH_TOKEN: "gho_supply" });
});

test("planEnv: full-declared delete — every declared name lands in toDelete even when supplied", () => {
  const plan = planEnv({ declared: ["GH_TOKEN", "TAILSCALE_AUTHKEY"], forwards: { GH_TOKEN: "gho_supply", TAILSCALE_AUTHKEY: "tskey_supply" } });
  assert.deepEqual(plan.toDelete.sort(), ["GH_TOKEN", "TAILSCALE_AUTHKEY"]);
  assert.deepEqual(plan.forwarded, { GH_TOKEN: "gho_supply", TAILSCALE_AUTHKEY: "tskey_supply" });
});

test("planEnv: AFK exclude interplay — an excluded forward is deleted from ambient and not injected", () => {
  const plan = planEnv({
    declared: ["GH_TOKEN", "TAILSCALE_AUTHKEY"],
    forwards: { GH_TOKEN: "gho_a", TAILSCALE_AUTHKEY: "tskey_a" },
    exclude: ["TAILSCALE_AUTHKEY"],
  });
  assert.ok(!("TAILSCALE_AUTHKEY" in plan.forwarded), "the excluded name must not be injected");
  assert.ok(plan.toDelete.includes("TAILSCALE_AUTHKEY"), "the excluded name must still be deleted from ambient");
  assert.deepEqual(plan.forwarded, { GH_TOKEN: "gho_a" });
  assert.deepEqual(plan.undeclared, [], "an excluded name is governed by the exclude decision, not the manifest");
});

test("planEnv: closed manifest — a supplied name absent from the declaration is reported, not forwarded", () => {
  const plan = planEnv({ declared: ["GH_TOKEN"], forwards: { GH_TOKEN: "gho_a", OBSIDIAN_API_KEY: "obs_a" } });
  assert.deepEqual(plan.forwarded, { GH_TOKEN: "gho_a" });
  assert.deepEqual(plan.undeclared, ["OBSIDIAN_API_KEY"]);
});

test("planEnv: empty declaration and missing forwards degrade to an empty plan", () => {
  assert.deepEqual(planEnv({}), { forwarded: {}, toDelete: [], undeclared: [] });
  assert.deepEqual(planEnv({ declared: [], forwards: {} }), { forwarded: {}, toDelete: [], undeclared: [] });
  assert.deepEqual(planEnv({ declared: ["GH_TOKEN"], forwards: {} }), { forwarded: {}, toDelete: ["GH_TOKEN"], undeclared: [] });
});

test("planEnv: process-critical names in the manifest are refused, not deleted", () => {
  assert.throws(() => planEnv({ declared: ["PATH"], forwards: {} }), /process-critical/);
  assert.throws(() => planEnv({ declared: ["DOCKER_HOST"], forwards: {} }), /process-critical/);
});

test("planEnv: unparsable manifest names are refused (shape check)", () => {
  assert.throws(() => planEnv({ declared: ["export GH_TOKEN"] }), /unparsable name/);
  assert.throws(() => planEnv({ declared: ["BAD NAME"] }), /unparsable name/);
});

test("planEnv: a declared name supplied empty is refused, never silently dropped", () => {
  assert.throws(() => planEnv({ declared: ["GH_TOKEN"], forwards: { GH_TOKEN: "" } }), /empty value/);
});

test("planEnv: the manifest gate runs before the supply gate — a process-critical name outranks an empty supplied value", () => {
  assert.throws(() => planEnv({ declared: ["PATH", "GH_TOKEN"], forwards: { PATH: "", GH_TOKEN: "" } }), /process-critical/);
});

test("planEnv: does not mutate its inputs and returns fresh objects", () => {
  const forwards = { GH_TOKEN: "gho_a", OBSIDIAN_API_KEY: "obs_a" };
  const frozen = { ...forwards };
  const plan = planEnv({ declared: ["GH_TOKEN"], forwards, exclude: [] });
  assert.deepEqual(forwards, frozen);
  assert.notEqual(plan.forwarded, forwards);
  plan.forwarded.GH_TOKEN = "mutated";
  assert.equal(forwards.GH_TOKEN, "gho_a");
});

test("planEnv: is pure — no I/O, no process.env access", () => {
  const before = { ...process.env };
  planEnv({ declared: ["GH_TOKEN"], forwards: { GH_TOKEN: "gho_x" } });
  assert.deepEqual({ ...process.env }, before);
});

test("planEnv: the real host manifest parses into a full delete list without echoing values", () => {
  const envPath = join(import.meta.dirname, "..", "..", ".sandcastle", ".env");
  if (!existsSync(envPath)) return;
  const manifest = parseEnvText(readFileSync(envPath, "utf8"));
  const plan = planEnv({ declared: Object.keys(manifest), forwards: {} });
  assert.deepEqual(plan.toDelete.sort(), Object.keys(manifest).sort());
  assert.deepEqual(plan.forwarded, {});
});

test("planEnv: static contract — both runners wire planEnv after the proxy lifecycle, keeping the literal deletes as floor", () => {
  for (const [file, plan, envLine] of [
    [".sandcastle/tui.mts", "proxyPlan", "env: { ...passthroughEnv, ...proxyPlan.forwarded },"],
    ["tui-run/src/tui.mts.tpl", "proxyPlan", "env: { ...passthroughEnv, ...proxyPlan.forwarded },"],
    [".sandcastle/main.mts", "AFK_PLAN", "env: AFK_PLAN.forwarded,"],
  ]) {
    const text = readFileSync(join(import.meta.dirname, "..", "..", file), "utf8");
    if (file.endsWith(".tpl")) {
      assert.ok(text.includes("GUARD_DELETES"), `${file} lost the GUARD_DELETES placeholder that renders the literal floor deletes`);
    } else {
      assert.ok(/delete process\.env\.GREENPT_API_KEY/.test(text), `${file} lost the literal floor deletes`);
    }
    const dieAt = text.indexOf("no forwards in the credential-proxy store");
    const forwardsAt = text.indexOf("await loadForwards");
    const planAt = text.indexOf("= planEnv(");
    const lifecycleAt = text.indexOf("await startProxyLifecycle()");
    const deleteAt = text.indexOf(`for (const name of ${plan}.toDelete) delete process.env[name];`);
    const envAt = text.indexOf(envLine);
    assert.ok(dieAt > -1 && dieAt < lifecycleAt, `${file}: the missing-manifest die must fail fast before the proxy lifecycle starts (process.exit would leak a running proxy)`);
    assert.ok(dieAt > forwardsAt && planAt > forwardsAt, `${file}: the plan must be derived from the manifest and the forwards`);
    assert.ok(lifecycleAt > planAt, `${file}: the lifecycle must start after the plan (the advisor's fail-fast ordering)`);
    assert.ok(deleteAt > lifecycleAt, `${file}: the ambient delete must follow the plan and bracket only the sandbox window`);
    assert.ok(envAt > deleteAt, `${file}: the sandbox env must consume ${plan}.forwarded`);
    assert.ok(
      !text.includes("...FORWARDS }") && !text.includes("env: AFK_FORWARDS,"),
      `${file}: the env assembly still injects raw forwards — a planEnv revert would pass every presence guard`,
    );
    assert.ok(text.includes(`${plan}.toDelete) {`), `${file}: the finally must restore the ambient snapshot`);
  }
});
