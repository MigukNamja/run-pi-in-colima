import { test } from "node:test";
import { awaitCond } from "../../../../harness/lib/awaitcond.mjs";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join, relative } from "node:path";
import { spawnSync } from "node:child_process";
import { defaultRunDir, generateRunCa, removeRunCa } from "../../src/vitoproxy/vitoproxy-ca.mjs";
import { withProxyCa } from "../../src/vitoproxy/vitoproxy-run.mjs";
import { leafCache, mintLeaf } from "../../src/vitoproxy/vitoproxy-leaf.mjs";
import { sandboxEnv } from "../../src/vitoproxy/vitoproxy-lifecycle.mjs";
import { parseGrants } from "../../src/vitoproxy/vitoproxy-policy.mjs";

const HAS_OPENSSL = spawnSync("openssl", ["version"]).status === 0;
const opts = { skip: !HAS_OPENSSL && "openssl absent" };
const grants = parseGrants([{ name: "T", value: "v", hosts: ["api.one.test"], header: "x-a" }]);
const base = () => mkdtempSync(join(tmpdir(), "vitorun-"));

function fakeProc() {
  const p = new EventEmitter();
  p.pid = 4242;
  p.killed = [];
  p.kill = (pid, sig) => p.killed.push([pid, sig]);
  return p;
}

const recorder = () => {
  const calls = [];
  return { calls, docker: (args) => { calls.push(args); return ""; } };
};

const DAY_MS = 86400000;
const windowOf = (pem) => {
  const out = spawnSync("openssl", ["x509", "-noout", "-dates"], { input: pem, encoding: "utf8" }).stdout;
  const at = (flag) => Date.parse(out.match(new RegExp(`${flag}=(.+)`))[1]);
  return { from: at("notBefore"), to: at("notAfter") };
};

function run(extra, fn) {
  const rec = recorder();
  const baseDir = base();
  const result = withProxyCa({ docker: rec.docker, runId: "r1", image: "img", command: ["x"], logDir: "/tmp/l", grants, baseDir, ...extra }, fn);
  return { rec, baseDir, result };
}

test("the launcher path refuses a run CA inside a forbidden home root", opts, async () => {
  const home = mkdtempSync(join(tmpdir(), "vitorun-home-"));
  let saved;
  try {
    saved = process.env.HOME;
    process.env.HOME = home;
    await assert.rejects(withProxyCa({ docker: () => "", runId: "r1", image: "img", command: ["x"], logDir: "/tmp/l", grants, baseDir: join(home, ".cezar", "ca") }, async () => {}), /inside/);
    assert.ok(!existsSync(join(home, ".cezar")), "the refused CA must not have created the forbidden root");
  } finally {
    process.env.HOME = saved;
    rmSync(home, { recursive: true, force: true });
  }
});

test("the default run directory is under the home directory, never the macOS temp directory", () => {
  assert.equal(defaultRunDir({}), join(homedir(), ".cache", "run-pi-in-colima", "proxy-tls"));
  assert.equal(defaultRunDir({ VITO_RUN_DIR: "/x/y" }), "/x/y");
  assert.ok(!relative(homedir(), defaultRunDir({})).startsWith(".."));
});

test("a leaf minted from the run CA verifies for a granted host and not for another", opts, () => {
  const baseDir = base();
  const ca = generateRunCa({ runId: "r1", grants, baseDir });
  const caCert = join(ca.proxyDir, "ca.crt");
  const verify = (host) => {
    const leaf = mintLeaf({ host, caCert, caKey: join(ca.proxyDir, "ca.key") });
    const dir = mkdtempSync(join(tmpdir(), "vitoleafv-"));
    const path = join(dir, "leaf.crt");
    spawnSync("sh", ["-c", `cat > ${path}`], { input: leaf.cert });
    return spawnSync("openssl", ["verify", "-CAfile", caCert, path], { encoding: "utf8" }).status;
  };
  assert.equal(verify("api.one.test"), 0);
  assert.notEqual(verify("evil.test"), 0);
  removeRunCa(ca);
});

test("the run CA is minted for a month, so a cockpit up for a month still chains", opts, () => {
  const baseDir = base();
  const ca = generateRunCa({ runId: "r1", grants, baseDir });
  const window = windowOf(readFileSync(join(ca.proxyDir, "ca.crt"), "utf8"));
  assert.equal((window.to - window.from) / DAY_MS, 30);
  removeRunCa(ca);
});

test("a leaf the cache serves lives shorter than the CA, so it re-mints while the CA still chains", opts, () => {
  const baseDir = base();
  const ca = generateRunCa({ runId: "r1", grants, baseDir });
  const caCert = join(ca.proxyDir, "ca.crt");
  const serve = leafCache({ caCert, caKey: join(ca.proxyDir, "ca.key") });
  const served = serve("api.one.test");
  const caWindow = windowOf(readFileSync(caCert, "utf8"));
  const leafWindow = windowOf(served.cert);
  assert.ok(leafWindow.to - leafWindow.from < caWindow.to - caWindow.from, "the leaf's life must be shorter than the CA's, or a re-mint cannot land before the CA expires");
  assert.ok(leafWindow.to < caWindow.to, "the first leaf expires before the CA, which is what gives it a re-mint window");
  assert.equal(serve("api.one.test"), served);
  removeRunCa(ca);
});

test("the proxy gets the CA's proxy directory and the sandbox is handed the cert-only directory", opts, async () => {
  const { rec, baseDir, result } = run({}, (h) => ({ mount: h.sandboxMount, dir: h.sandboxCaDir, env: h.env, files: readdirSync(h.sandboxCaDir) }));
  const seen = await result;
  assert.deepEqual(seen.files, ["ca.crt"]);
  assert.ok(seen.mount.endsWith(":/ca:ro"));
  const mounts = rec.calls.flatMap((a) => a.flatMap((v, i) => (a[i - 1] === "-v" ? [v] : [])));
  assert.ok(mounts.some((m) => m.includes("/proxy:/ca:ro")));
  assert.ok(!mounts.some((m) => m.includes("/sandbox")));
  assert.ok(!existsSync(seen.dir));
  assert.deepEqual(readdirSync(baseDir), []);
});

test("the CA is removed when the work throws and when startProxy throws", opts, async () => {
  const a = run({}, () => { throw new Error("boom"); });
  await assert.rejects(a.result, /boom/);
  assert.deepEqual(readdirSync(a.baseDir), []);
  const b = run({ command: [] }, () => 1);
  await assert.rejects(b.result, /no proxy command/);
  assert.deepEqual(readdirSync(b.baseDir), []);
});

test("SIGINT removes the CA and the proxy, then re-raises the signal", opts, async () => {
  const proc = fakeProc();
  let release;
  const { rec, baseDir, result } = run({ proc }, () => new Promise((r) => { release = r; }));
  await awaitCond("the work to run with SIGINT armed", () => release && proc.listenerCount("SIGINT") > 0, {});
  proc.emit("SIGINT");
  assert.deepEqual(readdirSync(baseDir), []);
  assert.ok(rec.calls.some((a) => a[0] === "rm"));
  assert.deepEqual(proc.killed, [[4242, "SIGINT"]]);
  assert.equal(proc.listenerCount("SIGINT"), 0);
  release();
  await result;
});

test("the sandbox env trusts the run CA for Node and for curl, git and python clients", () => {
  const env = sandboxEnv();
  for (const k of ["NODE_EXTRA_CA_CERTS", "SSL_CERT_FILE", "CURL_CA_BUNDLE", "GIT_SSL_CAINFO", "REQUESTS_CA_BUNDLE"]) assert.equal(env[k], "/ca/ca.crt");
});

test("withProxyCa hands the npm route when a grant binds github.com, else null", opts, async () => {
  const gh = parseGrants([{ name: "GH", value: "v", hosts: ["github.com"], header: "authorization" }]);
  const withGh = run({ grants: gh }, (h) => h.npmRoute);
  const without = run({}, (h) => h.npmRoute);
  const [on, off] = [await withGh.result, await without.result];
  assert.match(on.env.npm_config_registry, /^https:\/\/vitoproxy:8444\/$/);
  assert.equal(off, null);
  assert.ok(withGh.rec.calls.find((a) => a[0] === "run").includes("VITO_NPM_ROUTE=1"));
});

test("withProxyCa env carries the npm route env when granted, merged over the base env", opts, async () => {
  const gh = parseGrants([{ name: "GH", value: "v", hosts: ["github.com"], header: "authorization" }]);
  const [on, off] = [await run({ grants: gh }, (h) => h.env).result, await run({}, (h) => h.env).result];
  assert.equal(on.npm_config_registry, "https://vitoproxy:8444/");
  assert.equal(on.NO_PROXY, "127.0.0.1,localhost,::1,vitoproxy");
  assert.equal(on.NODE_USE_ENV_PROXY, "1");
  assert.equal(on.HTTPS_PROXY, sandboxEnv().HTTPS_PROXY);
  assert.equal(off.npm_config_registry, undefined);
  assert.deepEqual(off, sandboxEnv());
});

test("SIGHUP removes the proxy and its network, then re-raises the signal", opts, async () => {
  const proc = fakeProc();
  let release;
  const { rec, baseDir, result } = run({ proc }, () => new Promise((r) => { release = r; }));
  await awaitCond("the work to run with SIGHUP armed", () => release && proc.listenerCount("SIGHUP") > 0, {});
  proc.emit("SIGHUP");
  assert.deepEqual(readdirSync(baseDir), []);
  assert.ok(rec.calls.some((a) => a[0] === "network" && a[1] === "rm" && a[2] === "vito-net-r1"));
  assert.deepEqual(proc.killed, [[4242, "SIGHUP"]]);
  assert.equal(proc.listenerCount("SIGHUP"), 0);
  release();
  await result;
});

test("a launch first sweeps stale proxy networks left by an earlier crash", opts, async () => {
  const calls = [];
  const old = String(Math.floor(Date.now() / 1000) - 3600);
  const docker = (args) => {
    calls.push(args);
    if (args[0] === "network" && args[1] === "ls") return "vito-net-dead\n";
    if (args[0] === "network" && args[1] === "inspect") return `${old}\n`;
    return "";
  };
  await withProxyCa({ docker, runId: "r2", image: "img", command: ["x"], logDir: "/tmp/l", grants, baseDir: base() }, async () => {});
  const rm = calls.findIndex((a) => a[0] === "network" && a[1] === "rm" && a[2] === "vito-net-dead");
  const create = calls.findIndex((a) => a[0] === "network" && a[1] === "create");
  assert.ok(rm >= 0 && rm < create);
});
