import { test } from "node:test";
import assert from "node:assert/strict";
import { resolveSha, resolveGrants, pickNames, proxyDefaults, requireProxyImage, forkTree, PROXY_IMAGE, proxySourcesDigest } from "../../src/cezarlaunch/cezarlaunch-inputs.mjs";
import { startMain } from "../../src/cezarlaunch/cezarlaunch-startcli.mjs";
import { sourcesDigest } from "../../../cezar-image/src/cezarimage/cezarimage-sources.mjs";

const SHA = "e".repeat(40);
const SECRET = "canary-value-for-argv-pin";
const store = JSON.stringify({ version: 1, secrets: {
  OPENAI: { audiences: ["proxy"], binding: { hosts: ["api.openai.com"], header: "Authorization", scheme: "bearer" } },
  GH: { audiences: ["proxy"], binding: { hosts: ["github.com"], header: "Authorization", scheme: "bearer" } },
  PLAIN: { audiences: ["checks"] },
} });

test("the sha comes from the fork's vito branch HEAD, never a flag", () => {
  const calls = [];
  const git = (a) => { calls.push(a); return `${SHA}\n`; };
  assert.equal(resolveSha({ tree: "/t", git }), SHA);
  assert.deepEqual(calls[0], ["-C", "/t", "rev-parse", "refs/heads/vito"]);
  assert.throws(() => resolveSha({ tree: "/t", git: () => { throw new Error("x"); } }), /fork branch vito/);
  assert.throws(() => resolveSha({ tree: "/t", git: () => "abc" }), /unpinned/);
});

test("the fork tree defaults to .scratch/cezar and VITO_CEZAR_TREE overrides it", () => {
  assert.equal(forkTree({ vitoRoot: "/r" }), "/r/.scratch/cezar");
  assert.equal(forkTree({ env: { VITO_CEZAR_TREE: "/x" }, vitoRoot: "/r" }), "/x");
});

test("proxy options default to the sidecar image, its command and a per-run log dir", () => {
  const made = [];
  const o = proxyDefaults({ home: "/h", runId: "r1", mkdir: (p) => made.push(p) });
  assert.equal(o.image, PROXY_IMAGE);
  assert.deepEqual(o.command, ["node", "src/vitoproxy/vitoproxy-main.mjs"]);
  assert.equal(o.logDir, "/h/.cache/run-pi-in-colima/logs/vito-proxy/r1");
  assert.deepEqual(made, [o.logDir]);
  assert.throws(() => requireProxyImage({ docker: () => { throw new Error("no"); } }), /docker build -t vito-proxy/);
});

test("the sole proxy secret is granted by default; several need --grant; non-proxy names are refused", () => {
  const b = { A: {}, B: {} };
  assert.deepEqual(pickNames({ bindings: { A: {} }, requested: [] }), ["A"]);
  assert.throws(() => pickNames({ bindings: b, requested: [] }), /--grant/);
  assert.throws(() => pickNames({ bindings: {}, requested: [] }), /no proxy secret/);
  assert.throws(() => pickNames({ bindings: b, requested: ["C"] }), /not a proxy secret: C/);
});

test("grants take bindings from the store file and the value from cezar secrets resolve", () => {
  const argvs = [];
  const runCezar = (a) => { argvs.push(a); return `OPENAI ${SECRET}\n`; };
  const grants = resolveGrants({ requested: ["OPENAI"], readFile: () => store, runCezar });
  assert.deepEqual(grants, [{ name: "OPENAI", value: SECRET, hosts: ["api.openai.com"], header: "Authorization", scheme: "Bearer" }]);
  assert.deepEqual(argvs, [["secrets", "resolve", "--allow-file-key", "--workspace", "OPENAI"]]);
  assert.throws(() => resolveGrants({ requested: ["GH"], readFile: () => store, runCezar: () => "" }), /no value/);
  assert.throws(() => resolveGrants({ requested: ["GH"], readFile: () => store, runCezar: () => { throw new Error("k"); } }), /resolve failed \(no status\).*workspace store/);
  const exitOnly = new Error("k");
  exitOnly.status = 1;
  assert.throws(() => resolveGrants({ requested: ["GH"], readFile: () => store, runCezar: () => { throw exitOnly; } }), /\(exit 1\)/);
});

test("a resolve failure carries the store's own diagnostic and never the resolved value", () => {
  const runCezar = () => {
    const err = new Error("exit 1");
    err.stdout = `GH ${SECRET}\n`;
    err.stderr = "node warning\ncezar secrets: the data key is a private file, not the OS keychain — pass --allow-file-key to accept that for resolve.\n";
    throw err;
  };
  let message = "";
  try { resolveGrants({ requested: ["GH"], readFile: () => store, runCezar }); } catch (err) { message = err.message; }
  assert.match(message, /private file, not the OS keychain/);
  assert.ok(!message.includes(SECRET));
});

const proxyInspect = (args) => (args[0] === "image" && args.at(-1) === "vito-proxy" ? `${proxySourcesDigest()}\n` : "");

function startRig() {
  const dockerCalls = [];
  const hostCalls = [];
  const rig = { dockerCalls, hostCalls, logs: [], seen: null };
  rig.docker = (args, opts = {}) => {
    dockerCalls.push({ args, input: opts.input });
    if (args[0] === "image" && String(args.at(-1)).startsWith("vito-cezar")) return String(args[3] ?? "").includes("sources") ? `${sourcesDigest()}\n` : `${SHA}\n`;
    const proxy = proxyInspect(args);
    if (proxy) return proxy;
    if (args[0] === "create") return "cid\n";
    return args[0] === "inspect" ? "true\n" : "";
  };
  rig.git = (args) => (args.includes("rev-parse") ? `${SHA}\n` : args[0] === "symbolic-ref" ? "main\n" : "");
  rig.hostRun = (args) => { hostCalls.push(args); return `OPENAI ${SECRET}\n`; };
  rig.withProxyCa = async (o, fn) => {
    rig.seen = o;
    rig.docker(["run", "-d", "vito-proxy"]);
    rig.docker(["exec", "-i", "p"], { input: JSON.stringify(o.grants) });
    return fn({ network: "n", env: {}, sandboxMount: "/ca:/ca:ro", npmRoute: { env: { npm_config_registry: "http://p" } } });
  };
  rig.fs = { existsSync: () => false, mkdirSync() {}, mkdtempSync: (p) => `${p}x`, rmSync() {}, readFileSync: () => store, writeFileSync() {}, readdirSync: () => [] };
  return rig;
}

function assertNoLeak({ dockerCalls, hostCalls }) {
  for (const { args, input } of dockerCalls) {
    assert.ok(!args.join("\0").includes(SECRET), `argv leaks: ${args[0]}`);
    assert.ok(args[0] === "exec" || !String(input ?? "").includes(SECRET));
  }
  assert.ok(!hostCalls.flat().join("\0").includes(SECRET));
  assert.deepEqual(dockerCalls.filter((c) => c.input?.includes(SECRET)).map((c) => c.args[0]), ["exec"]);
}

test("vito start with no flag resolves sha and grants, and no secret reaches any argv or env", async () => {
  const r = startRig();
  await startMain({ argv: ["/Users/m/proj", "--grant", "OPENAI"], platform: "darwin", arch: "arm64", keyringResolves: () => true, env: {}, exists: () => false, isDir: () => true, fs: r.fs, home: "/Users/m", vitoRoot: "/root", docker: r.docker, git: r.git, hostRun: r.hostRun, withProxyCa: r.withProxyCa, now: () => 5, log: (m) => r.logs.push(m) });
  assert.match(r.logs[0], /vito-cezar:eeeeeeeeeeee/);
  assert.equal(r.seen.image, PROXY_IMAGE);
  assert.equal(r.seen.grants[0].value, SECRET);
  assert.deepEqual(r.hostCalls[0].slice(1), ["secrets", "resolve", "--allow-file-key", "--workspace", "OPENAI"]);
  assertNoLeak(r);
});
