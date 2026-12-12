import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { startProxyLifecycle, ghrwConfig, obsidianConfig, GH_RW_TOKEN_NAME } from "../../src/proxylifecycle/proxylifecycle.mjs";
import { MODULE } from "./proxylifecycle-fixture.mjs";
import { fakeDockerFor, lifeFixture, tarOf } from "./proxylifecycle-lifecycle-cases.mjs";
import { awaitCond } from "../../../harness/lib/awaitcond.mjs";

test("startProxyLifecycle: store-driven start renders the config, starts the sidecar, hands back a teardown", async () => {
  const f = lifeFixture();
  try {
    const docker = fakeDockerFor(f.cfgText);
    const life = await startProxyLifecycle({ storeDir: f.storeDir, docker, noSignalHandlers: true });
    assert.match(life.container, /^rpi-proxy-/);
    assert.equal(life.network, life.container, "the run network is named after the run identity");
    assert.deepEqual(life.ports, { greenpt: 8081 });
    assert.equal(life.baseUrlFor("greenpt"), "http://llmproxy:8081/v1");
    assert.throws(() => life.baseUrlFor("nope"), /no proxy route for provider 'nope'/);
    const cfgPath = join(life.configDir, "haproxy.cfg");
    assert.ok(existsSync(cfgPath), "the generated config file lands in the run dir");
    assert.equal(readFileSync(cfgPath, "utf8"), f.cfgText, "the generated file is the rendered config");
    assert.ok(!readFileSync(cfgPath, "utf8").includes("sk-greenpt-real"), "no key bytes in the generated config");
    await life.teardown();
    assert.deepEqual(docker.calls.find((c) => c[0] === "rm"), ["rm", "-f", life.container]);
    assert.deepEqual(docker.calls.find((c) => c[0] === "network" && c[1] === "rm"), ["network", "rm", life.network]);
    assert.ok(!existsSync(life.configDir), "teardown removes the run config dir");
  } finally {
    f.dispose();
  }
});

test("startProxyLifecycle: a tampered in-container copy refuses before start, sidecar left for post-mortem", async () => {
  const f = lifeFixture();
  try {
    const docker = fakeDockerFor(f.cfgText, { cpOut: tarOf(f.cfgText.replace(":8081", ":9999")) });
    await assert.rejects(
      () => startProxyLifecycle({ storeDir: f.storeDir, docker, noSignalHandlers: true }),
      /config copy verification failed[\s\S]*do not match the generated config/,
    );
    assert.ok(!docker.calls.some((c) => c[0] === "start"), "the sidecar never starts on a tampered copy");
    assert.ok(!docker.calls.some((c) => c[0] === "rm"), "container and network are left in place for the post-mortem");
  } finally {
    f.dispose();
  }
});

test("startProxyLifecycle: an unreadable tar stream refuses with the named container", async () => {
  const f = lifeFixture();
  try {
    const docker = fakeDockerFor(f.cfgText, { cpOut: "definitely not a tar stream" });
    await assert.rejects(
      () => startProxyLifecycle({ storeDir: f.storeDir, docker, noSignalHandlers: true }),
      /tar stream unreadable/,
    );
  } finally {
    f.dispose();
  }
});

test("startProxyLifecycle: a world-readable in-container config refuses before start", async () => {
  const f = lifeFixture();
  try {
    const docker = fakeDockerFor(f.cfgText, { cpOut: tarOf(f.cfgText, "usr/local/etc/haproxy/haproxy.cfg", 0o660) });
    await assert.rejects(
      () => startProxyLifecycle({ storeDir: f.storeDir, docker, noSignalHandlers: true }),
      /not other-readable[\s\S]*non-root user/,
    );
    assert.ok(!docker.calls.some((c) => c[0] === "start"));
  } finally {
    f.dispose();
  }
});

test("startProxyLifecycle: a container that never runs surfaces state, logs and post-mortem proofs", async () => {
  const f = lifeFixture();
  try {
    const docker = fakeDockerFor(f.cfgText, { running: "", logs: "haproxy: fatal error\n" });
    await assert.rejects(
      () => startProxyLifecycle({ storeDir: f.storeDir, docker, noSignalHandlers: true }),
      (e) => {
        const msg = String(e.message);
        assert.match(msg, /did not stay up/);
        assert.match(msg, /state: exited exit=1/);
        assert.match(msg, /haproxy: fatal error/);
        assert.match(msg, /config inside container: [\s\S]* mode=644/);
        assert.match(msg, /entrypoint=\["haproxy"\] cmd=/);
        assert.match(msg, /image=\["haproxytest:3.4.7"\]/);
        assert.match(msg, /docker events:/);
        assert.match(msg, /left in place for post-mortem/);
        assert.match(msg, /proxylifecycle\.mjs reap/);
        return true;
      },
    );
    assert.ok(!docker.calls.some((c) => c[0] === "rm"), "the failed start is not torn down — the reaper collects it");
  } finally {
    f.dispose();
  }
});

test("startProxyLifecycle: a failed docker create propagates the docker error and leaves the network for the reaper", async () => {
  const f = lifeFixture();
  try {
    const docker = fakeDockerFor(f.cfgText, { createError: new Error("driver failed: bind: address already in use") });
    await assert.rejects(
      () => startProxyLifecycle({ storeDir: f.storeDir, docker, noSignalHandlers: true }),
      /bind: address already in use/,
      "the create failure propagates out of the lifecycle untouched",
    );
    assert.ok(docker.calls.some((c) => c[0] === "network" && c[1] === "create"), "the network was created before the sidecar");
    assert.ok(!docker.calls.some((c) => c[0] === "rm"), "nothing is torn down mid-failure");
  } finally {
    f.dispose();
  }
});

test("startProxyLifecycle: internalNetwork creates an --internal network and dual-homes the sidecar before start", async () => {
  const f = lifeFixture();
  try {
    const docker = fakeDockerFor(f.cfgText);
    const life = await startProxyLifecycle({ storeDir: f.storeDir, docker, noSignalHandlers: true, internalNetwork: true });
    const create = docker.calls.find((c) => c[0] === "network" && c[1] === "create");
    assert.ok(create.includes("--internal"), "the run network is internal");
    assert.ok(create.includes("com.docker.network.bridge.gateway_mode_ipv4=isolated"), "the network has no host-side gateway address");
    const connect = docker.calls.findIndex((c) => c[0] === "network" && c[1] === "connect");
    assert.deepEqual(docker.calls[connect], ["network", "connect", "bridge", life.container]);
    assert.ok(connect < docker.calls.findIndex((c) => c[0] === "start"), "the bridge is joined before start");
    await life.teardown();
  } finally {
    f.dispose();
  }
});

test("startProxyLifecycle: the default network stays non-internal with a single attachment", async () => {
  const f = lifeFixture();
  try {
    const docker = fakeDockerFor(f.cfgText);
    const life = await startProxyLifecycle({ storeDir: f.storeDir, docker, noSignalHandlers: true });
    assert.ok(!docker.calls.find((c) => c[0] === "network" && c[1] === "create").includes("--internal"));
    assert.ok(!docker.calls.some((c) => c[0] === "network" && c[1] === "connect"));
    await life.teardown();
  } finally {
    f.dispose();
  }
});

function withProbe(base, verdict) {
  const wrapped = (args) => (args[0] === "run" ? verdict(args) : args[1] === "inspect" && args[2] ? "172.22.0.0/16" : base(args));
  wrapped.calls = base.calls;
  return wrapped;
}

test("startProxyLifecycle: egressProbe logs one line per host after the sidecar starts and passes when every verdict matches", async () => {
  const f = lifeFixture();
  try {
    const base = fakeDockerFor(f.cfgText);
    const docker = withProbe(base, (args) => args[args.length - 1].split("\n").map((_, i) => `${i} ${i === 0 ? "reachable" : "blocked"}`).join("\n"));
    const lines = [];
    const life = await startProxyLifecycle({ storeDir: f.storeDir, docker, noSignalHandlers: true, internalNetwork: true, egressProbe: { image: "img", log: (l) => lines.push(l) } });
    assert.equal(lines[0], "AFK egress: llmproxy:8081 reachable");
    assert.ok(lines.length > 1 && lines.slice(1).every((l) => l.endsWith(" blocked")));
    await life.teardown();
  } finally {
    f.dispose();
  }
});

test("startProxyLifecycle: a blocked destination that connects refuses the start and tears the sidecar down", async () => {
  const f = lifeFixture();
  try {
    const base = fakeDockerFor(f.cfgText);
    const docker = withProbe(base, (args) => args[args.length - 1].split("\n").map((_, i) => `${i} reachable`).join("\n"));
    const lines = [];
    await assert.rejects(
      () => startProxyLifecycle({ storeDir: f.storeDir, docker, noSignalHandlers: true, internalNetwork: true, egressProbe: { image: "img", log: (l) => lines.push(l) } }),
      /egress probe failed/,
    );
    assert.ok(lines.some((l) => /reachable \(expected blocked\)/.test(l)));
    assert.ok(base.calls.some((c) => c[0] === "rm"), "the sidecar is removed on refusal");
  } finally {
    f.dispose();
  }
});

const CASES_SRC = resolve(import.meta.dirname, "proxylifecycle-lifecycle-cases.mjs");
const HANGUP_ROWS = [
  { name: "the removal succeeds", fails: [] },
  { name: "the removal fails and the stderr is dead", fails: ["rm"] },
  { name: "the network removal fails and the stderr is dead", fails: ["network", "rm"] },
];

function hangupChild(f, fails) {
  const cfgFile = join(f.dir, "hangup-cfg.txt");
  const callsFile = join(f.dir, "hangup-calls.log");
  const metaFile = join(f.dir, "hangup-meta.json");
  writeFileSync(cfgFile, f.cfgText);
  const script = [
    `import { appendFileSync, closeSync, readFileSync, writeFileSync } from "node:fs";`,
    `import { startProxyLifecycle } from ${JSON.stringify(MODULE)};`,
    `import { fakeDockerFor } from ${JSON.stringify(CASES_SRC)};`,
    `const base = fakeDockerFor(readFileSync(${JSON.stringify(cfgFile)}, "utf8"));`,
    `const docker = (args) => {`,
    `  appendFileSync(${JSON.stringify(callsFile)}, JSON.stringify(args) + "\\n");`,
    fails.length
      ? `  if (args.slice(0, ${fails.length}).join(" ") === ${JSON.stringify(fails.join(" "))}) throw new Error("docker daemon gone");`
      : ``,
    `  return base(args);`,
    `};`,
    `const life = await startProxyLifecycle({ storeDir: ${JSON.stringify(f.storeDir)}, docker });`,
    `writeFileSync(${JSON.stringify(metaFile)}, JSON.stringify({ container: life.container, network: life.network, configDir: life.configDir }));`,
    `closeSync(2);`,
    `writeFileSync(${JSON.stringify(join(f.dir, "hangup-ready"))}, "ready");`,
    `setInterval(() => {}, 500);`,
  ].join("\n");
  const { RPI_PROXY_NO_SIGNAL_TEARDOWN, ...env } = process.env;
  return spawn("node", ["--input-type=module", "-e", script], { encoding: "utf8", env });
}

function exitOf(child) {
  return new Promise((res) => child.on("exit", (code, signal) => res({ code, signal })));
}

const untilReady = (path) => awaitCond(`${path} to exist`, () => existsSync(path), {});

for (const row of HANGUP_ROWS) {
  test(`startProxyLifecycle: a hangup with a dead stderr tears the run down and exits 129 — ${row.name}`, async () => {
    const f = lifeFixture();
    const child = hangupChild(f, row.fails);
    try {
      const ready = join(f.dir, "hangup-ready");
      await untilReady(ready);
      const meta = JSON.parse(readFileSync(join(f.dir, "hangup-meta.json"), "utf8"));
      child.kill("SIGHUP");
      const r = await exitOf(child);
      assert.equal(r.code, 129, `hangup: a hangup exits 128 + SIGHUP explicitly, not signal death (${r.signal})`);
      const calls = readFileSync(join(f.dir, "hangup-calls.log"), "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l));
      assert.ok(calls.some((c) => c[0] === "rm"), `hangup: the sidecar is removed on hangup — saw ${calls.map((c) => c.join(" ")).join(" | ")}`);
      assert.ok(calls.some((c) => c[0] === "network" && c[1] === "rm"), "hangup: the run network removal is attempted even when an earlier removal threw into a dead stderr");
      assert.ok(!existsSync(meta.configDir), "hangup: the run config dir is removed");
    } finally {
      child.kill("SIGKILL");
      f.dispose();
    }
  });
}

function bothSidecarsDocker(main, tars, calls) {
  let net = "";
  return (args) => {
    calls.push(args);
    const key = args.join(" ");
    if (args[0] === "network" && args[1] === "create") net = args[args.length - 1];
    if (args[0] === "inspect" && key.includes("Networks")) return net;
    for (const [prefix, cfg] of tars) if (key.includes("haproxy.cfg -") && key.includes(prefix)) return tarOf(cfg);
    return main(args);
  };
}

test("startProxyLifecycle: both optional sidecars start together and come down innermost first", async () => {
  const f = lifeFixture();
  try {
    const RW = "ghfake-readwrite-3333";
    const OBS = "obsfake-key-4444";
    writeFileSync(join(f.storeDir, "github-rw.env"), `${GH_RW_TOKEN_NAME}=${RW}\n`, { mode: 0o600 });
    writeFileSync(join(f.storeDir, "obsidian.env"), `OBSIDIAN_API_KEY=${OBS}\n`, { mode: 0o600 });
    const tars = [["rpi-ghrw-", ghrwConfig({ [GH_RW_TOKEN_NAME]: RW })], ["rpi-obsidian-", obsidianConfig({ OBSIDIAN_API_KEY: OBS })]];
    const calls = [];
    const life = await startProxyLifecycle({ storeDir: f.storeDir, docker: bothSidecarsDocker(fakeDockerFor(f.cfgText), tars, calls), githubRw: true, obsidian: true, noSignalHandlers: true });
    assert.equal(calls.filter((c) => c[0] === "create").length, 3, "both optional sidecars start beside the run sidecar");
    const aliases = calls.filter((c) => c[0] === "create").map((c) => c[c.indexOf("--network-alias") + 1]);
    assert.ok(aliases.includes("ghrwproxy") && aliases.includes("obsidianproxy"), `each optional sidecar keeps its own alias — saw ${aliases.join(", ")}`);
    assert.ok(life.githubRw && life.obsidian, "the handle carries both optional sidecars");
    assert.ok(!/ghfake|obsfake/.test(JSON.stringify(life)), "the handle never carries either token");
    await life.teardown();
    const removed = calls.filter((c) => c[0] === "rm").map((c) => c[2]);
    const obsidianAt = removed.findIndex((n) => n.startsWith("rpi-obsidian-"));
    const rwAt = removed.findIndex((n) => n.startsWith("rpi-ghrw-"));
    assert.ok(obsidianAt >= 0 && rwAt > obsidianAt, `the obsidian sidecar comes down before the read-write one — saw ${removed.join(", ")}`);
    assert.ok(calls.some((c) => c[0] === "network" && c[1] === "rm"), "and the run network goes with them");
  } finally {
    f.dispose();
  }
});
