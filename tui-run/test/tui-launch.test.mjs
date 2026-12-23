import { test, beforeEach, after } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { register } from "node:module";
import { pathToFileURL } from "node:url";

const SRC = resolve(import.meta.dirname, "..", "src", "tui-launch.mts");
const skip = process.features.typescript === "strip" ? false : "node has no native type stripping";
const box = mkdtempSync(join(tmpdir(), "tui-launch-"));
after(() => rmSync(box, { recursive: true, force: true }));

function put(rel, text) {
  const file = join(box, rel);
  mkdirSync(join(file, ".."), { recursive: true });
  writeFileSync(file, text);
}

function stubs() {
  put("node_modules/@ai-hero/sandcastle/package.json", JSON.stringify({ name: "@ai-hero/sandcastle", type: "module", exports: { ".": "./index.mjs", "./sandboxes/docker": "./docker.mjs" } }));
  put("node_modules/@ai-hero/sandcastle/index.mjs", `export async function interactive(opts) {
  const t = globalThis.__t;
  t.calls.push("interactive");
  t.opts = opts;
  t.envDuring = { ...process.env };
  if (t.interactiveThrows) throw new Error("boom");
}`);
  put("node_modules/@ai-hero/sandcastle/docker.mjs", `export function docker(o) { globalThis.__t.dockerOpts = o; return { docker: o }; }`);
  put("proxylifecycle/proxylifecycle.mjs", `export const DEFAULT_STORE_DIR = "/nonexistent-store";
export async function startProxyLifecycle(o) {
  const t = globalThis.__t;
  t.calls.push("startProxyLifecycle");
  t.lifecycleOpts = o;
  return { ...t.lifecycle, network: "net-x", teardown: async () => { t.calls.push("teardown"); t.envAtTeardown = { ...process.env }; if (t.teardownThrows) throw new Error("teardown failed"); } };
}`);
  put("forwards.mjs", `export async function loadForwards() { globalThis.__t.calls.push("loadForwards"); return globalThis.__t.forwards; }
export function planEnv(a) { globalThis.__t.calls.push("planEnv"); return globalThis.__t.plan; }`);
  put("vmguard.mjs", `export function startVmGuard(o) {
  const t = globalThis.__t;
  t.calls.push("startVmGuard");
  t.vmOpts = o;
  if (t.startThrows) throw new Error("vmguard start failed");
  return { stop() { t.calls.push("vmGuard.stop"); if (t.stopThrows) throw new Error("vmguard stop failed"); } };
}`);
  const map = {
    "@ai-hero/sandcastle": "node_modules/@ai-hero/sandcastle/index.mjs",
    "@ai-hero/sandcastle/sandboxes/docker": "node_modules/@ai-hero/sandcastle/docker.mjs",
    "./proxylifecycle/proxylifecycle.mjs": "proxylifecycle/proxylifecycle.mjs",
    "./forwards.mjs": "forwards.mjs",
    "./vmguard.mjs": "vmguard.mjs",
  };
  const urls = Object.fromEntries(Object.entries(map).map(([k, v]) => [k, pathToFileURL(join(box, v)).href]));
  const hook = `const urls = ${JSON.stringify(urls)};
export async function resolve(spec, ctx, next) {
  if (urls[spec] && ctx.parentURL?.endsWith("/tui-launch.mts")) return { url: urls[spec], shortCircuit: true };
  return next(spec, ctx);
}`;
  register("data:text/javascript," + encodeURIComponent(hook), import.meta.url);
}

let mod;
const AMBIENT = ["GH_TOKEN", "OBSIDIAN_API_KEY", "DEL_ME", "KEEP_ME", "RPI_PROXY_STORE_DIR"];
let saved;

beforeEach(() => {
  saved = Object.fromEntries(AMBIENT.map((k) => [k, process.env[k]]));
  globalThis.__t = {
    calls: [],
    forwards: { GH_TOKEN: "fwd-gh", OBSIDIAN_API_KEY: "fwd-ob", OTHER: "o" },
    plan: { forwarded: { GH_TOKEN: "fwd-gh", OBSIDIAN_API_KEY: "fwd-ob", OTHER: "o" }, toDelete: [] },
    lifecycle: {},
  };
});

function restoreAmbient() {
  for (const [k, v] of Object.entries(saved)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
}

async function run(extra = {}) {
  if (!mod) {
    stubs();
    mod = await import("../src/tui-launch.mts");
  }
  const args = { agent: "ag", imageName: "img", mounts: ["m1"], passthroughEnv: { P: "1" }, hooks: "hk", initialPrompt: "go", ...extra };
  const { onDone, ...rest } = args;
  try {
    return await mod.runSession(rest);
  } finally {
    onDone?.();
    restoreAmbient();
  }
}

function quiet(fn) {
  const err = console.error;
  const lines = [];
  console.error = (l) => lines.push(l);
  return fn(lines).finally(() => { console.error = err; });
}

test("no forwards: names forwards.env, refuses the session, starts nothing", { skip }, async () => {
  globalThis.__t.forwards = {};
  await quiet(async (lines) => {
    await assert.rejects(run(), (e) => e instanceof mod.SessionRefusal && /forwards\.env/.test(e.message));
    assert.match(lines.join("\n"), /^ERROR: no forwards in the credential-proxy store/);
  });
  assert.deepEqual(globalThis.__t.calls, ["loadForwards"]);
});

test("GH_TOKEN is dropped iff the proxy returns githubRw", { skip }, async () => {
  globalThis.__t.lifecycle = { githubRw: { env: { GH_PROXY: "p" }, mounts: ["gm"] } };
  await quiet(() => run());
  const t = globalThis.__t;
  assert.equal("GH_TOKEN" in t.opts.env, false);
  assert.equal(t.opts.env.GH_PROXY, "p");
  assert.equal(t.opts.env.OTHER, "o");
  assert.deepEqual(t.dockerOpts.mounts, ["m1", "gm"]);
  assert.equal(t.dockerOpts.network, "net-x");
});

test("without githubRw the warning prints and GH_TOKEN stays", { skip }, async () => {
  await quiet(async (lines) => {
    await run();
    assert.match(lines.join("\n"), /WARNING: no read-write GitHub token/);
  });
  assert.equal(globalThis.__t.opts.env.GH_TOKEN, "fwd-gh");
  assert.deepEqual(globalThis.__t.dockerOpts.mounts, ["m1"]);
});

test("OBSIDIAN_API_KEY is dropped iff a sidecar exists; sidecar and egress env merge", { skip }, async () => {
  globalThis.__t.lifecycle = { obsidian: { env: { OB_URL: "u" } }, egressLog: { env: { EG: "e" } } };
  await quiet(() => run());
  const env = globalThis.__t.opts.env;
  assert.equal("OBSIDIAN_API_KEY" in env, false);
  assert.deepEqual([env.OB_URL, env.EG, env.P], ["u", "e", "1"]);
  globalThis.__t.lifecycle = {};
  globalThis.__t.opts = undefined;
  await quiet(() => run());
  assert.equal(globalThis.__t.opts.env.OBSIDIAN_API_KEY, "fwd-ob");
});

test("toDelete names leave process.env during interactive and return after", { skip }, async () => {
  process.env.DEL_ME = "ambient";
  process.env.KEEP_ME = "stay";
  globalThis.__t.plan.toDelete = ["DEL_ME", "ABSENT_ONE"];
  await quiet(() => run({ onDone: () => { globalThis.__t.envAfter = { ...process.env }; } }));
  const t = globalThis.__t;
  assert.equal("DEL_ME" in t.envDuring, false);
  assert.equal(t.envDuring.KEEP_ME, "stay");
  assert.equal(t.envAtTeardown.DEL_ME, undefined);
  assert.equal(t.envAfter.DEL_ME, "ambient");
});

test("interactive throwing still stops the guard, tears down, restores env, in order", { skip }, async () => {
  process.env.DEL_ME = "ambient";
  globalThis.__t.plan.toDelete = ["DEL_ME"];
  globalThis.__t.interactiveThrows = true;
  await quiet(async () => {
    await assert.rejects(run({ onDone: () => { globalThis.__t.envAfter = { ...process.env }; } }), /boom/);
  });
  assert.deepEqual(globalThis.__t.calls.slice(-3), ["interactive", "vmGuard.stop", "teardown"]);
  assert.equal(globalThis.__t.envAfter.DEL_ME, "ambient");
});

test("#2268: a vmGuard start failure still tears the proxy down and restores env", { skip }, async () => {
  process.env.DEL_ME = "ambient";
  globalThis.__t.plan.toDelete = ["DEL_ME"];
  globalThis.__t.startThrows = true;
  await quiet(async () => {
    await assert.rejects(run({ onDone: () => { globalThis.__t.envAfter = { ...process.env }; } }), /vmguard start failed/);
  });
  const t = globalThis.__t;
  assert.deepEqual(t.calls.slice(-2), ["startVmGuard", "teardown"]);
  assert.ok(!t.calls.includes("interactive"), "a failed guard start must not boot the session");
  assert.equal(t.envAfter.DEL_ME, "ambient");
});

test("#2268: a vmGuard stop failure still tears down, restores env, and surfaces the stop error", { skip }, async () => {
  process.env.DEL_ME = "ambient";
  globalThis.__t.plan.toDelete = ["DEL_ME"];
  globalThis.__t.stopThrows = true;
  await quiet(async () => {
    await assert.rejects(run({ onDone: () => { globalThis.__t.envAfter = { ...process.env }; } }), /vmguard stop failed/);
  });
  const t = globalThis.__t;
  assert.deepEqual(t.calls.slice(-3), ["interactive", "vmGuard.stop", "teardown"]);
  assert.equal(t.envAtTeardown.DEL_ME, undefined);
  assert.equal(t.envAfter.DEL_ME, "ambient");
});

test("#2268: a teardown rejection surfaces when the session completed, after env restore", { skip }, async () => {
  process.env.DEL_ME = "ambient";
  globalThis.__t.plan.toDelete = ["DEL_ME"];
  globalThis.__t.teardownThrows = true;
  await quiet(async () => {
    await assert.rejects(run({ onDone: () => { globalThis.__t.envAfter = { ...process.env }; } }), /teardown failed/);
  });
  assert.equal(globalThis.__t.envAfter.DEL_ME, "ambient");
  assert.deepEqual(globalThis.__t.calls.slice(-2), ["vmGuard.stop", "teardown"]);
});

test("#2268: a teardown rejection never replaces the original session error", { skip }, async () => {
  globalThis.__t.interactiveThrows = true;
  globalThis.__t.teardownThrows = true;
  await quiet(async (lines) => {
    await assert.rejects(run(), /boom/);
    assert.match(lines.join("\n"), /cleanup failed/);
  });
  assert.deepEqual(globalThis.__t.calls.slice(-3), ["interactive", "vmGuard.stop", "teardown"]);
});

test("empty initialPrompt passes no prompt key", { skip }, async () => {
  await quiet(() => run({ initialPrompt: "" }));
  assert.equal("prompt" in globalThis.__t.opts, false);
  await quiet(() => run({ initialPrompt: "hi" }));
  assert.equal(globalThis.__t.opts.prompt, "hi");
});
