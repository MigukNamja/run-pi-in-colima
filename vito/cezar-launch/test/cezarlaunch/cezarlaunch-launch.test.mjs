import { test } from "node:test";
import assert from "node:assert/strict";
import { launch } from "../../src/cezarlaunch/cezarlaunch-launch.mjs";
import { mkdtempSync, mkdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { imageReply, is, inspects, answer } from "../dockerstub.mjs";

const SHA = "c".repeat(40);
const CIPHER = "ciphertext-body-xyz";

function rules(o) {
  return [
    [(a) => a[0] === "image", (a) => imageReply(a, o.label)],
    [(a) => a[0] === "ps", () => o.leftovers],
    [(a) => is(a, "network", "ls"), () => o.nets],
    [(a) => a[0] === "create", () => "cid\n"],
    [(a) => a[0] === "logs", () => "entry: refusing to start\n"],
    [(a) => inspects(a, "State.Running"), () => o.running],
    [(a) => inspects(a, "publish-start"), () => `${o.started}\n`],
    [(a) => is(a, "network", "inspect"), () => `${o.members}\n`],
  ];
}

const isProbe = (a) => a.some((x) => String(x).includes(":/probe"));

const orderTag = (args, probe) => (args[0] !== "run" ? args[0] : probe ? "share" : "export");

function failure(o, args, probe) {
  if (args[0] === o.failOn && !probe) throw new Error("boom");
  if (o.failShare && probe) throw new Error("not found");
  if (o.failOnConnect && is(args, "network", "connect")) throw new Error("connect-boom");
}

function rig(opts = {}) {
  const o = { label: SHA, running: "true\n", leftovers: "", nets: "", started: "0", members: "0", ...opts };
  const table = rules(o);
  const calls = [];
  const inputs = [];
  const order = [];
  const docker = (args, extra = {}) => {
    calls.push(args);
    inputs.push(extra.input);
    const probe = isProbe(args);
    order.push(orderTag(args, probe));
    if (args[0] === "attach" && o.onAttach) o.onAttach();
    failure(o, args, probe);
    return answer(table, args);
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
  const run = (extra = {}) => launch({ platform: "darwin", inSandbox: false, sha: SHA, argv: [], runId: "r1", docker, withProxyCa, proxyOptions: {}, home: "/Users/m", fs: { mkdirSync() {}, writeFileSync() {}, rmSync() {} }, readdir, readFile, ...extra });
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

const publishes = (args) => args.flatMap((a, i) => (a === "-p" || a === "--publish" || a === "-P" || a.startsWith("--publish=") ? [args[i + 1] ?? a] : []));

test("the cockpit publishes nothing on its own: an --internal network drops its port", async () => {
  const r = rig();
  await r.run();
  const cockpit = r.calls.find((a) => a[0] === "create" && a.includes("vito-cezar-r1"));
  assert.deepEqual(publishes(cockpit), []);
  assert.equal(cockpit[cockpit.indexOf("--network") + 1], "vito-net-r1");
});

test("the publish forwarder is the only published port and it is the Mac's loopback", async () => {
  const r = rig();
  await r.run();
  const publish = r.calls.find((a) => a[0] === "create" && a.includes("vito-cezar-pub-r1"));
  assert.deepEqual(publishes(publish), ["127.0.0.1:4321:4321"]);
  assert.equal(publish[publish.indexOf("--network") + 1], "vito-pub-r1");
  assert.equal(publish[publish.indexOf("--entrypoint") + 1], "node");
  assert.ok(publish.includes("--listen") && publish.includes("0.0.0.0"));
  assert.equal(publish[publish.indexOf("--target") + 1], "vito-cezar-r1:4321");
  assert.ok(publish.includes("--init"));
  assert.equal(publish[publish.indexOf("--label") + 1], "runpi.vito-launch.publish=r1");
  assert.deepEqual(r.calls.flatMap((a) => publishes(a)), ["127.0.0.1:4321:4321"]);
});

test("the forwarder joins the run network only after it starts, and the cockpit is attached last", async () => {
  const r = rig();
  await r.run();
  const startPub = r.calls.findIndex((a) => a[0] === "start" && a[1] === "vito-cezar-pub-r1");
  const connect = r.calls.findIndex((a) => a[0] === "network" && a[1] === "connect");
  const attach = r.calls.findIndex((a) => a[0] === "attach");
  assert.ok(startPub > -1 && connect > startPub && attach > connect);
  assert.deepEqual(r.calls[connect], ["network", "connect", "vito-net-r1", "vito-cezar-pub-r1"]);
});

test("the export runs after the image check and before the proxy and the cockpit, on every launch", async () => {
  const r = rig();
  await r.run();
  await r.run();
  const first = r.order.slice(0, r.order.indexOf("proxy-down") + 1);
  assert.deepEqual(first.slice(0, 5), ["image", "image", "share", "export", "proxy-up"]);
  assert.ok(first.indexOf("export") < first.indexOf("create"));
  assert.equal(r.order.filter((o) => o === "export").length, 2);
  assert.equal(r.order.filter((o) => o === "create").length, 4);
});

test("the cockpit has no key, handoff dir or secrets mount by any channel", async () => {
  const r = rig();
  await r.run();
  const create = r.calls.find((a) => a[0] === "create");
  const mounts = create.flatMap((a, i) => (create[i - 1] === "-v" || create[i - 1] === "--mount" ? [a] : []));
  assert.deepEqual(mounts, ["/tmp/ca:/ca:ro", "/Users/m/.cezar/cockpit:/state:rw", "/Users/m/.cezar/repos:/repos:rw"]);
  assert.ok(!create.includes("--mount"));
  const text = JSON.stringify(create);
  assert.doesNotMatch(text, /handoff|data-key|\.cezar\/secrets|CEZ_HANDOFF_FILE|keychain/i);
  const envNames = create.filter((a, i) => create[i - 1] === "-e").map((a) => a.split("=")[0]);
  assert.deepEqual(envNames.filter((n) => /KEY|TOKEN|SECRET|PASSWORD/i.test(n)), ["CEZ_SECRETS_EXPORT"]);
});

test("the export one-shot has no network, no key and no secrets mount, and receives the store files on stdin", async () => {
  const r = rig();
  await r.run();
  const exp = r.calls.find((a) => a[0] === "run" && !isProbe(a));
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

test("a failure at start still removes the container, the publish network and the proxy", async () => {
  const r = rig({ failOn: "start" });
  await assert.rejects(r.run(), /boom/);
  assert.ok(r.calls.some((a) => a[0] === "rm"));
  assert.ok(r.calls.some((a) => a[0] === "network" && a[1] === "rm"));
  assert.equal(r.order.at(-1), "proxy-down");
});

test("a stopped publish container past the reaper's age is swept, and an empty labelled network with it", async () => {
  const r = rig({ leftovers: "dead1|exited\ndead2|exited\n", nets: "vito-pub-old\nvito-pub-r1\n" });
  await r.run();
  const swept = r.calls.slice(0, r.calls.findIndex((a) => a[0] === "network" && a[1] === "create"));
  assert.deepEqual(swept.filter((a) => a[0] === "rm" && a[1] === "-f" && a[2] !== "vito-cezar-r1" && a[2] !== "vito-cezar-pub-r1"), [["rm", "-f", "dead1"], ["rm", "-f", "dead2"]]);
  assert.deepEqual(swept.filter((a) => a[0] === "network" && a[1] === "rm"), [["network", "rm", "vito-pub-old"]]);
  assert.ok(r.calls.some((a) => a[0] === "network" && a[1] === "create" && a.includes("runpi.vito-launch.publish=r1")));
});

test("a live publish container from another launch is never swept: the start refuses and names the command", async () => {
  const r = rig({ leftovers: "alive1|running\nalive2|running\n" });
  await assert.rejects(r.run(), /still held by alive1, alive2.*docker rm -f alive1 alive2/);
  assert.ok(!r.calls.some((a) => a[0] === "rm" && a[1] === "-f" && a[2] === "alive1"));
  assert.ok(!r.calls.some((a) => a[0] === "create"));
  assert.ok(!r.calls.some((a) => a[0] === "network" && a[1] === "create"));
});

test("a young stopped publish container is left for a later reap, not removed mid-sequence", async () => {
  const r = rig({ leftovers: "young|exited\n", started: String(Date.now()) });
  await r.run();
  assert.ok(!r.calls.some((a) => a[0] === "rm" && a[1] === "-f" && a[2] === "young"));
  assert.ok(r.calls.some((a) => a[0] === "attach"));
});

test("a publish container that dies on a stale image refuses the launch and names the rebuild", async () => {
  const r = rig({ running: "false\n" });
  await assert.rejects(r.run(), /is not running.*rebuild/);
  assert.ok(!r.calls.some((a) => a[0] === "network" && a[1] === "connect"));
  assert.ok(r.calls.some((a) => a[0] === "rm" && a.includes("vito-cezar-pub-r1")));
  assert.ok(r.calls.some((a) => a[0] === "rm" && a.includes("cid")));
  assert.ok(r.calls.some((a) => a[0] === "network" && a[1] === "rm"));
});

test("a failing network connect removes the cockpit, the publish container and the network", async () => {
  const r = rig({ failOnConnect: true });
  await assert.rejects(r.run(), /connect-boom/);
  assert.ok(r.calls.some((a) => a[0] === "rm" && a.includes("cid")));
  assert.ok(r.calls.some((a) => a[0] === "rm" && a.includes("vito-cezar-pub-r1")));
  assert.ok(r.calls.some((a) => a[0] === "network" && a[1] === "rm"));
  assert.equal(r.order.at(-1), "proxy-down");
});

test("a host bare request never touches docker", async () => {
  const calls = [];
  await assert.rejects(launch({ platform: "darwin", inSandbox: false, requested: "bare", docker: (a) => calls.push(a) }), /refusing a bare/);
  assert.equal(calls.length, 0);
  assert.deepEqual(await launch({ platform: "linux", inSandbox: true }), { mode: "bare" });
});

test("a cockpit that stops before attach reports its own last log lines", async () => {
  const r = rig({ failOn: "attach" });
  await assert.rejects(r.run(), /the cockpit vito-cezar-r1 stopped: boom/);
  assert.ok(r.order.includes("logs"));
});

test("an interrupt while attached removes the cockpit and the publish container", async () => {
  let seen;
  const r = rig({ onAttach: () => { process.emit("SIGINT"); seen = r.calls.filter((a) => is(a, "rm", "-f")).map((a) => a[2]); } });
  await r.run();
  assert.deepEqual(seen, ["vito-cezar-r1", "vito-cezar-pub-r1"]);
});

test("a hangup or terminate while attached removes both containers too", async () => {
  for (const sig of ["SIGHUP", "SIGTERM"]) {
    let seen;
    const r = rig({ onAttach: () => { process.emit(sig); seen = r.calls.filter((a) => is(a, "rm", "-f")).map((a) => a[2]); } });
    await r.run();
    assert.deepEqual(seen, ["vito-cezar-r1", "vito-cezar-pub-r1"], sig);
  }
});

test("an async attach is awaited while a signal arrives mid-attach", async () => {
  let seen;
  const r = rig();
  const attach = async () => { await new Promise((ok) => setImmediate(ok)); process.emit("SIGHUP"); seen = r.calls.filter((a) => is(a, "rm", "-f")).length; return "done"; };
  const res = await r.run({ attach });
  assert.equal(seen, 2);
  assert.equal(res.out, "done");
});

test("a signal removes the containers before the proxy's own handler takes the run network down", async () => {
  const r = rig({ onAttach: () => process.emit("SIGTERM") });
  const withProxyCa = async (opts, fn) => {
    const onTerm = () => r.order.push("proxy-handler");
    process.on("SIGTERM", onTerm);
    try {
      return await fn({ network: "vito-net-r1", env: {}, sandboxMount: "/tmp/ca:/ca:ro" });
    } finally {
      process.removeListener("SIGTERM", onTerm);
    }
  };
  const before = process.listenerCount("SIGTERM");
  await r.run({ withProxyCa });
  const rmAt = r.order.indexOf("rm");
  assert.ok(rmAt >= 0 && rmAt < r.order.indexOf("proxy-handler"), r.order.join(","));
  assert.equal(process.listenerCount("SIGTERM"), before);
});

test("a signal while attached removes only the publish network, never the run network", async () => {
  for (const sig of ["SIGINT", "SIGHUP", "SIGTERM"]) {
    let seen;
    const r = rig({ onAttach: () => { process.emit(sig); seen = r.calls.filter((a) => is(a, "network", "rm")).map((a) => a[2]); } });
    await r.run();
    assert.deepEqual(seen, ["vito-pub-r1"], sig);
  }
});

test("an unshared repos dir refuses the launch with the colima fix, before the export and the proxy", async () => {
  const r = rig({ failShare: true });
  await assert.rejects(r.run(), /colima\.yaml.*colima restart/);
  assert.ok(!r.order.includes("export"));
  assert.ok(!r.order.includes("proxy-up"));
});

test("the share probe bind-mounts every shared folder read-only in one run and looks for a host-written sentinel it then removes", async () => {
  const written = [];
  const removed = [];
  const r = rig();
  await r.run({ fs: { mkdirSync() {}, writeFileSync: (p) => written.push(p), rmSync: (p) => removed.push(p) } });
  const probes = r.calls.filter(isProbe);
  assert.equal(probes.length, 1);
  assert.ok(probes[0].includes("/Users/m/.cezar/repos:/probe0:ro"));
  assert.ok(probes[0].includes(`test -f /probe0/${written[0].split("/").pop()}`));
  assert.deepEqual(removed, written);
});

test("a host scratch folder joins the cockpit's mounts and the share probe, and an absent one joins neither", async () => {
  const home = mkdtempSync(join(tmpdir(), "cez-home-"));
  const scratch = join(home, ".cezar", "scratch");
  const r = rig();
  await r.run({ home });
  const absent = r.calls.find((a) => a[0] === "create");
  const binds = (args) => args.flatMap((a, i) => (args[i - 1] === "-v" ? [a] : []));
  assert.ok(!binds(absent).some((v) => v.includes("/scratch")));
  assert.ok(!r.calls.filter(isProbe).flatMap(binds).some((v) => v.includes("/scratch")));
  mkdirSync(scratch, { recursive: true });
  const second = rig();
  await second.run({ home });
  const cockpit = second.calls.find((a) => a[0] === "create");
  assert.ok(binds(cockpit).includes(`${scratch}:/scratch:rw`));
  assert.ok(second.calls.filter(isProbe).at(-1).includes(`${scratch}:/probe1:ro`));
  rmSync(home, { recursive: true, force: true });
});
