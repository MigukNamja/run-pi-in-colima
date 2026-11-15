import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { guardHookPath } from "../.github/scripts/suite-guard.mjs";
import { CANARY_STEP, canaryArgv, canaryRefusalLine, runCanary } from "../.github/scripts/egress-deny.mjs";

const runFixture = (name, source, envExtra = {}) => {
  const dir = mkdtempSync(join(tmpdir(), "noegress-"));
  try {
    const file = join(dir, name);
    writeFileSync(file, source);
    const env = { ...process.env, ...envExtra };
    delete env.NODE_OPTIONS;
    env.NODE_OPTIONS = `--require ${guardHookPath()}`;
    const started = Date.now();
    const r = spawnSync(process.execPath, [file], { encoding: "utf8", timeout: 20000, env });
    return { status: r.status, signal: r.signal, stdout: r.stdout ?? "", stderr: r.stderr ?? "", elapsedMs: Date.now() - started };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
};

const PUBLIC_DIAL_FIXTURE = `
"use strict";
const net = require("node:net");
const tls = require("node:tls");
const dns = require("node:dns");
const http = require("node:http");
const https = require("node:https");
const dgram = require("node:dgram");
const lines = [];
const attempt = (label, fn) => {
  try { fn(); lines.push(label + " ALLOWED"); }
  catch (err) { lines.push(label + " " + (err.code ?? "NO-CODE") + " :: " + err.message); }
};
attempt("net-connect-ip", () => net.connect(80, "192.0.2.1"));
attempt("net-connect-object", () => net.createConnection({ host: "192.0.2.1", port: 80 }));
attempt("tls-connect", () => tls.connect({ host: "192.0.2.1", port: 443 }));
attempt("http-get-url", () => http.get("http://192.0.2.1/"));
attempt("http-get-host-port", () => http.get({ host: "192.0.2.1:80", path: "/" }));
attempt("https-get-url", () => https.get("https://192.0.2.1/"));
attempt("dns-lookup", () => dns.lookup("example.com"));
attempt("dns-resolve4", () => dns.resolve4("example.com"));
attempt("dns-promises-resolve", () => dns.promises.resolve4("example.com"));
attempt("fetch-url", () => fetch("http://example.com/"));
attempt("fetch-request-object", () => fetch(new Request("http://example.com/")));
const udp = dgram.createSocket("udp4");
attempt("dgram-send", () => udp.send(Buffer.from("x"), 53, "192.0.2.1"));
udp.close();
process.stdout.write(lines.join("\\n") + "\\n");
`;

const LOOPBACK_FIXTURE = `
"use strict";
const net = require("node:net");
const dns = require("node:dns");
const http = require("node:http");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const listenPort = (server, options) => new Promise((resolve, reject) => {
  server.once("error", reject);
  server.listen(options, () => resolve(server.address().port));
});
const rawServer = (handler) => net.createServer((c) => { c.on("error", () => {}); handler(c); });
const httpHello = (c) => c.end("HTTP/1.1 200 OK\\r\\nContent-Length: 2\\r\\n\\r\\nhi");
const dial = (options) => new Promise((resolve, reject) => {
  const s = net.connect(options);
  s.once("connect", () => { s.destroy(); resolve(); });
  s.once("error", reject);
});
const main = async () => {
  const results = [];
  const step = async (label, fn) => {
    try { await fn(); results.push(label + " ok"); }
    catch (err) { results.push(label + " FAILED " + (err.code ?? err.message)); }
  };
  const tcpServer = rawServer(httpHello);
  const port = await listenPort(tcpServer, { port: 0, host: "127.0.0.1" });
  const tcpServer6 = rawServer(httpHello);
  await listenPort(tcpServer6, { port, host: "::1" });
  await step("tcp-127", () => dial({ port, host: "127.0.0.1" }));
  await step("tcp-ipv6", async () => {
    const s6 = rawServer(httpHello);
    const p6 = await listenPort(s6, { port: 0, host: "::1" });
    try { await dial({ port: p6, host: "::1" }); } finally { s6.close(); }
  });
  await step("tcp-localhost-name", () => dial({ port, host: "localhost" }));
  await step("http-loopback", () => new Promise((resolve, reject) => {
    http.get("http://127.0.0.1:" + port + "/", (res) => { res.resume(); res.once("end", resolve); }).once("error", reject);
  }));
  await step("fetch-loopback", async () => {
    const res = await fetch("http://localhost:" + port + "/");
    await res.arrayBuffer();
  });
  await step("dns-lookup-localhost", () => new Promise((resolve, reject) => {
    dns.lookup("localhost", (err, address) => (err ? reject(err) : resolve(address)));
  }));
  await step("unix-socket", async () => {
    const sockPath = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "egsock-")), "guard.sock");
    const u = rawServer(httpHello);
    await new Promise((resolve, reject) => { u.once("error", reject); u.listen(sockPath, resolve); });
    try { await dial({ path: sockPath }); } finally { u.close(); fs.rmSync(path.dirname(sockPath), { recursive: true, force: true }); }
  });
  tcpServer.close();
  tcpServer6.close();
  process.stdout.write(results.join("\\n") + "\\n");
};
main().catch((err) => { process.stderr.write(String(err) + "\\n"); process.exit(1); });
`;
test("the egress guard names the host and the remedy when a dial leaves loopback", () => {
  const r = runFixture("public.cjs", PUBLIC_DIAL_FIXTURE);
  assert.equal(r.status, 0, `fixture exited ${r.status}: ${r.stderr}`);
  for (const label of ["net-connect-ip", "net-connect-object", "tls-connect", "http-get-url", "http-get-host-port", "https-get-url", "dns-lookup", "dns-resolve4", "dns-promises-resolve", "fetch-url", "fetch-request-object", "dgram-send"]) {
    const line = r.stdout.split("\n").find((l) => l.startsWith(`${label} `));
    assert.ok(line, `${label} produced no result line`);
    assert.match(line, /ERR_TEST_EGRESS_DENIED/, `${label} must be refused by code: ${line}`);
  }
  assert.match(r.stdout, /net-connect-ip ERR_TEST_EGRESS_DENIED :: .*192\.0\.2\.1/, "the refusal must name the host");
  assert.match(r.stdout, /RPI_TEST_EGRESS=1/, "the refusal must name the opt-in remedy");
  assert.match(r.stdout, /127\.0\.0\.1/, "the refusal must name the loopback remedy");
  assert.ok(r.elapsedMs < 15000, `refusals must be immediate, took ${r.elapsedMs}ms`);
});

test("loopback dials, unix sockets and localhost resolution pass the guard", () => {
  const r = runFixture("loopback.cjs", LOOPBACK_FIXTURE);
  assert.equal(r.status, 0, `fixture exited ${r.status}: ${r.stderr}`);
  for (const label of ["tcp-127", "tcp-ipv6", "http-loopback", "fetch-loopback", "dns-lookup-localhost", "unix-socket"]) {
    const line = r.stdout.split("\n").find((l) => l.startsWith(`${label} `));
    assert.ok(line, `${label} produced no result line`);
    assert.match(line, / ok$/, `${label} must pass: ${line}`);
  }
  assert.doesNotMatch(r.stdout, /ERR_TEST_EGRESS_DENIED/);
});

test("a name that is not loopback is refused before resolution, whatever it resolves to", () => {
  const r = runFixture("stubdns.cjs", `
"use strict";
const net = require("node:net");
const dns = require("node:dns");
const lines = [];
const attempt = (label, fn) => {
  try { fn(); lines.push(label + " ALLOWED"); }
  catch (err) { lines.push(label + " " + (err.code ?? "NO-CODE") + " :: " + err.message); }
};
attempt("connect-by-name", () => net.connect({ host: "example.invalid", port: 80 }));
attempt("lookup-by-name", () => dns.lookup("example.invalid"));
process.stdout.write(lines.join("\\n") + "\\n");
`);
  assert.equal(r.status, 0, `fixture exited ${r.status}: ${r.stderr}`);
  for (const label of ["connect-by-name", "lookup-by-name"]) {
    const line = r.stdout.split("\n").find((l) => l.startsWith(`${label} `));
    assert.ok(line, `${label} produced no result line`);
    assert.match(line, /ERR_TEST_EGRESS_DENIED/, `${label} must be refused: ${line}`);
    assert.match(line, /example\.invalid/, `${label} must name the host: ${line}`);
  }
});

test("RPI_TEST_EGRESS=1 disarms the guard so a marked integration dial runs", () => {
  const r = runFixture(
    "optin.cjs",
    `
"use strict";
const net = require("node:net");
let outcome;
try {
  const s = net.connect(80, "192.0.2.1");
  outcome = new Promise((resolve) => {
    s.once("connect", () => resolve("CONNECTED"));
    s.once("error", (e) => resolve(e.code ?? "ERR"));
    s.setTimeout(2500, () => resolve("STILL-WAITING"));
  });
} catch (err) {
  outcome = Promise.resolve("SYNC " + (err.code ?? err.message));
}
outcome.then((code) => { process.stdout.write("OUTCOME " + code + "\\n"); process.exit(0); });
`,
    { RPI_TEST_EGRESS: "1" },
  );
  assert.equal(r.status, 0, `fixture exited ${r.status}: ${r.stderr}`);
  const line = r.stdout.split("\n").find((l) => l.startsWith("OUTCOME "));
  assert.ok(line, "the opt-in fixture produced no outcome");
  assert.doesNotMatch(line, /ERR_TEST_EGRESS_DENIED/, `the opt-in must not be refused by the guard: ${line}`);
});

const denyModuleUrl = new URL("../.github/scripts/egress-deny.mjs", import.meta.url);
const { denyPlan, planForTree, wrapArgv, wrapCommandString, unavailableLine, bannerLine, rungLine, denyChildEnv, servedShadows, containerBinaryPath, droppedKeysLine, FORWARDED_ENV, CONTAINER_ALIAS, containerOwnerPid, ownerAlive, reapableNames, reaperOk } =
  await import(denyModuleUrl.href);

function fakeDeps(handlers) {
  return {
    spawnSync: (cmd, args, opts = {}) => {
      for (const h of handlers) {
        const r = h(cmd, args, opts);
        if (r) return r;
      }
      return { status: 0, stdout: "", stderr: "" };
    },
  };
}

const unshareOk = (cmd, args) => (cmd === "unshare" && args[0] === "-n" ? { status: 0, stdout: "", stderr: "" } : null);
const unshareEperm = (cmd, args) =>
  cmd === "unshare" && args[0] === "-n" ? { status: 1, stdout: "", stderr: "unshare: unshare failed: Operation not permitted" } : null;
const dockerOk = (cmd, args) => (cmd === "docker" && args[0] === "version" ? { status: 0, stdout: "27.3.1", stderr: "" } : null);
const dockerEnoent = (cmd) => (cmd === "docker" ? { error: { code: "ENOENT", message: "spawnSync docker ENOENT" }, status: null } : null);
const imageOk = (cmd, args) => (cmd === "docker" && args[0] === "image" ? { status: 0, stdout: "[]", stderr: "" } : null);
const imageMissing = (cmd, args) => (cmd === "docker" && args[0] === "image" ? { status: 1, stdout: "", stderr: "no such image" } : null);
const gitTop = (cmd) => (cmd === "git" ? { status: 0, stdout: "/tmp/repo\n", stderr: "" } : null);

test("#568: the plan ladder — the marker short-circuits before any probe, the opt-out disarms without one", () => {
  const marker = denyPlan({ RPI_EGRESS_DENIED_NS: "docker" }, fakeDeps([unshareEperm, dockerEnoent]));
  assert.equal(marker.mode, "marker");
  assert.equal(marker.mechanism, "docker");
  const optout = denyPlan({ RPI_TEST_EGRESS: "1" }, fakeDeps([unshareEperm, dockerEnoent]));
  assert.equal(optout.mode, "optout");
});

test("#568: the plan ladder — unshare wins when the namespace probe brings loopback up, docker when it cannot", () => {
  const unshare = denyPlan({}, fakeDeps([unshareOk, dockerEnoent]));
  assert.equal(unshare.mode, "unshare");
  assert.equal(unshare.mechanism, "unshare");
  const docker = denyPlan({ PWD: "/tmp/repo" }, fakeDeps([unshareEperm, dockerOk, imageOk, gitTop]));
  assert.equal(docker.mode, "docker");
  assert.equal(docker.mechanism, "docker");
  assert.equal(docker.image, "sandcastle:run-pi-in-colima-afk", "the afk image is preferred when present");
});

test("#568: the plan ladder — no mechanism is 'none' naming every probe that failed, and the landing refuses on it", () => {
  const none = denyPlan({}, fakeDeps([unshareEperm, dockerEnoent]));
  assert.equal(none.mode, "none");
  assert.match(unavailableLine(none), /UNAVAILABLE/);
  assert.match(unavailableLine(none), /unshare: exited 1/);
  assert.match(unavailableLine(none), /docker: ENOENT/);
  const noImage = denyPlan({ PWD: "/tmp/repo" }, fakeDeps([unshareEperm, dockerOk, imageMissing, gitTop]));
  assert.equal(noImage.mode, "none");
  assert.match(noImage.probe.image, /none of sandcastle:run-pi-in-colima-afk, sandcastle:run-pi-in-colima is present locally/);
});

test("#568: the docker wrap mounts the tree at /home/agent/workspace, shadows the servedBy copies, drops secrets, forces the marker", () => {
  const plan = {
    mode: "docker",
    mechanism: "docker",
    image: "sandcastle:run-pi-in-colima-afk",
    root: "/Users/host/repo",
    cwd: "/Users/host/repo/tmp/wt",
    aliasMount: true,
    workdir: "/home/agent/workspace",
    extraMount: "/Users/host/repo-parent",
    shadows: ["vito/front-end/node_modules"],
    containerName: "sandcastle-egress-9-ab",
    probe: {},
  };
  const argv = wrapArgv([process.execPath, "--test", "a.test.mjs"], plan, {
    HOME: "/Users/host",
    GH_TOKEN: "sekret",
    MY_API_KEY: "k",
    NODE_OPTIONS: "--require /Users/host/repo/.github/scripts/suite-guard.mjs",
    CI: "1",
  });
  assert.equal(argv[0], "docker");
  assert.equal(argv[argv.indexOf("--network") + 1], "none");
  assert.equal(argv[argv.indexOf("--user") + 1], `${process.getuid()}:${process.getgid()}`);
  assert.equal(argv[argv.indexOf("--name") + 1], "sandcastle-egress-9-ab");
  assert.equal(argv[argv.indexOf("--entrypoint") + 1], "/usr/bin/env");
  const envFlags = argv.filter((a, i) => i > 0 && argv[i - 1] === "-e");
  assert.deepEqual(envFlags.slice(0, 4), ["HOME=/tmp", "TMPDIR=/tmp", "LANG=C.UTF-8", "LC_ALL=C.UTF-8"]);
  assert.ok(envFlags.includes("RPI_EGRESS_DENIED_NS=docker"));
  assert.ok(
    envFlags.includes("GIT_CONFIG_VALUE_0=/Users/host/repo") && envFlags.includes("GIT_CONFIG_VALUE_1=/Users/host/repo-parent"),
    "git is told the mounted trees are safe, since a Colima mount can present them under another owner",
  );
  const flags = argv.join(" ");
  assert.match(flags, /-e NODE_OPTIONS=--require \/Users\/host\/repo\/\.github\/scripts\/suite-guard\.mjs/);
  assert.doesNotMatch(flags, /sekret/);
  assert.doesNotMatch(flags, /MY_API_KEY/);
  assert.match(flags, /-v \/Users\/host\/repo:\/Users\/host\/repo/);
  assert.match(flags, /-v \/Users\/host\/repo:\/home\/agent\/workspace/);
  assert.match(flags, /-v \/Users\/host\/repo-parent:\/Users\/host\/repo-parent/);
  assert.match(flags, /--tmpfs \/home\/agent\/workspace\/vito\/front-end\/node_modules:rw/);
  assert.match(flags, /-w \/home\/agent\/workspace/);
  assert.equal(argv[argv.indexOf("/usr/bin/env") + 2], "node", "the host node's absolute path becomes PATH-resolved node inside the container");
  const string = wrapCommandString("npm --prefix vito/front-end run build", plan, {});
  assert.match(string, /'bash' '-c' 'npm --prefix vito\/front-end run build'/, "every docker argv element is shell-quoted for the bash -c composition");
});

const gitTopAt = (root) => (cmd) => (cmd === "git" ? { status: 0, stdout: `${root}\n`, stderr: "" } : null);
const mountVisible = (cmd, args) => (cmd === "docker" && args[0] === "run" ? { status: 0, stdout: "", stderr: "" } : null);
const mountEmpty = (cmd, args) => (cmd === "docker" && args[0] === "run" ? { status: 1, stdout: "", stderr: "" } : null);

test("#695: two composed commands from one plan never share a container name", () => {
  const plan = {
    mode: "docker",
    mechanism: "docker",
    image: "sandcastle:run-pi-in-colima-afk",
    root: "/Users/host/repo",
    cwd: "/Users/host/repo",
    aliasMount: true,
    workdir: "/home/agent/workspace",
    extraMount: null,
    shadows: [],
    containerName: "sandcastle-egress-9-ab",
    probe: {},
  };
  const names = Array.from({ length: 8 }, (_, i) => {
    const composed = wrapCommandString(`node -e ${i}`, plan, {});
    const hit = composed.match(/'--name' '([^']+)'/);
    assert.ok(hit, `the composed command carries --name: ${composed.slice(0, 120)}`);
    return hit[1];
  });
  assert.equal(
    new Set(names).size,
    names.length,
    `every composed command mints its own container name, or two live at once collide on --name (the daemon refuses the second): ${names.join(", ")}`,
  );
  for (const name of names) {
    assert.match(name, /^sandcastle-egress-\d+-[0-9a-f]{4}$/, `each composed name keeps the reaper's ownership shape: ${name}`);
    assert.equal(containerOwnerPid(name), process.pid, `the reaper must read this process as the owner of ${name}`);
  }
  assert.ok(
    !names.includes("sandcastle-egress-9-ab"),
    "the plan's own name stays with the exec path's cleanup — a composed command never borrows it",
  );
  assert.equal(plan.containerName, "sandcastle-egress-9-ab", "composing a command never rewrites the plan");
});

test("#695 a canary and two composed commands minted from one live plan never share a name, and the plan keeps its own", () => {
  const deps = fakeDeps([unshareEperm, dockerOk, imageOk, gitTopAt("/Users/host/repo"), mountVisible]);
  const plan = planForTree("/Users/host/repo", {}, deps);
  assert.equal(plan.mode, "docker");
  const canary = canaryArgv(plan, {}, "node");
  const canaryName = canary[canary.indexOf("--name") + 1];
  assert.equal(canaryName, `${plan.containerName}-canary`, "the canary still pages through the plan's own name, so its cleanup removes exactly what it started");
  const composed = ["node one", "node two"].map((c) => {
    const hit = wrapCommandString(c, plan, {}).match(/'--name' '([^']+)'/);
    assert.ok(hit, "the composed command carries --name");
    return hit[1];
  });
  const names = [plan.containerName, canaryName, ...composed];
  assert.equal(new Set(names).size, names.length, `three live containers from one plan must hold three names: ${names.join(", ")}`);
  for (const name of composed) {
    assert.match(name, /^sandcastle-egress-\d+-[0-9a-f]{4}$/, `a composed name keeps the reaper's shape: ${name}`);
    assert.equal(containerOwnerPid(name), process.pid, "the reaper reads this process as the owner");
    assert.ok(!canaryName.startsWith(name) && !name.startsWith(canaryName), "the canary's cleanup name can never match a composed container");
  }
});

test("#593: the plan roots at the tree the executor is running, never at the PWD it inherited", () => {
  const deps = fakeDeps([unshareEperm, dockerOk, imageOk, gitTopAt("/Users/host/run-tree"), mountVisible]);
  const plan = planForTree("/Users/host/run-tree", { PWD: "/Users/host/repo" }, deps);
  assert.equal(plan.mode, "docker");
  assert.equal(plan.root, "/Users/host/run-tree", "the run's own tree is the one mounted, not the caller's repo");
  assert.equal(plan.workdir, CONTAINER_ALIAS);
});

test("#593: the docker wrap also mounts the executor's tree, so the preload it puts in NODE_OPTIONS resolves", () => {
  const deps = fakeDeps([unshareEperm, dockerOk, imageOk, gitTopAt("/Users/host/run-tree"), mountVisible]);
  const plan = planForTree("/Users/host/run-tree", {}, deps);
  assert.ok(plan.scriptsRoot && plan.scriptsRoot !== plan.root, "the executor names its own tree when it is not the run tree");
  assert.ok(
    existsSync(join(plan.scriptsRoot, "test/lib/netguard.cjs")),
    "the tree it names is the one that actually holds the guard the suites are started with",
  );
  const argv = wrapArgv([process.execPath, "--test", "a.test.mjs"], plan, { NODE_OPTIONS: `--require ${plan.scriptsRoot}/test/lib/netguard.cjs` });
  const mounted = (pair) => argv.some((a, i) => a === pair && argv[i - 1] === "-v");
  assert.ok(mounted(`${plan.root}:${plan.root}`), "the run tree is mounted at its own path");
  assert.ok(mounted(`${plan.scriptsRoot}:${plan.scriptsRoot}`), "the executor's tree is mounted at its own path");
  assert.ok(mounted(`${plan.root}:${CONTAINER_ALIAS}`), "the run tree is still the working directory");
  const safeDir = argv.filter((a, i) => i > 0 && argv[i - 1] === "-e" && /^GIT_CONFIG_VALUE_\d+=/.test(a)).map((a) => a.split("=")[1]);
  assert.ok(safeDir.includes(plan.scriptsRoot), "git is told the mounted executor tree is safe, as it is told for every other mount");
});

test("#593: a tree the container cannot see is refused, never mounted as an empty directory that passes every suite", () => {
  const deps = fakeDeps([unshareEperm, dockerOk, imageOk, gitTopAt("/private/var/folders/x/run"), mountEmpty]);
  const plan = planForTree("/private/var/folders/x/run", {}, deps);
  assert.equal(plan.mode, "none", "an unshareable tree is not a wrapping plan");
  assert.match(plan.probe.docker, /not visible inside the container/);
  assert.match(unavailableLine(plan), /the test phase runs with the in-process guard only/);
});

test("#613: the docker wrap never forwards the host's temp root — the container's own /tmp is the only temp dir that can exist there", () => {
  const plan = {
    mode: "docker",
    mechanism: "docker",
    image: "sandcastle:run-pi-in-colima-afk",
    root: "/Users/host/repo",
    cwd: "/Users/host/repo",
    aliasMount: true,
    workdir: "/home/agent/workspace",
    extraMount: null,
    shadows: [],
    containerName: "sandcastle-egress-9-ab",
    probe: {},
  };
  const argv = wrapArgv(["node", "--test", "a.test.mjs"], plan, {
    TMPDIR: "/var/folders/nn/kqjtnnpj7flfgwl6l3xrm98h0000gn/T",
    TMP: "/var/host-tmp",
    TEMP: "/var/host-temp",
  });
  const flags = argv.join(" ");
  assert.match(flags, /-e TMPDIR=\/tmp(\s|$)/, "the container gets a temp root that exists inside it");
  assert.doesNotMatch(flags, /var\/folders/, "a macOS per-user temp path cannot resolve in a Linux container — every mkdtemp fixture would die ENOENT");
  assert.doesNotMatch(flags, /var\/host-tmp/, "TMP is a temp root too, never forwarded");
  assert.doesNotMatch(flags, /var\/host-temp/, "TEMP is a temp root too, never forwarded");
});

test("#613: the docker wrap constructs the container env — the host's locale, PATH, executable paths, cert bundle and git config never cross", () => {
  const plan = {
    mode: "docker",
    mechanism: "docker",
    image: "sandcastle:run-pi-in-colima-afk",
    root: "/Users/host/repo",
    cwd: "/Users/host/repo",
    aliasMount: true,
    workdir: "/home/agent/workspace",
    extraMount: null,
    shadows: [],
    containerName: "sandcastle-egress-9-ab",
    probe: {},
  };
  const argv = wrapArgv(["node", "--test", "a.test.mjs"], plan, {
    LC_ALL: "en_US.UTF-8",
    LC_CTYPE: "en_US.UTF-8",
    LANG: "en_US.UTF-8",
    LANGUAGE: "en_US",
    PATH: "/opt/homebrew/bin:/usr/bin:/bin",
    PWD: "/Users/host/repo",
    GIT_DIR: "/Users/host/repo/.git",
    ESBUILD_BINARY_PATH: "/Users/host/repo/node_modules/@esbuild/darwin-arm64/bin/esbuild",
    NODE_EXTRA_CA_CERTS: "/Users/host/.pi/agent/certs/ca.pem",
    NODE_OPTIONS: "--require /Users/host/repo/.github/scripts/suite-guard.mjs",
    TERM: "xterm-256color",
  });
  const envFlags = argv.filter((a, i) => i > 0 && argv[i - 1] === "-e");
  const flags = argv.join(" ");
  assert.ok(envFlags.includes("LC_ALL=C.UTF-8"), "an ungenerated host locale prints one setlocale warning per child bash and every byte-silence assertion reads it as noise");
  assert.doesNotMatch(flags, /en_US/, "no host locale value reaches the container");
  assert.doesNotMatch(flags, /opt\/homebrew/, "the container resolves its own PATH — a macOS PATH names directories it does not have");
  assert.doesNotMatch(flags, /darwin-arm64/, "the host's ESBUILD_BINARY_PATH names a binary the container cannot exec — it resolves its own platform from the tree");
  assert.doesNotMatch(flags, /certs\/ca\.pem/, "the container is offline, so a host cert bundle is a path that cannot be read and a warning on every child");
  assert.doesNotMatch(flags, /GIT_DIR/, "host git state never crosses; the wrap pins only safe.directory");
  assert.ok(envFlags.includes("GIT_CONFIG_VALUE_0=/Users/host/repo"), "the mounted tree is declared safe by the wrap, not by the host's git config");
  assert.ok(envFlags.includes("NODE_OPTIONS=--require /Users/host/repo/.github/scripts/suite-guard.mjs"), "the suite guard rides a path inside the mounted tree, so it still resolves");
  assert.doesNotMatch(flags, /TERM=xterm/, "TERM is not on the env allowlist — the container's TAP output needs no terminal, and the dropped line names it (#615)");
});

test("#613: the docker wrap hands esbuild the binary for the container's platform, never the host's", () => {
  const dir = mkdtempSync(join(tmpdir(), "egress-esbuild-"));
  try {
    const hostBin = join(dir, "node_modules", "@esbuild", "darwin-arm64", "bin", "esbuild");
    const guestBin = join(dir, "node_modules", "@esbuild", "linux-arm64", "bin", "esbuild");
    mkdirSync(join(hostBin, ".."), { recursive: true });
    mkdirSync(join(guestBin, ".."), { recursive: true });
    writeFileSync(hostBin, "");
    assert.equal(containerBinaryPath(hostBin, "linux-arm64", "darwin-arm64"), null, "a host binary with no container sibling is dropped, never forwarded");
    writeFileSync(guestBin, "");
    assert.equal(containerBinaryPath(hostBin, "linux-arm64", "darwin-arm64"), guestBin, "the sibling path resolves inside the container, because the tree is mounted at its own path too");
    assert.equal(containerBinaryPath(hostBin, null, "darwin-arm64"), null, "an unprobed container platform forwards nothing rather than a guess");
    assert.equal(containerBinaryPath("/tmp/nowhere/esbuild", "linux-arm64", "darwin-arm64"), null, "a path with no platform component is not rewritten");

    const plan = {
      mode: "docker",
      mechanism: "docker",
      image: "sandcastle:run-pi-in-colima-afk",
      root: "/Users/host/repo",
      cwd: "/Users/host/repo",
      aliasMount: true,
      workdir: "/home/agent/workspace",
      extraMount: null,
      shadows: [],
      containerName: "sandcastle-egress-9-ab",
      containerPlatform: `${process.platform}-${process.arch}`,
      probe: {},
    };
    const local = join(dir, "node_modules", "@esbuild", `${process.platform}-${process.arch}`, "bin", "esbuild");
    mkdirSync(join(local, ".."), { recursive: true });
    writeFileSync(local, "");
    const argv = wrapArgv(["node", "--test", "a.test.mjs"], plan, { ESBUILD_BINARY_PATH: local });
    const envFlags = argv.filter((a, i) => i > 0 && argv[i - 1] === "-e");
    assert.ok(envFlags.includes(`ESBUILD_BINARY_PATH=${local}`), "a platform sibling that exists in the mounted tree is passed at its own path");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

const ALLOWLIST_PLAN = {
  mode: "docker",
  mechanism: "docker",
  image: "sandcastle:run-pi-in-colima-afk",
  root: "/Users/host/repo",
  cwd: "/Users/host/repo",
  aliasMount: true,
  workdir: "/home/agent/workspace",
  extraMount: null,
  shadows: [],
  containerName: "sandcastle-egress-9-ab",
  containerPlatform: "linux-arm64",
  probe: {},
};

test("#615: the container env is an explicit allowlist — a key it does not name never crosses, one it names does, and the dropped line names keys only", () => {
  const env = {
    NODE_OPTIONS: "--require /Users/host/repo/.github/scripts/suite-guard.mjs",
    VERIFY_LOG: "/Users/host/repo/.sandcastle/logs/gate-x/verify-local.log",
    LD_PRELOAD: "/Users/host/lib/interpose.dylib",
    NPM_CONFIG_REGISTRY: "https://registry.npmjs.org/",
    NODE_PATH: "/Users/host/node_modules",
    GH_TOKEN: "sekret-token-value",
    TERM: "xterm-256color",
  };
  const argv = wrapArgv(["node", "--test", "a.test.mjs"], ALLOWLIST_PLAN, env);
  const envFlags = argv.filter((a, i) => i > 0 && argv[i - 1] === "-e");
  const flags = argv.join(" ");
  for (const absent of ["LD_PRELOAD", "NPM_CONFIG_REGISTRY", "NODE_PATH", "interpose", "registry\\.npmjs", "sekret-token-value", "xterm-256color"]) {
    assert.doesNotMatch(flags, new RegExp(absent), `${absent} must not reach the container argv`);
  }
  assert.ok(envFlags.includes("NODE_OPTIONS=--require /Users/host/repo/.github/scripts/suite-guard.mjs"), "a key the allowlist names crosses with its value");
  assert.ok(envFlags.includes("VERIFY_LOG=/Users/host/repo/.sandcastle/logs/gate-x/verify-local.log"), "the gate's TAP log path crosses — it names a file under the mounted main tree");
  assert.equal(
    droppedKeysLine(ALLOWLIST_PLAN, env),
    "egress-deny: dropped 5 host-only keys: GH_TOKEN, LD_PRELOAD, NODE_PATH, NPM_CONFIG_REGISTRY, TERM",
    "the dropped line names exactly the keys that did not cross — sorted, keys only, never values",
  );
});

test("#615: the dropped line is one bounded line — beyond the named cap the rest are counted, never listed", () => {
  const env = {};
  for (let i = 0; i < 30; i++) env[`SOME_VAR_${i}`] = `/host/value/${i}`;
  const line = droppedKeysLine(ALLOWLIST_PLAN, env);
  const m = line.match(/^egress-deny: dropped 30 host-only keys: (.+), \+(\d+) more$/);
  assert.ok(m, `the line stays single-line with a counted tail: ${line}`);
  const named = m[1].split(", ");
  assert.ok(named.length < 30, "the named list is capped below the dropped count");
  assert.equal(Number(m[2]), 30 - named.length, "the tail counts exactly the unnamed rest");
  assert.ok(!named.includes("SOME_VAR_29"), "a key beyond the cap is counted, not named");
  for (const name of named) assert.ok(env[name] !== undefined, "only keys the run actually saw are named");
});

test("#615: the forwarded set is named data — exactly the keys the rungs need, each with its one-line reason; no wrap, no dropped line", () => {
  assert.deepEqual(FORWARDED_ENV.map((e) => e.key), ["NODE_OPTIONS", "VERIFY_LOG", "ESBUILD_BINARY_PATH", "NODE_V8_COVERAGE"]);
  for (const entry of FORWARDED_ENV) {
    assert.match(entry.because, /\S/, `${entry.key} carries its reason as data, not as a comment`);
    assert.ok(!entry.because.includes("\n"), `${entry.key}'s reason is one line`);
  }
  assert.equal(droppedKeysLine({ mode: "unshare", mechanism: "unshare", probe: {} }, { LD_PRELOAD: "/x" }), null, "the unshare rung carries the environment — nothing is dropped");
  assert.equal(droppedKeysLine({ mode: "none", mechanism: null, probe: {} }, { LD_PRELOAD: "/x" }), null, "no wrap — no dropped line");
});

test("#615: every wrapping driver announces what it dropped once — the exec path between the banner and the canary stop, the two suite drivers with the deny state", () => {
  const src = readFileSync(".github/scripts/egresslib/exec.mjs", "utf8");
  const body = src.slice(src.indexOf("function execMain"), src.indexOf("function planMain"));
  const bannerAt = body.indexOf("bannerLine(plan)");
  const droppedAt = body.indexOf("droppedKeysLine(plan)");
  const stopAt = body.indexOf("execCanaryStop(plan, argv, deps)");
  assert.ok(droppedAt !== -1, "the exec path computes the dropped line");
  assert.ok(bannerAt !== -1 && droppedAt > bannerAt && stopAt !== -1 && droppedAt < stopAt, "the dropped line rides the banner, before a canary refusal can end the run");
  assert.match(readFileSync("scripts/test-parallel.mjs", "utf8"), /droppedKeysLine\(denyMemo\)/, "the test phase announces what its docker wrap dropped");
  assert.match(readFileSync(".github/scripts/domainslib/child.mjs", "utf8"), /droppedKeysLine\(denyMemo\)/, "the verify suite step announces what its docker wrap dropped");
});

test("#621: the rung line states which rung a run built — the marker's line says it builds none", () => {
  const marker = rungLine({ mode: "marker", mechanism: "docker", probe: {} });
  assert.match(marker, /^egress deny: marker — /, "the mode leads, in the greppable egress vocabulary");
  assert.match(marker, /mechanism: docker/, "the inherited mechanism is named");
  assert.match(marker, /this run builds no rung/, "the plain clause states no rung was built");
  assert.match(marker, /a green here exercises the outer wrap, not the docker rung/, "the clause says what a green here did exercise");

  const docker = rungLine({
    mode: "docker",
    mechanism: "docker",
    image: "sandcastle:run-pi-in-colima-afk",
    root: "/Users/host/run-tree",
    probe: {},
  });
  assert.match(docker, /^egress deny: docker rung — /, "the rung actually selected is named");
  assert.match(docker, /image sandcastle:run-pi-in-colima-afk/, "the rung's image is named");
  assert.match(docker, /rooted at \/Users\/host\/run-tree/, "the tree the plan rooted at is named");

  const unshare = rungLine({ mode: "unshare", mechanism: "unshare", probe: {} });
  assert.match(unshare, /^egress deny: unshare rung — /);
  assert.match(unshare, /plan\.root is unused/, "no container tree — the root is said to be unused, never printed");
  assert.doesNotMatch(unshare, /rooted at /);

  const optout = rungLine({ mode: "optout", mechanism: null, probe: {} });
  assert.match(optout, /^egress deny: optout — /);
  assert.match(optout, /RPI_TEST_EGRESS=1/, "the env key is named");

  const none = { mode: "none", mechanism: null, probe: { unshare: "exited 1", docker: "ENOENT" } };
  assert.equal(rungLine(none), unavailableLine(none), "the refusal keeps its line — every failed probe named");
});

test("#621: the domains runner announces the built rung once per process — every mode, never only the refused case", () => {
  const src = readFileSync(".github/scripts/domainslib/child.mjs", "utf8");
  const start = src.indexOf("function suiteDenyPlan");
  const end = src.indexOf("export function childEnv");
  assert.ok(start !== -1 && end > start, "suiteDenyPlan is where the pin looks");
  const body = src.slice(start, end);
  assert.ok(body.indexOf("rungLine(denyMemo)") !== -1, "the announce prints the seam's rung line");
  assert.equal(body.indexOf('denyMemo.mode === "none"'), -1, "the announce is not gated on the refused case — a marker run must state it builds no rung");
  assert.match(body, /if \(!denyAnnounced\)/, "the once memo survives — one line per process, never one per domain");
  const importLine = src.match(/import \{[^}]*\} from "\.\.\/egress-deny\.mjs";/);
  assert.ok(importLine && importLine[0].includes("rungLine"), "the rung line is composed by the egress-deny seam, never re-implemented in the runner");
});

test("#568: the unshare wrap brings loopback up and execs the original argv; the composition quotes the command", () => {
  const plan = { mode: "unshare", mechanism: "unshare", probe: {} };
  const argv = wrapArgv(["node", "--test", "a.test.mjs"], plan, {});
  assert.deepEqual(argv.slice(0, 6), ["unshare", "-n", "sh", "-c", 'ip link set lo up 2>/dev/null || true; exec "$@"', "sh"]);
  assert.deepEqual(argv.slice(6), ["node", "--test", "a.test.mjs"]);
  assert.equal(wrapCommandString("node --test a.test.mjs", plan, {}), `unshare -n sh -c 'ip link set lo up 2>/dev/null || true; exec "$@"' sh 'node --test a.test.mjs'`);
});

test("#568: marker and opt-out modes wrap nothing; the child env carries the marker only under an active deny", () => {
  const bare = { mode: "optout", mechanism: null, probe: {} };
  assert.deepEqual(wrapArgv(["node", "-e", "1"], bare, {}), ["node", "-e", "1"]);
  assert.equal(wrapCommandString("node -e 1", bare, {}), "node -e 1");
  assert.deepEqual(denyChildEnv(bare, { A: "1" }), { A: "1" });
  assert.deepEqual(denyChildEnv({ mode: "unshare", mechanism: "unshare", probe: {} }, { A: "1" }), { A: "1", RPI_EGRESS_DENIED_NS: "unshare" });
  assert.deepEqual(denyChildEnv({ mode: "marker", mechanism: "docker", probe: {} }, { A: "1", RPI_EGRESS_DENIED_NS: "docker" }), {
    A: "1",
    RPI_EGRESS_DENIED_NS: "docker",
  });
});

test("#568: servedShadows collects requires paths that carry a servedBy, from the worktree's own manifest", () => {
  const read = (p) =>
    JSON.stringify({
      domains: [
        { name: "fe", requires: [{ path: "vito/front-end/node_modules", hint: "npm ci", servedBy: "/home/agent/node_modules/.sha" }] },
        { name: "be", requires: [{ path: "vito/back-end/node_modules", hint: "npm ci" }] },
        { name: "dup", requires: [{ path: "vito/front-end/node_modules", hint: "npm ci", servedBy: "/x" }] },
      ],
    });
  assert.deepEqual(servedShadows("/tmp/whatever", read), ["vito/front-end/node_modules"]);
  assert.deepEqual(servedShadows("/tmp/whatever", () => "{broken"), [], "a malformed manifest shadows nothing");
});

test("#568: the CLI exec passthrough announces the deny state and never blocks a none-mode host", () => {
  const r = spawnSync(process.execPath, [".github/scripts/egress-deny.mjs", "exec", "--", process.execPath, "-e", "process.stdout.write('PASSTHROUGH\\n')"], {
    encoding: "utf8",
    timeout: 30000,
  });
  assert.equal(r.status, 0, `exec exited ${r.status}: ${r.stderr}`);
  assert.match(r.stdout, /PASSTHROUGH/);
  assert.match(r.stderr, /egress deny: /, "the banner names the deny state on stderr");
});

test("#568: the CLI refuses usage errors and exec --plan only accepts a wrapping plan", () => {
  const noArgs = spawnSync(process.execPath, [".github/scripts/egress-deny.mjs", "exec"], { encoding: "utf8", timeout: 30000 });
  assert.equal(noArgs.status, 2);
  const badPlan = spawnSync(process.execPath, [".github/scripts/egress-deny.mjs", "exec", "--plan", '{"mode":"none"}', "--", "true"], {
    encoding: "utf8",
    timeout: 30000,
  });
  assert.equal(badPlan.status, 2);
  assert.match(badPlan.stderr, /requires a wrapping plan/);
});

test("#568: the CLI plan --json emits a machine-readable plan alongside the banner", () => {
  const r = spawnSync(process.execPath, [".github/scripts/egress-deny.mjs", "plan", "--json"], { encoding: "utf8", timeout: 30000 });
  assert.equal(r.status, 0, r.stderr);
  const plan = JSON.parse(r.stdout.trim());
  assert.ok(["marker", "optout", "unshare", "docker", "none"].includes(plan.mode), `unexpected live mode ${plan.mode}`);
  assert.match(r.stderr, /egress deny: /);
});

const DOCKER_PLAN = {
  mode: "docker",
  mechanism: "docker",
  image: "sandcastle:run-pi-in-colima-afk",
  workdir: "/home/agent/workspace",
  containerName: "sandcastle-egress-1-ab",
  probe: {},
};

test("#614 the docker rung's canary reuses the suites' exact wrap — same env flags, mounts, workdir, entrypoint and image — under its own container name", () => {
  const suiteArgv = canaryArgv(DOCKER_PLAN, { HOME: "/tmp", TMPDIR: "/tmp", RPI_EGRESS_DENIED_NS: "docker" }, "node");
  assert.ok(suiteArgv, "docker mode yields a canary argv");
  assert.deepEqual(suiteArgv.slice(0, 5), ["docker", "run", "--rm", "--network", "none"]);
  assert.equal(suiteArgv[5], "--user");
  assert.match(suiteArgv[6], /^\d+:\d+$/, "the container runs under the caller's uid:gid");
  assert.equal(suiteArgv[8], "sandcastle-egress-1-ab-canary", "the canary names its own container under the reaper's prefix");
  assert.ok(suiteArgv.includes("HOME=/tmp"), "the same env flags the suites get");
  assert.ok(suiteArgv.includes("TMPDIR=/tmp"));
  assert.ok(suiteArgv.includes("RPI_EGRESS_DENIED_NS=docker"));
  assert.ok(suiteArgv.includes("-v"), "the tree is mounted like a suite run");
  const n = suiteArgv.length;
  const script = suiteArgv[n - 3];
  assert.deepEqual(suiteArgv.slice(n - 10, n - 3), ["-w", "/home/agent/workspace", "--entrypoint", "/usr/bin/env", "sandcastle:run-pi-in-colima-afk", "bash", "-c"]);
  assert.deepEqual(suiteArgv.slice(n - 2), ["canary", "node"], "the runner rides the canary script's argument");
  for (const probe of ["mktemp -d", "locale", "git rev-parse", "--version"]) {
    assert.ok(script.includes(probe), `the canary probes ${probe}`);
  }
  assert.ok(script.includes("afk-canary.XXXXXX"), "the temp probe creates and removes its own scratch dir");
  assert.match(script, /bounded \d+ mktemp/, "every probe sits under its own deadline");
  assert.equal(canaryArgv({ ...DOCKER_PLAN, mode: "unshare" }, {}, "node"), null, "unshare runs on the host — no canary");
  assert.equal(canaryArgv({ ...DOCKER_PLAN, mode: "marker" }, {}, "node"), null, "inside an outer wrap — no canary");
});

test("#614 the canary is bounded and its failure carries the probe's diagnostic; a pass returns nothing", () => {
  const calls = [];
  const deps = {
    spawnSync: (cmd, args, opts) => {
      calls.push({ cmd, args, opts });
      if (calls.length === 1) return { status: 0 };
      return { status: 3, stderr: "tmp: mktemp -d under TMPDIR=/var/folders/xx/T failed (rc=1) - the container temp root cannot hold a suite's fixtures\n" };
    },
  };
  assert.equal(runCanary(DOCKER_PLAN, {}, "node", deps), null, "a passing canary says nothing");
  assert.equal(calls[0].opts.timeout, 60000, "the canary spawn is bounded");
  assert.match(calls[0].args.at(-3), /1:-node/, "the runner rides the canary script's argument");
  assert.equal(runCanary(DOCKER_PLAN, {}, "node", deps), "tmp: mktemp -d under TMPDIR=/var/folders/xx/T failed (rc=1) - the container temp root cannot hold a suite's fixtures");
  const silent = { spawnSync: () => ({ status: 1, stderr: "" }) };
  assert.match(runCanary(DOCKER_PLAN, {}, "node", silent), /exited 1 without a diagnostic/);
  const killed = { spawnSync: () => ({ status: null, error: { code: "ETIMEDOUT" }, stderr: "" }) };
  assert.match(runCanary(DOCKER_PLAN, {}, "node", killed), /killed at the 60s bound/);
  assert.equal(runCanary({ ...DOCKER_PLAN, mode: "none" }, {}, "node", { spawnSync: () => ({ status: 1 }) }), null, "no container — no canary");
  assert.equal(calls.length, 2, "the none-mode host never spawns a canary");
});

test("#614 a canary failure speaks the existing cannot-run-here vocabulary, naming the canary step, the container repair and the probe's diagnostic on one line", () => {
  const line = canaryRefusalLine("tmp: mktemp -d under TMPDIR=/var/folders/xx/T failed (rc=1)\nsecond line");
  assert.match(line, /^FAIL canary — the step cannot run here: install a container environment that can run the suites \(rebuild the image: bin\/afk\.sh\) — tmp: mktemp -d under TMPDIR=\/var\/folders\/xx\/T failed \(rc=1\) second line$/);
  assert.match(line, /^FAIL canary — the step cannot run here: install /, "hostToolGap() routes this line without a second parser");
  assert.equal(CANARY_STEP, "canary");
  assert.match(canaryRefusalLine(""), /the container produced no diagnostic$/);
});

test("#620: the reaper's staleness test is ownership, never the prefix — a container is stale iff the pid its name embeds is gone", () => {
  const alive = (pid) => pid === 200 || pid === 300;
  const names = [
    "sandcastle-egress-100-aa",
    "sandcastle-egress-200-bb",
    "sandcastle-egress-300-cc-canary",
    "sandcastle-egress-400-dd-canary",
    "sandcastle-egress-junk",
    "sandcastle-egress-",
  ];
  assert.deepEqual(reapableNames(names, 999, alive), ["sandcastle-egress-100-aa", "sandcastle-egress-400-dd-canary"]);
  assert.deepEqual(reapableNames(["sandcastle-egress-999-ee"], 999, alive), ["sandcastle-egress-999-ee"], "a container naming our own pid was made by a dead predecessor — we hold that pid now");
  assert.deepEqual(reapableNames([], 999, alive), []);
  assert.equal(containerOwnerPid("sandcastle-egress-9-ab"), 9);
  assert.equal(containerOwnerPid("sandcastle-egress-9-ab-canary"), 9);
  assert.equal(containerOwnerPid("sandcastle-egress-junk"), null, "a name that names no pid proves no owner — never reaped");
});

test("#620: ownerAlive reads real liveness — a running child is alive, a reaped child's pid is dead, EPERM still counts as alive", async () => {
  const child = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore" });
  assert.equal(ownerAlive(child.pid), true, "a live owner protects its container");
  child.kill("SIGKILL");
  await once(child, "exit");
  assert.equal(ownerAlive(child.pid), false, "a dead owner's container is the reaper's to take");
  const gone = spawnSync(process.execPath, ["-e", ""], { stdio: "ignore" }).pid;
  assert.equal(ownerAlive(gone), false, "a finished child's pid no longer exists");
});

test("#620: the exec start reaps only the stale — a live sibling's container survives another run's reaper", () => {
  const dead = spawnSync(process.execPath, ["-e", ""], { stdio: "ignore" }).pid;
  const live = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore" });
  const names = [`sandcastle-egress-${dead}-aa`, `sandcastle-egress-${live.pid}-bb`, `sandcastle-egress-${process.pid}-cc`, "sandcastle-egress-junk"];
  const removed = [];
  const deps = {
    spawnSync: (cmd, args) => {
      if (args[0] === "ps") return { status: 0, stdout: `${names.join("\n")}\n` };
      removed.push(args[2]);
      return { status: 0 };
    },
  };
  try {
    assert.equal(reaperOk(deps), true);
    assert.deepEqual(
      [...removed].sort(),
      [`sandcastle-egress-${dead}-aa`, `sandcastle-egress-${process.pid}-cc`].sort(),
      "only the dead owner's and the dead predecessor's containers are taken; the live sibling and the unparsable junk survive",
    );
  } finally {
    live.kill("SIGKILL");
  }
});

test("#620: the exec CLI re-stamps a handed plan's container name with its own pid — the plan it was handed was built by another process", () => {
  const src = readFileSync(".github/scripts/egresslib/exec.mjs", "utf8");
  const body = src.slice(src.indexOf("function execMain"), src.indexOf("function planMain"));
  const stampAt = body.indexOf("plan.containerName = freshContainerName()");
  const reapAt = body.indexOf("reaperOk(deps)");
  assert.ok(stampAt !== -1, "the exec re-stamps the plan's container name — afksync probes the plan in a child process, so the handed name carries a pid that is already gone");
  assert.ok(reapAt !== -1 && stampAt < reapAt, "the name is re-stamped before the reaper runs, so the sweep cannot race the name it is about to create");
  const probed = denyPlan({ RPI_EGRESS_DENIED_NS: "unshare" }, fakeDeps([unshareEperm, dockerEnoent]));
  assert.equal(probed.containerName, undefined, "only the docker rung names a container");
  const docker = denyPlan({ PWD: "/tmp/repo" }, fakeDeps([unshareEperm, dockerOk, imageOk, gitTop]));
  assert.match(docker.containerName, /^sandcastle-egress-\d+-[0-9a-f]{4}$/, "the docker plan names its container under the reaper's prefix");
  assert.ok(docker.containerName.startsWith(`sandcastle-egress-${process.pid}-`), "the name embeds the naming process's pid — the ownership the reaper reads");
});

test("#614 the exec path runs the canary before wrapping the gate — a broken container refuses the whole-tree run with the cannot-run-here vocabulary", () => {
  const src = readFileSync(".github/scripts/egresslib/exec.mjs", "utf8");
  const start = src.indexOf("function execMain");
  const end = src.indexOf("function planMain");
  assert.ok(start !== -1 && end > start, "execMain is where the pin looks");
  const body = src.slice(start, end);
  const stopAt = body.indexOf("execCanaryStop(plan, argv, deps)");
  const wrapAt = body.indexOf("wrapArgv(argv");
  assert.ok(stopAt !== -1, "the exec wrap consults the canary");
  assert.ok(wrapAt !== -1 && stopAt < wrapAt, "the canary precedes the wrapped command");
  const stopStart = src.indexOf("function execCanaryStop");
  const stopBody = src.slice(stopStart, src.indexOf("function execMain"));
  assert.ok(stopBody.indexOf("runCanary(plan") !== -1, "the stop helper runs the canary");
  assert.match(stopBody, /process\.exit\(3\)/, "a canary refusal exits cannot-run-here, not as a gate failure");
  assert.match(stopBody, /canaryCleanup\(plan, deps\)/, "a refused run still reaps its canary container");
  const cleanupSrc = readFileSync(".github/scripts/egresslib/canary.mjs", "utf8");
  const cleanupBody = cleanupSrc.slice(cleanupSrc.indexOf("export function canaryCleanup"));
  assert.match(cleanupBody, /"docker", "rm", "-f"/, "the cleanup reaps the canary container by name");
});
