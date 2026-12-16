import { test } from "node:test";
import assert from "node:assert/strict";
import { resolveSha, resolveGrants, pickNames, proxyDefaults, storePins, requireProxyImage, forkTree, PROXY_IMAGE, proxySourcesDigest } from "../../src/cezarlaunch/cezarlaunch-inputs.mjs";
import { startMain } from "../../src/cezarlaunch/cezarlaunch-startcli.mjs";
import { sourcesDigest } from "../../../cezar-image/src/cezarimage/cezarimage-sources.mjs";

const SHA = "e".repeat(40);
const SECRET = "canary-value-for-argv-pin";
const bind = (host) => ({ hosts: [host], header: "Authorization", scheme: "bearer" });
const entry = (name, scope, binding, audiences = ["proxy"]) => ({ name, scope, audiences, binding });
const listing = [
  entry("OPENAI", "workspace", bind("api.openai.com")),
  entry("GH", "workspace", bind("github.com")),
  entry("PLAIN", "workspace", null, ["checks"]),
];
const REPO = "/Users/m/run-pi-in-colima";
const cezarFor = (entries, value = SECRET) => (args) => (args[1] === "list" ? JSON.stringify(entries) : `${args.at(-1)} ${value}\n`);
const oldDist = (args) => { if (args.includes("--json")) throw Object.assign(new Error("usage"), { status: 1 }); return ""; };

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

test("grants take bindings from the merged listing and the value from cezar secrets resolve --repo", () => {
  const argvs = [];
  const runCezar = (a) => { argvs.push(a); return cezarFor(listing)(a); };
  const grants = resolveGrants({ requested: ["OPENAI"], repo: REPO, runCezar });
  assert.deepEqual(grants, [{ name: "OPENAI", value: SECRET, hosts: ["api.openai.com"], header: "Authorization", scheme: "Bearer" }]);
  assert.deepEqual(argvs.slice(1), [["secrets", "list", "--json", "--repo", REPO], ["secrets", "resolve", "--allow-file-key", "--repo", REPO, "OPENAI"]]);
  assert.throws(() => resolveGrants({ requested: ["GH"], repo: REPO, runCezar: (a) => (a[1] === "list" ? JSON.stringify(listing) : "") }), /no value/);
  assert.throws(() => resolveGrants({ requested: ["GH"], repo: REPO, runCezar: (a) => { if (a.includes("--repo")) throw new Error("k"); return ""; } }), /list failed \(no status\).*cezar projects add/);
  const exitOnly = new Error("k");
  exitOnly.status = 1;
  const failResolve = (a) => { if (a[1] === "list") return JSON.stringify(listing); throw exitOnly; };
  assert.throws(() => resolveGrants({ requested: ["GH"], repo: REPO, runCezar: failResolve }), /resolve failed \(exit 1\)/);
});

test("a fork dist that predates secrets list --json is named with the rebuild command, before any registration hint", () => {
  assert.throws(() => resolveGrants({ requested: ["GH"], repo: REPO, tree: "/t/cezar", runCezar: oldDist }), /dist predates fork #11.*npm run build:server. in \/t\/cezar/);
});

test("a project GH_GIT beats the workspace GH_GIT_COLIMA and a project binding reaches the grant unchanged", () => {
  const entries = [entry("GH_GIT", "project", { hosts: ["github.com"], header: "Authorization", scheme: "basic" }), entry("GH_GIT_COLIMA", "workspace", bind("github.com"))];
  const argvs = [];
  const logs = [];
  const runCezar = (a) => { argvs.push(a); return cezarFor(entries, "project-value")(a); };
  const grants = resolveGrants({ requested: ["GH_GIT"], repo: REPO, runCezar, log: (m) => logs.push(m) });
  assert.deepEqual(grants, [{ name: "GH_GIT", value: "project-value", hosts: ["github.com"], header: "Authorization", scheme: "Basic" }]);
  assert.deepEqual(argvs.at(-1).slice(-2), [REPO, "GH_GIT"]);
  assert.deepEqual(logs, []);
});

test("with no GH_GIT anywhere the workspace GH_GIT_COLIMA is granted and a notice names the fallback", () => {
  const entries = [entry("GH_GIT_COLIMA", "workspace", bind("github.com"))];
  const logs = [];
  const grants = resolveGrants({ requested: ["GH_GIT"], repo: REPO, runCezar: cezarFor(entries, "ws-value"), log: (m) => logs.push(m) });
  assert.deepEqual(grants.map((g) => [g.name, g.value]), [["GH_GIT_COLIMA", "ws-value"]]);
  assert.equal(logs.length, 1);
  assert.match(logs[0], /GH_GIT_COLIMA instead/);
  assert.ok(!logs[0].includes("ws-value"));
});

test("a project GH_GIT that is not a proxy secret is refused by name, even over a workspace proxy GH_GIT", () => {
  const entries = [entry("GH_GIT", "project", null, ["checks"]), entry("GH_GIT_COLIMA", "workspace", bind("github.com"))];
  assert.throws(() => resolveGrants({ requested: ["GH_GIT"], repo: REPO, runCezar: cezarFor(entries) }), /not a proxy secret: GH_GIT/);
});

test("a resolve failure carries the store's own diagnostic and never the resolved value", () => {
  let message = "";
  try {
    const runCezar = () => {
      const err = new Error("exit 1");
      err.stdout = `GH ${SECRET}\n`;
      err.stderr = "node warning\ncezar secrets: the data key is a private file, not the OS keychain — pass --allow-file-key to accept that for resolve.\n";
      throw err;
    };
    resolveGrants({ requested: ["GH"], repo: REPO, runCezar: (a) => (a[1] === "list" ? JSON.stringify(listing) : runCezar(a)) });
  } catch (err) { message = err.message; }
  assert.match(message, /private file, not the OS keychain/);
  assert.ok(!message.includes(SECRET));
});

const proxyInspect = (args) => (args[0] === "image" && args.at(-1) === "vito-proxy" ? `${proxySourcesDigest()}\n` : "");
const livenessInspect = (args) => (args.at(-1) === "{{.Id}}" ? "" : "true\n");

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
    return args[0] === "inspect" ? livenessInspect(args) : "";
  };
  rig.git = (args) => (args.includes("rev-parse") ? `${SHA}\n` : args[0] === "symbolic-ref" ? "main\n" : "");
  rig.hostRun = (args) => { hostCalls.push(args); return cezarFor(listing)(args.slice(1)); };
  rig.withProxyCa = async (o, fn) => {
    rig.seen = o;
    rig.docker(["run", "-d", "vito-proxy"]);
    rig.docker(["exec", "-i", "p"], { input: JSON.stringify(o.grants) });
    return fn({ network: "n", env: {}, sandboxMount: "/ca:/ca:ro", npmRoute: { env: { npm_config_registry: "http://p" } } });
  };
  rig.fs = { existsSync: () => false, mkdirSync() {}, mkdtempSync: (p) => `${p}x`, rmSync() {}, readFileSync: () => "", writeFileSync() {}, readdirSync: () => [] };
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
  assert.deepEqual(r.hostCalls.at(-1).slice(1), ["secrets", "resolve", "--allow-file-key", "--repo", "/Users/m/proj", "OPENAI"]);
  assertNoLeak(r);
});

test("store pins turn a provider's resolveTo into an add-host entry; none or a missing store gives none", () => {
  const doc = { providers: { a: { upstream: "https://studio.example.ts.net/v1", resolveTo: "100.1.2.3" }, b: { upstream: "https://x.test/v1", resolveTo: null }, c: { upstream: "not a url", resolveTo: "1.2.3.4" } } };
  let seen;
  const readFile = (p) => { seen = p; return JSON.stringify(doc); };
  assert.deepEqual(storePins({ home: "/h", readFile }), ["studio.example.ts.net:100.1.2.3"]);
  assert.equal(seen, "/h/.sandcastle-secrets/providers.json");
  storePins({ home: "/h", env: { RPI_PROXY_STORE_DIR: "/s" }, readFile });
  assert.equal(seen, "/s/providers.json");
  assert.deepEqual(storePins({ home: "/h", readFile: () => { throw new Error("no"); } }), []);
});
