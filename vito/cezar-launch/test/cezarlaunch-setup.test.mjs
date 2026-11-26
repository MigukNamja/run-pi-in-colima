import { test } from "node:test";
import assert from "node:assert/strict";
import { setupArgs, runRepoSetup, SETUP_SCRIPT } from "../src/cezarlaunch/cezarlaunch-setup.mjs";
import { launch } from "../src/cezarlaunch/cezarlaunch-launch.mjs";
import { sourcesDigest } from "../../cezar-image/src/cezarimage/cezarimage-sources.mjs";

const NPM = { npm_config_registry: "https://vitoproxy:8444/", npm_config_cafile: "/ca/ca.crt" };
const handle = (npmRoute = { env: NPM }) => ({ network: "vito-net-r1", env: { HTTPS_PROXY: "http://vitoproxy:3128" }, sandboxMount: "/tmp/ca:/ca:ro", npmRoute });
const base = { tag: "img:1", vitoRoot: "/Users/m/run-pi", cloneDir: "/Users/m/cezar-work/app/clone" };

test("setup runs as the container uid on the proxy network with the npm registry and no audit", () => {
  const a = setupArgs({ ...base, network: "n", proxyEnv: { HTTPS_PROXY: "p" }, npmEnv: NPM, caMount: "/c:/ca:ro" });
  assert.equal(a[a.indexOf("--user") + 1], "10001");
  assert.equal(a[a.indexOf("--network") + 1], "n");
  assert.ok(a.includes("--read-only") && a.includes("ALL"));
  assert.ok(a.includes("npm_config_registry=https://vitoproxy:8444/"));
  assert.ok(a.includes("npm_config_audit=false"));
});

test("setup mounts only the named sources read-only plus the clone, never the whole repo or a secrets path", () => {
  const a = setupArgs({ ...base, network: "n", proxyEnv: {}, npmEnv: NPM, caMount: "/c:/ca:ro" });
  const mounts = a.filter((x, i) => a[i - 1] === "-v");
  assert.deepEqual(mounts, [
    "/c:/ca:ro",
    "/Users/m/run-pi/vito/cezar:/vito/vito/cezar:ro",
    "/Users/m/run-pi/bin/lib:/vito/bin/lib:ro",
    "/Users/m/run-pi/afk-run/src/afksync/afksync-base.mjs:/vito/afk-run/src/afksync/afksync-base.mjs:ro",
    "/Users/m/cezar-work/app/clone:/work/clone:rw",
  ]);
  assert.ok(!mounts.some((m) => /secrets|\.cezar|\.colima/.test(m)));
});

test("the script makes the files readable by the cockpit and keeps install's exit status", () => {
  assert.match(SETUP_SCRIPT, /umask 022/);
  assert.match(SETUP_SCRIPT, /chmod -R u\+rwX,go\+rX/);
  assert.match(SETUP_SCRIPT, /exit \$rc/);
});

test("without the npm route the step refuses before any docker call", () => {
  const calls = [];
  assert.throws(() => runRepoSetup({ ...base, docker: (a) => calls.push(a), handle: handle(null) }), /npm route/);
  assert.equal(calls.length, 0);
});

test("a failing setup is reported as a refusal", () => {
  assert.throws(() => runRepoSetup({ ...base, docker: () => { throw new Error("exit 1"); }, handle: handle() }), /repo setup failed/);
});

test("launch runs the setup after the proxy is up and before the cockpit is created, and aborts if it fails", async () => {
  const order = [];
  const mk = (fail) => (args) => {
    order.push(args[0] === "run" && args.includes("--entrypoint") && args.includes("bash") ? "setup" : args[0]);
    if (fail && order.at(-1) === "setup") throw new Error("boom");
    if (args[0] === "inspect") return "true\n";
    return args[0] === "image" ? (String(args[3] ?? "").includes("sources") ? `${sourcesDigest()}\n` : `${"c".repeat(40)}\n`) : args[0] === "create" ? "cid\n" : "";
  };
  const withProxyCa = async (_o, fn) => { order.push("proxy-up"); return fn(handle()); };
  const run = (fail) => launch({ platform: "darwin", inSandbox: false, sha: "c".repeat(40), argv: [], runId: "r1", docker: mk(fail), withProxyCa, proxyOptions: {}, home: "/Users/m", readdir: () => [], readFile: () => "", ...base });
  await run(false);
  assert.ok(order.indexOf("proxy-up") < order.indexOf("setup") && order.indexOf("setup") < order.indexOf("create"));
  order.length = 0;
  await assert.rejects(run(true), /repo setup failed/);
  assert.ok(!order.includes("create"));
});
