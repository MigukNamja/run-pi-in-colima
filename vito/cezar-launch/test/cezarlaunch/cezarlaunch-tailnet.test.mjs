import { test } from "node:test";
import assert from "node:assert/strict";
import { launchCockpit } from "../../src/cezarlaunch/cezarlaunch-launch.mjs";
import { imageReply, is, inspects, answer } from "../dockerstub.mjs";

const SHA = "c".repeat(40);
const CIPHER = "ciphertext-body-xyz";

function rules() {
  return [
    [(a) => a[0] === "image", (a) => imageReply(a, SHA)],
    [(a) => a[0] === "ps", () => ""],
    [(a) => is(a, "network", "ls"), () => ""],
    [(a) => a[0] === "create", () => "cid\n"],
    [(a) => inspects(a, "State.Running"), () => "true\n"],
    [(a) => inspects(a, "publish-start"), () => "0\n"],
    [(a) => is(a, "network", "inspect"), () => "0\n"],
  ];
}

function rig() {
  const calls = [];
  const inputs = [];
  const table = rules();
  const docker = (args, extra = {}) => {
    calls.push(args);
    inputs.push(extra.input);
    return answer(table, args);
  };
  const withProxyCa = async (opts, fn) => fn({ network: "vito-net-r1", env: { HTTPS_PROXY: "http://vitoproxy:3128", NODE_EXTRA_CA_CERTS: "/ca/ca.crt" }, sandboxMount: "/tmp/ca:/ca:ro" });
  const run = (extra = {}) => launchCockpit({ platform: "darwin", inSandbox: false, sha: SHA, argv: [], runId: "r1", docker, withProxyCa, proxyOptions: {}, home: "/Users/m", fs: { mkdirSync() {}, writeFileSync() {}, rmSync() {} }, readdir: () => ["workspace.json", ".keychain-account"], readFile: () => CIPHER, ...extra });
  return { calls, inputs, run };
}

const publishes = (args) => args.flatMap((a, i) => (a === "-p" || a === "--publish" || a === "-P" || a.startsWith("--publish=") ? [args[i + 1] ?? a] : []));

test("tailnet renders CEZ_HOSTED, CEZ_REMOTE and CEZ_TERMINAL into the cockpit and never an agent-account flag", async () => {
  const r = rig();
  await r.run({ tailnet: true });
  const create = r.calls.find((a) => a[0] === "create" && a.includes("vito-cezar-r1"));
  assert.ok(create.includes("CEZ_HOSTED=1"));
  assert.ok(create.includes("CEZ_REMOTE=1"));
  assert.ok(create.includes("CEZ_TERMINAL=1"));
  assert.ok(!JSON.stringify(create).includes("CEZ_REMOTE_AGENT_ACCOUNTS"));
  assert.deepEqual(r.calls.flatMap((a) => publishes(a)), ["127.0.0.1:4321:4321"]);
});

test("a plain launch renders neither hosted-mode variable", async () => {
  const r = rig();
  await r.run();
  const create = r.calls.find((a) => a[0] === "create" && a.includes("vito-cezar-r1"));
  assert.ok(!create.includes("CEZ_HOSTED=1") && !create.includes("CEZ_REMOTE=1") && !create.includes("CEZ_TERMINAL=1"));
  assert.ok(!JSON.stringify(create).includes("CEZ_REMOTE_AGENT_ACCOUNTS"));
});
