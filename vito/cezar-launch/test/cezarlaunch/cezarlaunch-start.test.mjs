import { test } from "node:test";
import assert from "node:assert/strict";
import { startCockpit } from "../../src/cezarlaunch/cezarlaunch-start.mjs";
import { parseStart, startMain, requireRepoDir, loadProxyFile, run } from "../../src/cezarlaunch/cezarlaunch-startcli.mjs";
import { imageReply, answer } from "../dockerstub.mjs";
import { sourcesDigest } from "../../../cezar-image/src/cezarimage/cezarimage-sources.mjs";

const SHA = "d".repeat(40);

const startRules = (label) => [
  [(a) => a[0] === "image", (a) => imageReply(a, label)],
  [(a) => a[0] === "create", () => "cid\n"],
  [(a) => a[0] === "inspect" && a.at(-1) === "{{.Id}}", () => ""],
  [(a) => a[0] === "inspect", () => "true\n"],
];

const isSeed = (a) => a[0] === "run" && a[a.indexOf("--network") + 1] === "none" && a.some((x) => String(x).includes("seed.bundle"));

function tagOf(args) {
  if (args[0] === "image") return "image";
  if (isSeed(args)) return "seed";
  if (args[0] === "run") return args.some((x) => String(x).includes(":/probe")) ? "share" : args.includes("-i") ? "export" : "setup";
  return args[0] === "network" ? `net-${args[1]}` : args[0];
}

function rig({ label = SHA } = {}) {
  const order = [];
  const calls = [];
  const table = startRules(label);
  const docker = (args) => {
    calls.push(args);
    order.push(tagOf(args));
    return answer(table, args);
  };
  const git = (args) => { order.push(`git-${args[0]}`); if (args[0] === "remote") return "git@github.com:o/r.git\n"; return args[0] === "symbolic-ref" ? "main\n" : ""; };
  const fs = { existsSync: () => false, mkdirSync() {}, mkdtempSync: (p) => `${p}x`, rmSync() {}, writeFileSync() {}, readFileSync: () => "", readdirSync: () => [] };
  const withProxyCa = async (o, fn) => {
    order.push("proxy-up");
    try {
      return await fn({ network: "n", env: {}, sandboxMount: "/ca:/ca:ro", npmRoute: { env: { npm_config_registry: "http://p" } } });
    } finally { order.push("proxy-down"); }
  };
  const base = { repo: "/Users/m/proj", sha: SHA, home: "/Users/m", vitoRoot: "/root", docker, git, fs, withProxyCa, proxyOptions: {}, runId: "r1", argv: [], readdir: () => [], readFile: () => "", forbidden: [] };
  return { order, calls, base };
}

test("start runs the clone, then repo setup, then the cockpit, in that order", async () => {
  const r = rig();
  const res = await startCockpit(r.base);
  const seq = r.order.filter((o) => ["seed", "export", "proxy-up", "setup", "net-create", "create", "start", "net-connect", "attach"].includes(o));
  assert.deepEqual(seq, ["seed", "export", "proxy-up", "setup", "net-create", "create", "start", "create", "start", "net-connect", "attach"]);
  assert.equal(res.clone.dir, "/Users/m/cezar-work/proj/clone");
  const setup = r.calls.find((a) => a[0] === "run" && a.includes("--user") && a.includes("/Users/m/cezar-work/proj/clone:/work/proj:rw"));
  assert.ok(setup);
});

test("the cockpit gets the clone's git config from the host repo's GitHub identity, on an existing clone too", async () => {
  for (const exists of [false, true]) {
    const r = rig();
    r.base.fs.existsSync = () => exists;
    await startCockpit(r.base);
    const cockpit = r.calls.find((a) => a[0] === "create" && a.some((x) => String(x).startsWith("GIT_CONFIG_PARAMETERS=")));
    assert.ok(cockpit);
    const v = cockpit.find((x) => x.startsWith("GIT_CONFIG_PARAMETERS="));
    assert.ok(v.includes("'safe.directory'='/work/proj'") && v.includes("url.https://github.com/o/r.git.insteadOf"));
  }
});

test("a missing image refuses before any clone or git runs", async () => {
  const r = rig({ label: "other" });
  await assert.rejects(startCockpit(r.base), /sha label/);
  assert.deepEqual(r.order, ["image"]);
});

test("an existing clone is reused and setup still runs", async () => {
  const r = rig();
  r.base.fs.existsSync = () => true;
  const res = await startCockpit(r.base);
  assert.equal(res.clone.created, false);
  assert.ok(!r.order.includes("seed"));
  assert.ok(r.order.includes("setup"));
});

test("parseStart needs only the repo; sha, proxy file and grants are overrides", () => {
  assert.deepEqual(parseStart(["r", "--sha", SHA, "--proxy-options", "p.json", "--grant", "A"], { VITO_GRANTS: "B" }), { repo: "r", sha: SHA, proxyFile: "p.json", grants: ["B", "A"], web: false, tailnet: false, embed: undefined, systemOne: undefined, splash: undefined, search: undefined });
  assert.deepEqual(parseStart(["r"], { VITO_CEZAR_SHA: SHA, VITO_PROXY_OPTIONS: "p" }), { repo: "r", sha: SHA, proxyFile: "p", grants: [], web: false, tailnet: false, embed: undefined, systemOne: undefined, splash: undefined, search: undefined });
  assert.deepEqual(parseStart(["r"]), { repo: "r", sha: undefined, proxyFile: undefined, grants: [], web: false, tailnet: false, embed: undefined, systemOne: undefined, splash: undefined, search: undefined });
  assert.throws(() => parseStart([]), /usage/);
});

test("parseStart reads --web and VITO_WEB=1 and nothing else turns it on", () => {
  assert.equal(parseStart(["r", "--web"]).web, true);
  assert.equal(parseStart(["r"], { VITO_WEB: "1" }).web, true);
  for (const v of ["0", "", "true", undefined]) assert.equal(parseStart(["r"], { VITO_WEB: v }).web, false);
});

test("parseStart reads --tailnet and VITO_TAILNET=1 and nothing else turns it on", () => {
  assert.equal(parseStart(["r", "--tailnet"]).tailnet, true);
  assert.equal(parseStart(["r"], { VITO_TAILNET: "1" }).tailnet, true);
  for (const v of ["0", "", "true", undefined]) assert.equal(parseStart(["r"], { VITO_TAILNET: v }).tailnet, false);
});

test("startMain refuses inside a sandbox and wires the loaded proxy options", async () => {
  await assert.rejects(startMain({ argv: ["r"], platform: "linux", env: { SANDCASTLE_SANDBOX: "1" } }), /no docker/);
  const r = rig();
  let seen;
  const out = await startMain({
    argv: ["/Users/m/proj", "--sha", SHA, "--proxy-options", "p.json"], platform: "darwin", arch: "arm64", keyringResolves: () => true, env: {}, exists: () => false, isDir: () => true,
    fs: r.base.fs, home: "/Users/m", vitoRoot: "/root", docker: r.base.docker, git: r.base.git, now: () => 7,
    loadProxy: ({ file }) => { seen = file; return {}; }, withProxyCa: r.base.withProxyCa,
  });
  assert.ok(seen.endsWith("p.json"));
  assert.equal(out.clone.created, true);
  assert.ok(r.calls.some((a) => a.includes("vito-cezar-r7") || a.includes("--name")));
});

test("proxy options come from the file with grants parsed and docker injected", () => {
  const read = () => JSON.stringify({ image: "i", command: ["x"], logDir: "/l", grants: [{ name: "K", value: "v", hosts: ["api.example.com"], header: "authorization", scheme: "Bearer" }] });
  const o = loadProxyFile({ file: "f", docker: "D", read });
  assert.equal(o.image, "i");
  assert.equal(o.docker, "D");
  assert.equal(o.grants.length, 1);
  assert.throws(() => loadProxyFile({ file: "f", docker: "D", read: () => "{" }), /cannot read proxy options/);
});

test("startMain takes the lock, sweeps work leftovers, rebuilds a stale image and releases the lock", async () => {
  const r = rig();
  const order = [];
  const swept = [];
  const builds = [];
  const logs = [];
  let inspections = 0;
  const docker = (args) => {
    if (args[0] === "image" && String(args.at(-1)).startsWith("vito-cezar")) {
      if (String(args[3]).includes("sources")) return `${sourcesDigest()}\n`;
      inspections += 1;
      return inspections === 1 ? "" : `${SHA}\n`;
    }
    return r.base.docker(args);
  };
  const fs = { ...r.base.fs, existsSync: (p) => p === "/Users/m/cezar-work/proj", readdirSync: () => ["clone", ".seed-dead"], rmSync: (p) => swept.push(p) };
  const git = (args) => (args[0] === "-C" ? "" : r.base.git(args));
  const lock = () => { order.push("lock"); return () => order.push("unlock"); };
  await startMain({
    argv: ["/Users/m/proj", "--sha", SHA, "--proxy-options", "p.json"], platform: "darwin", arch: "arm64", keyringResolves: () => true, env: {}, exists: () => false, isDir: () => true,
    fs, home: "/Users/m", vitoRoot: "/root", docker, git, withProxyCa: r.base.withProxyCa, now: () => 3,
    loadProxy: () => ({}), lock, build: (d) => builds.push(d), log: (m) => logs.push(m),
  });
  assert.deepEqual(order, ["lock", "unlock"]);
  assert.equal(swept[0], "/Users/m/cezar-work/proj/.seed-dead");
  assert.deepEqual(builds, [{ tree: "/root/.scratch/cezar", sha: SHA, tag: `vito-cezar:${SHA.slice(0, 12)}` }]);
  assert.ok(logs.some((line) => line.includes(`absent -> ${SHA}; building`)));
});

test("startMain refuses a dirty fork before touching docker and still releases the lock", async () => {
  const r = rig();
  const order = [];
  const dockerCalls = [];
  const docker = (args) => { dockerCalls.push(args); return r.base.docker(args); };
  const git = (args) => (args.includes("status") ? " M vito/x.mjs\n" : r.base.git(args));
  const lock = () => { order.push("lock"); return () => order.push("unlock"); };
  await assert.rejects(startMain({
    argv: ["/Users/m/proj", "--sha", SHA], platform: "darwin", arch: "arm64", keyringResolves: () => true, env: {}, exists: () => false, isDir: () => true,
    fs: r.base.fs, home: "/Users/m", vitoRoot: "/root", docker, git, withProxyCa: r.base.withProxyCa,
    loadProxy: () => ({}), lock, log: () => {},
  }), /refusing a dirty fork tree \/root\/.scratch\/cezar/);
  assert.deepEqual(order, ["lock", "unlock"]);
  assert.deepEqual(dockerCalls, []);
});

test("startMain refuses a nonexistent repo path before any docker or lock work, naming the resolved path and '.'", async () => {
  const r = rig();
  const dockerCalls = [];
  let locked = false;
  await assert.rejects(startMain({
    argv: ["no-such-repo-dir"], platform: "darwin", arch: "arm64", keyringResolves: () => true, env: {}, exists: () => false, isDir: () => false,
    fs: r.base.fs, home: "/Users/m", vitoRoot: "/root", docker: (a) => { dockerCalls.push(a); return ""; }, git: r.base.git,
    lock: () => { locked = true; return () => {}; }, log: () => {},
  }), (err) => err.message.includes(`${process.cwd()}/no-such-repo-dir`) && err.message.includes('"."'));
  assert.deepEqual(dockerCalls, []);
  assert.equal(locked, false);
});

test("an existing repo without a readable or GitHub origin starts and logs one notice; a GitHub origin logs none", async () => {
  const cases = [
    [() => { throw Object.assign(new Error("no such remote 'origin'"), { status: 2 }); }, /no GitHub origin.*cannot read origin.*no such remote/],
    [() => "/srv/local.git\n", /no GitHub origin.*not a GitHub URL/],
  ];
  for (const [remote, expect] of cases) {
    const r = rig();
    const logs = [];
    const git = (args) => (args[0] === "remote" ? remote() : r.base.git(args));
    const res = await startCockpit({ ...r.base, git, log: (m) => logs.push(m) });
    assert.ok(res.out !== undefined);
    assert.equal(logs.length, 1);
    assert.match(logs[0], expect);
  }
  const r = rig();
  const logs = [];
  await startCockpit({ ...r.base, log: (m) => logs.push(m) });
  assert.deepEqual(logs, []);
});

test("the default directory check accepts a real directory and refuses a missing one", () => {
  assert.equal(requireRepoDir({ repo: "." }), process.cwd());
  assert.throws(() => requireRepoDir({ repo: "definitely-missing-dir-1118" }), /not an existing directory/);
});

test("a reserved repo name is refused before any docker or git call", async () => {
  const r = rig();
  await assert.rejects(startCockpit({ ...r.base, repo: "/Users/m/work" }), /reserved/);
  assert.equal(r.calls.length, 0);
});

test("a quiet docker call carries the daemon's stderr in its error so the network retry can match it", () => {
  const probe = ["-e", "console.error('Error response from daemon: network n has active endpoints');process.exit(1)"];
  assert.throws(() => run("node")(probe, { quiet: true }), /active endpoints/);
});
