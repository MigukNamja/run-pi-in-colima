import { test } from "node:test";
import assert from "node:assert/strict";
import { setupArgs, runRepoSetup, setupScript, workPath } from "../../src/cezarlaunch/cezarlaunch-setup.mjs";
import { launchCockpit } from "../../src/cezarlaunch/cezarlaunch-launch.mjs";
import { imageReply, answer } from "../dockerstub.mjs";

const NPM = { npm_config_registry: "https://vitoproxy:8444/", npm_config_cafile: "/ca/ca.crt" };
const handle = (npmRoute = { env: NPM }) => ({ network: "vito-net-r1", env: { HTTPS_PROXY: "http://vitoproxy:3128" }, sandboxMount: "/tmp/ca:/ca:ro", npmRoute });
const base = { tag: "img:1", vitoRoot: "/Users/m/run-pi", cloneDir: "/Users/m/cezar-work/app/clone", cloneTarget: "/work/app" };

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
    "/Users/m/cezar-work/app/clone:/work/app:rw",
  ]);
  assert.ok(!mounts.some((m) => /secrets|\.cezar|\.colima/.test(m)));
});

test("the script makes the files readable by the cockpit and keeps install's exit status", () => {
  assert.match(setupScript("/work/app"), /umask 022/);
  assert.match(setupScript("/work/app"), /chmod -R u\+rwX,go\+rX/);
  assert.match(setupScript("/work/app"), /exit \$rc/);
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
  const table = [
    [(a) => a[0] === "inspect" && a.at(-1) === "{{.Id}}", () => ""],
    [(a) => a[0] === "inspect", () => "true\n"],
    [(a) => a[0] === "image", (a) => imageReply(a, "c".repeat(40))],
    [(a) => a[0] === "create", () => "cid\n"],
  ];
  const isSetup = (a) => a[0] === "run" && a.includes("--entrypoint") && a.includes("bash");
  const mk = (fail) => (args) => {
    order.push(isSetup(args) ? "setup" : args[0]);
    if (fail && isSetup(args)) throw new Error("the repo setup container exited 1 before the install finished");
    return answer(table, args);
  };
  const withProxyCa = async (_o, fn) => { order.push("proxy-up"); return fn(handle()); };
  const run = (fail) => launchCockpit({ platform: "darwin", inSandbox: false, sha: "c".repeat(40), argv: [], runId: "r1", docker: mk(fail), withProxyCa, proxyOptions: {}, home: "/Users/m", fs: { mkdirSync() {}, writeFileSync() {}, rmSync() {} }, readdir: () => [], readFile: () => "", ...base });
  await run(false);
  assert.ok(order.indexOf("proxy-up") < order.indexOf("setup") && order.indexOf("setup") < order.indexOf("create"));
  order.length = 0;
  await assert.rejects(run(true), /repo setup failed/);
  assert.ok(!order.includes("create"));
});

test("the cockpit path is /work/<repo folder name>, and a reserved or unusable name is refused", () => {
  assert.equal(workPath("/Users/m/run-pi-in-colima"), "/work/run-pi-in-colima");
  for (const name of ["work", "Work", "default", "new", "settings", "api", "p", "assets"]) {
    assert.throws(() => workPath(`/Users/m/${name}`), /reserved/);
  }
  assert.throws(() => workPath("/"), /not usable/);
});
