import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { launch } from "../src/cezarlaunch-launch.mjs";
import { keychainReader } from "../src/cezarlaunch-key.mjs";
import { KEYCHAIN_SERVICE } from "../src/cezarlaunch-shared.mjs";

const SHA = "c".repeat(40);
const KEY = "TOPSECRETKEYVALUE";

function rig({ readKey = () => `${KEY}\n`, label = SHA, failOn } = {}) {
  const calls = [];
  const seen = { fileMode: null, fileText: null, order: [] };
  let keyFile;
  const docker = (args) => {
    calls.push(args);
    seen.order.push(args[0]);
    if (args[0] === failOn) throw new Error("boom");
    if (args[0] === "image") return `${label}\n`;
    if (args[0] === "create") {
      const src = args.find((a) => a.startsWith("type=bind")).split(",")[1].slice("source=".length);
      keyFile = src;
      seen.fileMode = statSync(src).mode & 0o777;
      seen.fileText = readFileSync(src, "utf8");
      return "cid\n";
    }
    return "";
  };
  const withProxyCa = async (opts, fn) => {
    seen.order.push("proxy-up");
    try {
      return await fn({ network: "vito-net-r1", env: { HTTPS_PROXY: "http://vitoproxy:3128", NODE_EXTRA_CA_CERTS: "/ca/ca.crt" }, sandboxMount: "/tmp/ca:/ca:ro" });
    } finally {
      seen.order.push("proxy-down");
    }
  };
  const run = () => launch({ platform: "darwin", inSandbox: false, sha: SHA, argv: [], runId: "r1", docker, readKey, withProxyCa, proxyOptions: {}, home: "/Users/m" });
  return { calls, seen, run, keyFile: () => keyFile };
}

test("on the host the container joins the run's proxy network with the CA read-only and a 0600 key file", async () => {
  const r = rig();
  const res = await r.run();
  assert.equal(res.mode, "container");
  const create = r.calls.find((a) => a[0] === "create");
  assert.equal(create[create.indexOf("--network") + 1], "vito-net-r1");
  assert.ok(create.includes("HTTPS_PROXY=http://vitoproxy:3128"));
  assert.ok(create.includes("/tmp/ca:/ca:ro"));
  assert.equal(r.seen.fileMode, 0o600);
  assert.equal(r.seen.fileText, KEY);
});

test("the key file is deleted after the container starts, and the container is removed", async () => {
  const r = rig();
  await r.run();
  assert.equal(existsSync(r.keyFile()), false);
  assert.ok(r.seen.order.indexOf("start") < r.seen.order.indexOf("attach"));
  assert.equal(r.seen.order.at(-1), "proxy-down");
  assert.ok(r.calls.some((a) => a[0] === "rm"));
});

test("nothing secret appears in any docker argv or env", async () => {
  const r = rig();
  await r.run();
  assert.ok(!JSON.stringify(r.calls).includes(KEY));
  const create = r.calls.find((a) => a[0] === "create");
  assert.ok(!create.some((a, i) => create[i - 1] === "-e" && /KEY|TOKEN|SECRET|PASSWORD/i.test(a.split("=")[0])));
});

test("an unavailable Keychain refuses before any docker run, and a bad image never reaches the proxy", async () => {
  const k = rig({ readKey: () => { throw new Error("locked"); } });
  await assert.rejects(k.run(), /Keychain unavailable/);
  assert.ok(!k.seen.order.includes("proxy-up"));
  assert.ok(!k.calls.some((a) => a[0] === "create"));
  const i = rig({ label: "d".repeat(40) });
  await assert.rejects(i.run(), /sha label/);
  assert.ok(!i.seen.order.includes("proxy-up"));
});

test("a failure at start still removes the container, the key file and the proxy", async () => {
  const r = rig({ failOn: "start" });
  await assert.rejects(r.run(), /boom/);
  assert.equal(existsSync(r.keyFile()), false);
  assert.ok(r.calls.some((a) => a[0] === "rm"));
  assert.equal(r.seen.order.at(-1), "proxy-down");
});

test("a host bare request never touches docker", async () => {
  const calls = [];
  await assert.rejects(launch({ platform: "darwin", inSandbox: false, requested: "bare", docker: (a) => calls.push(a) }), /refusing a bare/);
  assert.equal(calls.length, 0);
  assert.deepEqual(await launch({ platform: "linux", inSandbox: true }), { mode: "bare" });
});

test("the keychain reader asks security for the pinned service and no file fallback exists", () => {
  const seen = [];
  const key = keychainReader((cmd, a) => { seen.push([cmd, a]); return "k\n"; })();
  assert.equal(key, "k\n");
  assert.equal(seen[0][0], "security");
  assert.ok(seen[0][1].includes(KEYCHAIN_SERVICE));
  for (const f of readdirSync(new URL("../src/", import.meta.url))) {
    assert.ok(!readFileSync(new URL(`../src/${f}`, import.meta.url), "utf8").includes("allow-file-key"));
  }
});
