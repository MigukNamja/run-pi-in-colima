import { after, test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { IMAGE, KEYS, ROOT, makeAfksliceRepo, runAfkslicePhase, readBucket } from "../../../harness/lib/afkslicefixture.mjs";
import { EXPECTED_MAIN } from "../../../harness/lib/afkslicemain.mjs";
import { QUEUE_GATES } from "../../../afk-run/src/afkq/afkq-constants.mjs";

test("#198: main.mts is the deterministic stock+pass+wiring shape — the #260/#189 wiring survives regeneration", () => {
  const repo = makeAfksliceRepo();
  try {
    const { r } = runAfkslicePhase(repo);
    assert.equal(r.status, 0, `phase must succeed offline: ${r.stderr}`);
    const main = readFileSync(join(repo, ".sandcastle", "main.mts"), "utf8");
    assert.equal(main, EXPECTED_MAIN, "main.mts drifted from stock init + parameterization pass + #260/#189 wiring");
    const guardAt = main.indexOf("await startupGuard(");
    const loopAt = main.indexOf("queueResult = await runQueue({");
    const finallyAt = main.indexOf("} finally {");
    const teardownAt = main.indexOf("await PROXY.teardown();");
    const tokenAt = main.indexOf('const AFK_GH_TOKEN = process.env.GH_TOKEN ?? "";');
    const delAt = main.indexOf("delete process.env.GH_TOKEN;");
    const tsAt = main.indexOf("delete process.env.TAILSCALE_AUTHKEY;");
    const exitAt = main.indexOf("process.exit(queueResult.exitCode);");
    assert.ok(guardAt > -1 && guardAt < loopAt, "the #189 guard must be wired BEFORE the queue loop");
    assert.ok(tokenAt > -1 && delAt > tokenAt, "GH_TOKEN must be captured BEFORE the GH_TOKEN delete (#260) — the host-side gh subprocess rides the captured token");
    assert.ok(delAt > -1 && delAt < loopAt, "the GH_TOKEN delete must precede the queue loop — the dist resolveEnv fallback reads the runner process env for declared-empty names; the delete is what keeps the ambient host value out of the container (#337)");
    assert.ok(tsAt > delAt && tsAt < loopAt, "the TAILSCALE_AUTHKEY delete must follow the GH_TOKEN delete and precede the queue loop — #219 keeps Tailscale TUI-only, and the loadForwards exclusion alone cannot stop the fallback re-importing the ambient value");
    assert.ok(loopAt > -1 && finallyAt > loopAt && teardownAt > finallyAt && exitAt > teardownAt, "the queue loop, its teardown-in-finally and its exit must exist in order (#328: a crashed run still tears the sidecar down)");
    assert.ok(!/runResult|erroredTurn|endOfRunSync\(/.test(main),
      "per-session boundary logic lives in afkqueue.mjs — main.mts stays a thin launcher of runQueue");
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
});

test("#2113: the rendered launcher's gates record declares exactly the vocabulary runQueue reads", () => {
  const repo = makeAfksliceRepo();
  try {
    const { r } = runAfkslicePhase(repo);
    assert.equal(r.status, 0, `phase must succeed offline: ${r.stderr}`);
    const main = readFileSync(join(repo, ".sandcastle", "main.mts"), "utf8");
    const line = main.split("\n").find((l) => l.trimStart().startsWith("gates: {"));
    assert.ok(line, "the rendered launcher must hand runQueue its gates as one record — a caller naming no gates key still runs, with every gate falling back to its own env default, which is the silence #2113 removes");
    const keys = line.slice(line.indexOf("{") + 1, line.lastIndexOf("}")).split(",").map((pair) => pair.split(":")[0].trim()).filter((k) => k !== "");
    assert.deepEqual(keys.sort(), [...QUEUE_GATES].sort(), `the rendered gates record declares ${JSON.stringify(keys)}, while runQueue reads ${JSON.stringify([...QUEUE_GATES])} — a gate in the vocabulary the generated caller does not declare is a gate this night never runs`);
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
});

test("#358: the outbox mount's owner creates the hostPath before the sandbox is constructed — fresh-tree render, order-pin, guard pins", () => {
  const repo = makeAfksliceRepo();
  try {
    const { r } = runAfkslicePhase(repo);
    assert.equal(r.status, 0, `fresh-tree phase must succeed offline: ${r.stderr}`);
    const main = readFileSync(join(repo, ".sandcastle", "main.mts"), "utf8");
    const mkdirAt = main.indexOf('mkdirSync(resolve(import.meta.dirname, "..", ".sandcastle", "outbox"), { recursive: true });');
    const dockerAt = main.indexOf("sandbox: humanOnlySandbox({ docker,");
    assert.ok(mkdirAt > -1, "the rendered runner must create .sandcastle/outbox (the path runQueue derives) — nothing else creates it before the mount");
    assert.ok(dockerAt > -1, "the rendered runner must still construct the docker sandbox carrying the outbox mount");
    assert.ok(mkdirAt < dockerAt,
      "the mkdirSync must precede the docker( mount construction — resolveUserMounts fails closed on a missing hostPath, killing the run before the queue's first iteration (the #358 defect's shape)");
    assert.ok(main.indexOf("queueResult = await runQueue({") > mkdirAt,
      "the mkdirSync must precede the runQueue call too — docker() evaluates while building runQueue's argument");
    assert.match(main, /import \{ existsSync, mkdirSync \} from "node:fs";/,
      "mkdirSync rides the existing node:fs import — no new dependency (#357: readFileSync left with the .env manifest read)");
    const { r: pinned, buckets } = runAfkslicePhase(repo);
    assert.equal(pinned.status, 0, pinned.stderr);
    const pins = readBucket(readFileSync(buckets, "utf8"), "main_pins").split("\x1f");
    assert.ok(pins.includes('mkdirSync(resolve(import.meta.dirname, "..", ".sandcastle", "outbox"), { recursive: true });'),
      "the derived pins must carry the creation line — a provisioned runner that loses the mkdir fails provisioning loudly, same mechanism as the mount pin");
    assert.ok(pins.includes('import { existsSync, mkdirSync } from "node:fs";'),
      "the derived pins must carry the mkdirSync import — the creation line cannot survive without it");
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
});

test("#127: the no-inheritance guard patterns ride the verdict bucket — PK_REQUIRED_LIST + GH_TOKEN", () => {
  const repo = makeAfksliceRepo();
  try {
    const { r, buckets } = runAfkslicePhase(repo);
    assert.equal(r.status, 0, `phase must succeed offline: ${r.stderr}`);
    const pats = readBucket(readFileSync(buckets, "utf8"), "guard_pats");
    for (const k of [...KEYS.split(" "), "GH_TOKEN", "TAILSCALE_AUTHKEY"]) {
      assert.ok(pats.includes(`delete process.env.${k}`), `AFK_GUARD_PATS must carry the ${k} delete pattern (got: ${pats})`);
    }
    const main = readFileSync(join(repo, ".sandcastle", "main.mts"), "utf8");
    assert.ok(main.includes('import { loadForwards, planEnv } from "./forwards.mjs";'), "the forwards import must be in main.mts (#337, #327)");
    assert.ok(main.includes("env: AFK_PLAN.forwarded,"), "the forwards env line must be in main.mts (#337, #327)");
    assert.ok(main.includes("ghToken: AFK_GH_TOKEN,"), "the #260 token-capture anchor must be in main.mts");
    assert.ok(main.includes(`imageName: "${IMAGE}"`), "the imageName anchor must be in main.mts");
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
});

const SHIPPED = ["afklock.mjs", "afksync.mjs", "afkqueue.mjs", "proxylifecycle/proxylifecycle.mjs", "vmguard.mjs"];

test("#127: the phase wires the secret gate over every AFK payload it ships", () => {
  const repo = makeAfksliceRepo();
  try {
    const { r, buckets } = runAfkslicePhase(repo);
    assert.equal(r.status, 0, `phase must succeed offline: ${r.stderr}`);
    const gate = readBucket(readFileSync(buckets, "utf8"), "secret_gate");
    assert.match(gate, /\.sandcastle\/Dockerfile\.afk/, "the secret gate must cover Dockerfile.afk");
    assert.match(gate, /\.sandcastle\/main\.mts/, "the secret gate must cover main.mts");
    assert.match(gate, /\.sandcastle\/prompt\.md/, "the secret gate must cover prompt.md");
    assert.ok(!gate.includes("bin/afk.sh"), "the AFK gate must no longer cover bin/afk.sh (launchers phase gates it)");
    for (const mod of SHIPPED) {
      assert.match(gate, new RegExp(`\\.sandcastle\\/${mod.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`), `the secret gate must cover the shipped ${mod}`);
    }
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
});

test("#127: the phase ships every AFK module, once-merged dockerignore, ensured scripts and the shipped lib", () => {
  const repo = makeAfksliceRepo();
  try {
    const { r, buckets } = runAfkslicePhase(repo);
    assert.equal(r.status, 0, `phase must succeed offline: ${r.stderr}`);
    assert.equal(readBucket(readFileSync(buckets, "utf8"), "ensure_di"), "1", "the root .dockerignore merge must run exactly once");
    for (const mod of SHIPPED) {
      assert.ok(existsSync(join(repo, ".sandcastle", mod)), `the phase must ship .sandcastle/${mod}`);
    }
    const pkg = JSON.parse(readFileSync(join(repo, "package.json"), "utf8"));
    assert.equal(pkg.scripts.afk, "bin/afk.sh", "npm script afk must be ensured");
    assert.equal(pkg.scripts.sandcastle, "npx tsx .sandcastle/main.mts", "npm script sandcastle must be ensured");
    assert.ok(existsSync(join(repo, ".sandcastle", "prompt.md")), "prompt.md copies only-if-absent from the stock output");
    assert.ok(existsSync(join(repo, "bin", "lib", "envcheck.sh")), "the shipped lib rides with the phase");
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
});

test("#127: every shipped AFK module lands as the installer clone's bytes", () => {
  const repo = makeAfksliceRepo();
  try {
    const { r } = runAfkslicePhase(repo);
    assert.equal(r.status, 0, `phase must succeed offline: ${r.stderr}`);
    for (const mod of SHIPPED) {
      assert.ok(
        readFileSync(join(repo, ".sandcastle", mod)).equals(readFileSync(resolve(ROOT, ".sandcastle", mod))),
        `.sandcastle/${mod} must land as the installer clone's bytes`,
      );
    }
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
});

const LIFECYCLE_SKIP = process.features.typescript === "strip" ? false : "node has no native type stripping";

const GENERATED_MAIN = (() => {
  const repo = makeAfksliceRepo();
  try {
    const { r } = runAfkslicePhase(repo);
    assert.equal(r.status, 0, r.stderr);
    return readFileSync(join(repo, ".sandcastle", "main.mts"), "utf8");
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
})();

const LIFECYCLE_STUBS = {
  "afklock.mjs": `export async function startupGuard() { globalThis.__a.calls.push("startupGuard"); }`,
  "afkqueue.mjs": `export async function runQueue() { const t = globalThis.__a; t.calls.push("runQueue"); t.envDuring = { ...process.env }; if (t.queueThrows) throw new Error("queue failed"); return { exitCode: t.exitCode ?? 0 }; }`,
  "humanonlymounts.mjs": `export function humanOnlySandbox(o) { return { sandbox: o }; }`,
  "forwards.mjs": `export async function loadForwards() { globalThis.__a.calls.push("loadForwards"); return globalThis.__a.forwards; }\nexport function planEnv() { globalThis.__a.calls.push("planEnv"); return globalThis.__a.plan; }`,
  "vmguard.mjs": `export function startVmGuard() { const t = globalThis.__a; t.calls.push("startVmGuard"); if (t.startThrows) throw new Error("vmguard start failed"); return { stop() { t.calls.push("vmguard-stop"); if (t.stopThrows) throw new Error("vmguard stop failed"); } }; }`,
  "proxylifecycle/proxylifecycle.mjs": `export const DEFAULT_STORE_DIR = "/nonexistent-store";\nexport async function startProxyLifecycle() { const t = globalThis.__a; t.calls.push("proxy-start"); for (const r of ["network", "config", "sidecar"]) t.resources.add(r); return { network: "net-x", teardown: async () => { t.calls.push("proxy-teardown"); t.envAtTeardown = { ...process.env }; t.resources.clear(); if (t.teardownThrows) throw new Error("teardown failed"); } }; }`,
};

const LC_BOX = mkdtempSync(join(tmpdir(), "afkslice-lifecycle-"));
const LC_REPO = join(LC_BOX, "repo");
mkdirSync(join(LC_REPO, ".sandcastle", "proxylifecycle"), { recursive: true });
mkdirSync(join(LC_BOX, "node_modules", "@earendil-works", "pi-coding-agent"), { recursive: true });
mkdirSync(join(LC_BOX, "node_modules", "zod"), { recursive: true });
writeFileSync(join(LC_REPO, ".sandcastle", "models.json"), "{}\n");
for (const [rel, text] of Object.entries(LIFECYCLE_STUBS)) writeFileSync(join(LC_REPO, ".sandcastle", rel), text);
writeFileSync(join(LC_BOX, "node_modules", "@earendil-works", "pi-coding-agent", "package.json"), JSON.stringify({ name: "@earendil-works/pi-coding-agent", type: "module", exports: { ".": "./index.mjs" } }));
writeFileSync(join(LC_BOX, "node_modules", "@earendil-works", "pi-coding-agent", "index.mjs"), `export function run() { throw new Error("run must not run here"); }\nexport function pi(model) { return { model }; }\n`);
writeFileSync(join(LC_BOX, "node_modules", "zod", "package.json"), JSON.stringify({ name: "zod", type: "module", exports: { ".": "./index.mjs" } }));
writeFileSync(join(LC_BOX, "node_modules", "zod", "index.mjs"), `export const z = {};\n`);
writeFileSync(join(LC_REPO, ".sandcastle", "main-lifecycle.mts"), GENERATED_MAIN);
after(() => rmSync(LC_BOX, { recursive: true, force: true }));

const LC_AMBIENT = ["GH_TOKEN", "TAILSCALE_AUTHKEY", "GREENPT_API_KEY", "TENSORX_API_KEY", "OBSIDIAN_API_KEY", "DEL_ME", "AFK_MODEL"];
let lcSeq = 0;

async function runMain(extra = {}) {
  const savedEnv = Object.fromEntries(LC_AMBIENT.map((k) => [k, process.env[k]]));
  const savedCwd = process.cwd();
  const savedExit = process.exit;
  const err = console.error;
  const lines = [];
  console.error = (l) => lines.push(String(l));
  globalThis.__a = { calls: [], resources: new Set(), forwards: { GH_TOKEN: "fwd" }, plan: { forwarded: { GH_TOKEN: "fwd" }, toDelete: ["DEL_ME"] }, ...extra };
  globalThis.docker = () => ({});
  process.env.DEL_ME = "ambient";
  let error;
  let envAfter;
  try {
    process.chdir(LC_REPO);
    process.exit = (code) => { const e = new Error("exit:" + code); e.code = code; throw e; };
    await import(`${pathToFileURL(join(LC_REPO, ".sandcastle", "main-lifecycle.mts")).href}?s=${++lcSeq}`);
  } catch (e) { error = e; }
  envAfter = { ...process.env };
  process.exit = savedExit;
  process.chdir(savedCwd);
  console.error = err;
  delete globalThis.docker;
  for (const [k, v] of Object.entries(savedEnv)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
  return { error, lines, t: globalThis.__a, envAfter };
}

async function lifecycle(extra, checkError, tail) {
  const r = await runMain(extra);
  assert.equal(r.t.calls.filter((c) => c === "proxy-teardown").length, 1, "teardown must be attempted exactly once");
  assert.deepEqual([...r.t.resources], [], "teardown must clear the proxy resources");
  assert.equal(r.envAfter.DEL_ME, "ambient", "env restore must run on this exit path");
  if (r.t.envDuring) assert.equal(r.t.envDuring.DEL_ME, undefined, "toDelete names must be gone during the queue");
  if (r.t.envAtTeardown) assert.equal(r.t.envAtTeardown.DEL_ME, undefined, "toDelete names must be gone at teardown");
  checkError(r);
  assert.deepEqual(r.t.calls.slice(-tail.length), tail, "exit-path call order");
}

test("#2268: normal completion tears down and exits with the queue's code", { skip: LIFECYCLE_SKIP }, async () => {
  await lifecycle({}, (r) => assert.equal(r.error.code, 0, "the exit code must ride the queue result"), ["vmguard-stop", "proxy-teardown"]);
});

test("#2268: a vmGuard start failure still tears the proxy down", { skip: LIFECYCLE_SKIP }, async () => {
  await lifecycle({ startThrows: true }, (r) => {
    assert.match(r.error.message, /vmguard start failed/, "the start error must surface");
    assert.ok(!r.t.calls.includes("runQueue"), "a failed guard start must not run the queue");
    assert.ok(!r.t.calls.includes("vmguard-stop"), "a missing guard handle must not be stopped");
  }, ["startVmGuard", "proxy-teardown"]);
});

test("#2268: a vmGuard stop failure still tears down and surfaces the stop error", { skip: LIFECYCLE_SKIP }, async () => {
  await lifecycle({ stopThrows: true }, (r) => assert.match(r.error.message, /vmguard stop failed/, "the stop error must surface"), ["runQueue", "vmguard-stop", "proxy-teardown"]);
});

test("#2268: a queue failure still tears down and keeps the queue error", { skip: LIFECYCLE_SKIP }, async () => {
  await lifecycle({ queueThrows: true }, (r) => assert.match(r.error.message, /queue failed/, "the queue error must surface"), ["runQueue", "vmguard-stop", "proxy-teardown"]);
});

test("#2268: a teardown rejection surfaces when the queue completed", { skip: LIFECYCLE_SKIP }, async () => {
  await lifecycle({ teardownThrows: true }, (r) => assert.match(r.error.message, /teardown failed/, "the teardown error must surface"), ["vmguard-stop", "proxy-teardown"]);
});

test("#2268: a teardown rejection never replaces the original queue error", { skip: LIFECYCLE_SKIP }, async () => {
  await lifecycle({ queueThrows: true, teardownThrows: true }, (r) => {
    assert.match(r.error.message, /queue failed/, "the queue error must stay visible");
    assert.match(r.lines.join("\n"), /cleanup failed/, "the cleanup failure must not be silently lost");
  }, ["runQueue", "vmguard-stop", "proxy-teardown"]);
});

test("#2268: a teardown rejection never replaces the guard start error", { skip: LIFECYCLE_SKIP }, async () => {
  await lifecycle({ startThrows: true, teardownThrows: true }, (r) => assert.match(r.error.message, /vmguard start failed/, "the start error must stay visible"), ["startVmGuard", "proxy-teardown"]);
});

