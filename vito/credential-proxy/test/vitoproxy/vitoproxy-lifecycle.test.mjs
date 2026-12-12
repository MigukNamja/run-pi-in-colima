import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { reapStale, sandboxEnv, sandboxNetwork, startProxy, stopProxy, withProxy } from "../../src/vitoproxy/vitoproxy-lifecycle.mjs";
import { parseGrants } from "../../src/vitoproxy/vitoproxy-policy.mjs";

const grants = parseGrants([{ name: "T", value: "sekret-value", hosts: ["h.test"], header: "x-t" }]);
const base = { runId: "r1", image: "vito-proxy:dev", command: ["node", "/app/server.mjs"], caDir: "/tmp/run/ca", logDir: "/tmp/run/log", grants, now: 1_000_000 };

const teardownVerbs = (calls) => calls.map((c) => c.args.slice(0, 2)).filter((v) => v[0] === "rm" || (v[0] === "network" && v[1] === "rm")).slice(-2);

function fakeDocker(overrides = {}) {
  const calls = [];
  const docker = (args, opts) => {
    calls.push({ args, input: opts?.input });
    if (overrides[args[0]]) return overrides[args[0]](args);
    return "";
  };
  return { docker, calls };
}

test("the proxy starts on an internal network, labelled, with the alias the sandbox dials", () => {
  const { docker, calls } = fakeDocker();
  startProxy({ ...base, docker });
  const [net, run, connect] = calls.map((c) => c.args);
  assert.deepEqual(net.slice(0, 3), ["network", "create", "--internal"]);
  assert.ok(net.includes("runpi.vitoproxy=1"));
  assert.ok(run.includes("--read-only") && run.includes("runpi.vitoproxy=1"));
  assert.deepEqual(connect, ["network", "connect", "--alias", "vitoproxy", "vito-net-r1", "vito-proxy-r1"]);
  assert.ok(!run.includes("--network"), "the proxy keeps the default bridge for upstream egress");
});

test("secret values reach the container by exec stdin only, never argv or env", () => {
  const { docker, calls } = fakeDocker();
  startProxy({ ...base, docker });
  for (const c of calls) {
    assert.ok(!c.args.join(" ").includes("sekret-value"));
    assert.ok(!c.args.includes("-e") && !c.args.includes("--env"));
  }
  const exec = calls.find((c) => c.args[0] === "exec" && c.input);
  assert.match(exec.input, /sekret-value/);
  assert.match(exec.args.join(" "), /umask 077/);
  assert.ok(calls.find((c) => c.args[0] === "run").args.includes("/run/vitoproxy:mode=0700,size=1m"));
});

test("the CA is mounted read-only and the log directory is not given to the sandbox", () => {
  const { docker, calls } = fakeDocker();
  startProxy({ ...base, docker });
  const run = calls.find((c) => c.args[0] === "run").args;
  assert.ok(run.includes("/tmp/run/ca:/ca:ro"));
  assert.ok(run.includes("/tmp/run/log:/var/log/vitoproxy"));
  const env = JSON.stringify(sandboxEnv());
  assert.ok(!env.includes("/tmp/run/log") && !env.includes("sekret-value"));
  assert.equal(sandboxNetwork("r1"), "vito-net-r1");
  assert.equal(sandboxEnv().HTTPS_PROXY, "http://vitoproxy:3128");
});

test("every client in the sandbox is told to use the proxy and trust the per-run CA", () => {
  const env = sandboxEnv();
  assert.equal(env.NODE_USE_ENV_PROXY, "1");
  assert.equal(env.NODE_OPTIONS, "--disable-warning=UNDICI-EHPA");
  for (const k of ["NO_PROXY", "no_proxy"]) {
    assert.equal(env[k], "127.0.0.1,localhost,::1");
    assert.ok(!env[k].includes("vitoproxy"));
  }
  for (const k of ["NODE_EXTRA_CA_CERTS", "SSL_CERT_FILE", "GIT_SSL_CAINFO", "npm_config_cafile", "NPM_CONFIG_CAFILE"]) {
    assert.equal(env[k], env.SSL_CERT_FILE, k);
  }
  assert.equal(env.SSL_CERT_FILE, "/ca/ca.crt");
});

test("cezar is told to pass the non-Node CA variables to agents, because its agent env allowlist drops them and gh, git and curl then fail TLS", () => {
  const env = sandboxEnv();
  const passed = env.CEZ_ENV_PASSTHROUGH.split(",");
  for (const k of ["SSL_CERT_FILE", "GIT_SSL_CAINFO", "CURL_CA_BUNDLE", "REQUESTS_CA_BUNDLE"]) {
    assert.ok(passed.includes(k), k);
    assert.equal(env[k], "/ca/ca.crt", k);
  }
});

test("a run without a command or without granted secrets refuses before touching docker", () => {
  const { docker, calls } = fakeDocker();
  assert.throws(() => startProxy({ ...base, docker, command: [] }), /command/);
  assert.throws(() => startProxy({ ...base, docker, grants: [] }), /granted/);
  assert.equal(calls.length, 0);
});

test("teardown runs when the body throws, and when it resolves", async () => {
  const a = fakeDocker();
  assert.throws(() => withProxy({ ...base, docker: a.docker }, () => { throw new Error("boom"); }), /boom/);
  assert.deepEqual(teardownVerbs(a.calls), [["rm", "-f"], ["network", "rm"]]);
  const b = fakeDocker();
  await withProxy({ ...base, docker: b.docker }, async () => "ok");
  assert.deepEqual(teardownVerbs(b.calls), [["rm", "-f"], ["network", "rm"]]);
});

test("teardown keeps going when the container is already gone", () => {
  const { docker, calls } = fakeDocker({ rm: () => { throw new Error("no such container"); } });
  stopProxy({ docker, runId: "r1" });
  assert.deepEqual(calls.map((c) => c.args[0]), ["rm", "inspect", "network"]);
});

test("the reaper removes only stopped, aged proxies and networks", () => {
  const now = 10_000_000;
  const { docker, calls } = fakeDocker({
    ps: () => "old|exited\nyoung|exited\nlive|running\n",
    inspect: (args) => (args[1] === "old" ? "1000" : String(now / 1000 - 5)),
    network: (args) => {
      if (args[1] === "ls") return "vito-net-old\nvito-net-young\n";
      if (args[1] === "inspect") return args[2] === "vito-net-old" ? "1000" : String(now / 1000 - 5);
      return "";
    },
  });
  assert.deepEqual(reapStale({ docker, now }), ["old", "vito-net-old"]);
  assert.ok(calls.some((c) => c.args.join(" ") === "rm -f old"));
  assert.ok(!calls.some((c) => c.args.join(" ") === "rm -f live"));
});

test("an npm-routed start tells the container, returns the registry env, and never leaks a value", () => {
  const { docker, calls } = fakeDocker();
  const handle = startProxy({ ...base, docker, npm: true });
  assert.equal(handle.npmRoute.env.npm_config_registry, "https://vitoproxy:8444/");
  assert.ok(calls.find((c) => c.args[0] === "run").args.join(" ").includes("-e VITO_NPM_ROUTE=1"));
  assert.equal(startProxy({ ...base, docker: fakeDocker().docker }).npmRoute, null);
});

test("the proxy start refuses when the log directory is not visible in the container, and leaves no sentinel", () => {
  const logDir = mkdtempSync(join(tmpdir(), "vito-log-"));
  const failing = fakeDocker({ exec: (args) => { if (args.includes("test")) throw new Error("no such file"); return ""; } });
  assert.throws(() => startProxy({ ...base, logDir, docker: failing.docker }), (e) => e.message.includes(logDir) && /Colima/.test(e.message));
  assert.deepEqual(readdirSync(logDir), []);
  assert.deepEqual(teardownVerbs(failing.calls), [["rm", "-f"], ["network", "rm"]]);
  assert.ok(!failing.calls.some((c) => c.input));
  rmSync(logDir, { recursive: true });
});

test("a start that fails partway removes what it had already created and rethrows the original error", () => {
  for (const [step, match] of [
    ["network create", (a) => a[0] === "network" && a[1] === "create"],
    ["run", (a) => a[0] === "run"],
    ["network connect", (a) => a[0] === "network" && a[1] === "connect"],
    ["handoff write", (a) => a[0] === "exec" && a[1] === "-i"],
  ]) {
    const { docker, calls } = fakeDocker();
    const failing = (args, opts) => {
      if (match(args)) throw new Error(`docker failed at ${step}`);
      return docker(args, opts);
    };
    assert.throws(() => startProxy({ ...base, docker: failing }), (e) => e.message === `docker failed at ${step}`, `${step} keeps its own error`);
    assert.deepEqual(teardownVerbs(calls), [["rm", "-f"], ["network", "rm"]], `${step} tears the half-started run down`);
  }
});

test("the passing case probes the sentinel inside the container and leaves none behind", () => {
  const logDir = mkdtempSync(join(tmpdir(), "vito-log-"));
  let seen;
  const ok = fakeDocker({ exec: (args) => { if (args.includes("test")) seen = readdirSync(logDir); return ""; } });
  startProxy({ ...base, logDir, docker: ok.docker });
  assert.equal(seen.length, 1);
  assert.deepEqual(readdirSync(logDir), []);
  rmSync(logDir, { recursive: true });
});

test("addHosts pin upstream names on the proxy container; absent adds none", () => {
  const withPins = fakeDocker();
  startProxy({ ...base, docker: withPins.docker, addHosts: ["studio.example.ts.net:100.1.2.3"] });
  const run = withPins.calls.find((c) => c.args[0] === "run").args;
  assert.equal(run[run.indexOf("--add-host") + 1], "studio.example.ts.net:100.1.2.3");
  const none = fakeDocker();
  startProxy({ ...base, docker: none.docker });
  assert.ok(!none.calls.find((c) => c.args[0] === "run").args.includes("--add-host"));
});
