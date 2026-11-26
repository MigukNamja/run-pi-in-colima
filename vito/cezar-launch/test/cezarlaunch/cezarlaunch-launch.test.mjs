import { test } from "node:test";
import assert from "node:assert/strict";
import { launch } from "../../src/cezarlaunch/cezarlaunch-launch.mjs";

const SHA = "c".repeat(40);
const CIPHER = "ciphertext-body-xyz";

function rig({ label = SHA, failOn } = {}) {
  const calls = [];
  const inputs = [];
  const order = [];
  const docker = (args, opts = {}) => {
    calls.push(args);
    inputs.push(opts.input);
    order.push(args[0] === "run" ? "export" : args[0]);
    if (args[0] === failOn) throw new Error("boom");
    if (args[0] === "image") return `${label}\n`;
    if (args[0] === "create") return "cid\n";
    return "";
  };
  const withProxyCa = async (opts, fn) => {
    order.push("proxy-up");
    try {
      return await fn({ network: "vito-net-r1", env: { HTTPS_PROXY: "http://vitoproxy:3128", NODE_EXTRA_CA_CERTS: "/ca/ca.crt" }, sandboxMount: "/tmp/ca:/ca:ro" });
    } finally {
      order.push("proxy-down");
    }
  };
  const readdir = () => ["workspace.json", ".keychain-account"];
  const readFile = () => CIPHER;
  const run = () => launch({ platform: "darwin", inSandbox: false, sha: SHA, argv: [], runId: "r1", docker, withProxyCa, proxyOptions: {}, home: "/Users/m", readdir, readFile });
  return { calls, inputs, order, run };
}

test("the cockpit joins the run's proxy network with the CA read-only and the export variable set", async () => {
  const r = rig();
  const res = await r.run();
  assert.equal(res.mode, "container");
  const create = r.calls.find((a) => a[0] === "create");
  assert.equal(create[create.indexOf("--network") + 1], "vito-net-r1");
  assert.ok(create.includes("HTTPS_PROXY=http://vitoproxy:3128"));
  assert.ok(create.includes("/tmp/ca:/ca:ro"));
  assert.ok(create.includes("CEZ_SECRETS_EXPORT=/state/secrets-export.json"));
  assert.ok(create.includes("CEZ_HOME=/state"));
});

test("the only published port is the cockpit's, on the Mac's loopback", async () => {
  const r = rig();
  await r.run();
  const create = r.calls.find((a) => a[0] === "create");
  const published = create.flatMap((a, i) => (a === "-p" || a === "--publish" || a === "-P" || a.startsWith("--publish=") ? [create[i + 1] ?? a] : []));
  assert.deepEqual(published, ["127.0.0.1:4321:4321"]);
  assert.ok(!create.includes("--network=host") && create[create.indexOf("--network") + 1] === "vito-net-r1");
});

test("the export runs after the image check and before the proxy and the cockpit, on every launch", async () => {
  const r = rig();
  await r.run();
  await r.run();
  const first = r.order.slice(0, r.order.indexOf("proxy-down") + 1);
  assert.deepEqual(first.slice(0, 3), ["image", "export", "proxy-up"]);
  assert.ok(first.indexOf("export") < first.indexOf("create"));
  assert.equal(r.order.filter((o) => o === "export").length, 2);
  assert.equal(r.order.filter((o) => o === "create").length, 2);
});

test("the cockpit has no key, handoff dir or secrets mount by any channel", async () => {
  const r = rig();
  await r.run();
  const create = r.calls.find((a) => a[0] === "create");
  const mounts = create.flatMap((a, i) => (create[i - 1] === "-v" || create[i - 1] === "--mount" ? [a] : []));
  assert.deepEqual(mounts, ["/tmp/ca:/ca:ro", "/Users/m/.cezar/cockpit:/state:rw"]);
  assert.ok(!create.includes("--mount"));
  const text = JSON.stringify(create);
  assert.doesNotMatch(text, /handoff|data-key|\.cezar\/secrets|CEZ_HANDOFF_FILE|keychain/i);
  const envNames = create.filter((a, i) => create[i - 1] === "-e").map((a) => a.split("=")[0]);
  assert.deepEqual(envNames.filter((n) => /KEY|TOKEN|SECRET|PASSWORD/i.test(n)), ["CEZ_SECRETS_EXPORT"]);
});

test("the export one-shot has no network, no key and no secrets mount, and receives the store files on stdin", async () => {
  const r = rig();
  await r.run();
  const exp = r.calls.find((a) => a[0] === "run");
  assert.equal(exp[exp.indexOf("--network") + 1], "none");
  assert.ok(exp.includes("--read-only") && exp.includes("--rm"));
  const mounts = exp.filter((a, i) => exp[i - 1] === "-v");
  assert.deepEqual(mounts, ["/Users/m/.cezar/cockpit:/state:rw"]);
  assert.ok(!JSON.stringify(exp).includes(CIPHER));
  assert.ok(!exp.includes("--env") && !exp.includes("--env-file") && !exp.slice(0, exp.indexOf("--entrypoint")).includes("-e"));
  const input = JSON.parse(r.inputs[r.order.indexOf("export")]);
  assert.deepEqual(Object.keys(input), ["workspace.json"]);
});

test("a failed export refuses the launch before the proxy and the cockpit", async () => {
  const r = rig({ failOn: "run" });
  await assert.rejects(r.run(), /stale or missing export/);
  assert.ok(!r.order.includes("proxy-up"));
  assert.ok(!r.calls.some((a) => a[0] === "create"));
});

test("a bad image never reaches the export or the proxy", async () => {
  const r = rig({ label: "d".repeat(40) });
  await assert.rejects(r.run(), /sha label/);
  assert.ok(!r.order.includes("export") && !r.order.includes("proxy-up"));
});

test("a failure at start still removes the container and the proxy", async () => {
  const r = rig({ failOn: "start" });
  await assert.rejects(r.run(), /boom/);
  assert.ok(r.calls.some((a) => a[0] === "rm"));
  assert.equal(r.order.at(-1), "proxy-down");
});

test("a host bare request never touches docker", async () => {
  const calls = [];
  await assert.rejects(launch({ platform: "darwin", inSandbox: false, requested: "bare", docker: (a) => calls.push(a) }), /refusing a bare/);
  assert.equal(calls.length, 0);
  assert.deepEqual(await launch({ platform: "linux", inSandbox: true }), { mode: "bare" });
});
